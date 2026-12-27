import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { CompactionId, compactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defaultCountTokens } from 'acp-kernel'
import AcpCompactionEngine from '../src/index.ts'
import { collectDashboardSnapshot } from '../src/dashboard.ts'
import { withSummaryFramePrefix } from '../src/messages.ts'
import { runCompactionTransaction } from '../src/region.ts'
import { appendToolCall, appendToolResult, appendTurn, appendUser, longText } from './helpers.ts'
import { Session } from './session.ts'

test('dashboard counts visible text and checkpoints once, independently of the DSH pressure estimate', async () => {
  const session = Session.create('dashboard-breakdown')
  appendTurn(session, 1)
  appendToolCall(session, 'tool output to fold', 'c1')
  appendToolResult(session, longText('old result', 1), 'c1')
  const question = '现在能看到哪些内容？'
  appendUser(session, question)
  const summary = 'ACP summary'
  const [start, end] = session.surface.nodes
  assert.ok(start !== undefined && end !== undefined)
  runCompactionTransaction(session, {
    start, end, shadowedSeqs: [start, end], kernelBlockId: 'b1',
    summary: [{ type: 'text', text: summary }], shadowedTokenCount: 500,
    provider: 'test-provider', model: 'test-model',
  })

  const engine = new AcpCompactionEngine(new Context(), { modelContextLimit: 128000 })
  const projections = { snapshot: () => ({ values: { contextPressure: { projectedTokens: 12345 } } }) }
  const agent = {
    id: session.id, session, options: { provider: 'test-provider', model: 'test-model' },
    ctx: { get: (name: string) => name === 'sessionProjections' ? projections : undefined },
  }
  const ctx = {
    get(name: string) {
      if (name === 'agents') return { list: () => [agent] }
      if (name === 'sessions') return { list: () => [session] }
      return undefined
    },
  } as unknown as Context
  async function check(visibleSummary: string) {
    const count = session.snapshotEvents().length
    const { session: view } = await collectDashboardSnapshot(ctx, engine.env, session.id)
    assert.equal(session.snapshotEvents().length, count)
    assert.equal(view?.pressure?.tokens, 12345)
    assert.equal(view?.breakdown?.tool, 0, 'the original tool pair was replaced')
    assert.equal(view?.breakdown?.text, defaultCountTokens(question))
    assert.equal(view?.breakdown?.summaries, defaultCountTokens(visibleSummary))
    assert.equal(view?.breakdown?.total, defaultCountTokens(question) + defaultCountTokens(visibleSummary))
  }
  await check(withSummaryFramePrefix(summary))

  // Native DSH can replace an ACP checkpoint without retiring the ACP ledger entry.
  const checkpoint = session.surface.nodes[0]!
  const nativeSummary = 'DSH 摘要，包含新的工作进展。'
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: nativeSummary }],
    source: compactCheckpointSource(CompactionId('native')),
  }), { surfaceOp: { op: 'replace', startSeq: checkpoint, endSeq: checkpoint }, sourceEventSeqs: [checkpoint] })
  await check(nativeSummary)
})
