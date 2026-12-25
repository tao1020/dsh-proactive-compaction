/**
 * Session cost statistics for `/acp-prune status`: provider usage buckets,
 * explicit missing-data labels, estimated nudges/summaries, and conservative
 * post-compaction repeat-read detection without leaking content.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createCore, defaultCountTokens, type CompressionCore } from 'acp-kernel'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session } from './session.ts'
import { AcpStateStore } from '../src/state.ts'
import { acpCommand } from '../src/commands.ts'
import { formatCostLines, sessionCostStats } from '../src/cost.ts'
import type { ToolEnvironment } from '../src/tools.ts'
import { appendAssistant, appendToolResult, appendTurn, appendUser } from './helpers.ts'

interface UsageFixture {
  totalTokens?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

function assistantEvent(seq: number, usage?: UsageFixture, content?: unknown[]): unknown {
  return {
    type: 'assistant/message',
    seq,
    time: seq,
    data: {
      turn: 1,
      step: seq,
      stream: [],
      message: { content: content ?? [{ type: 'text', text: `reply ${seq}` }] },
      ...(usage === undefined ? {} : { usage }),
    },
  }
}

function toolCallContent(callId: string, name = 'read_file', args = '{"path":"secret.txt"}'): unknown[] {
  return [
    { type: 'text', text: 'reading' },
    { type: 'tool-call', id: callId, name, arguments: args },
  ]
}

function toolResultEvent(seq: number, callId: string, text: string): unknown {
  return {
    type: 'tool/result',
    seq,
    time: seq,
    data: {
      turn: 1,
      step: seq,
      message: {
        role: 'user',
        content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text }] }],
        source: { kind: 'tool', callId },
      },
    },
  }
}

function nudgeEvent(seq: number, text: string, legacy = false): unknown {
  return {
    type: 'user/message',
    seq,
    time: seq,
    data: {
      content: [{ type: 'text', text }],
      source: legacy ? { kind: 'plugin', plugin: 'acp-nudge' } : { kind: 'plugin:acp-nudge' },
    },
  }
}

function summaryEvent(seq: number, text: string, shadowedSeqs: number[]): unknown {
  return {
    type: 'compaction/summary',
    seq,
    time: seq,
    data: {
      compactionId: `cmp-${seq}`,
      summary: [{ type: 'text', text }],
      shadowedRange: { start: Math.min(...shadowedSeqs), end: Math.max(...shadowedSeqs) },
      shadowedSeqs,
      shadowedTokenCount: 500,
      provider: 'test-provider',
      model: 'test-model',
    },
  }
}

test('cost usage reports disjoint provider buckets and marks missing cache data explicitly', () => {
  const full = sessionCostStats([
    assistantEvent(1, { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 10 }),
    assistantEvent(2, { inputTokens: 30, outputTokens: 5, cacheReadTokens: 170, cacheWriteTokens: 10 }),
  ] as never)
  assert.equal(full.usage.calls, 2)
  assert.equal(full.usage.missingCalls, 0)
  assert.equal(full.usage.uncachedInputTokens, 130)
  assert.equal(full.usage.cacheReadTokens, 220)
  assert.equal(full.usage.cacheWriteTokens, 20)
  assert.equal(full.usage.outputTokens, 25)
  assert.equal(full.usage.cacheCalls, 2)
  assert.equal(full.usage.cacheMissTokens, 150)
  assert.ok(Math.abs(full.usage.hitPct! - (220 / 370) * 100) < 1e-9)
  const [usageLine] = formatCostLines(full)
  assert.match(usageLine!, /model usage \(provider-reported\):/)
  assert.match(usageLine!, /input 370 = 130 uncached \+ 220 cache hit \+ 20 cache write/)
  assert.match(usageLine!, /output 25/)
  assert.match(usageLine!, /cache miss 150/)
  assert.match(usageLine!, /hit 59\.5%/)

  const partial = sessionCostStats([
    assistantEvent(1, { inputTokens: 100, outputTokens: 20 }),
    assistantEvent(2, { inputTokens: 30, outputTokens: 5, cacheReadTokens: 170, cacheWriteTokens: 10 }),
  ] as never)
  assert.equal(partial.usage.cacheCalls, 1)
  assert.equal(partial.usage.cacheMissTokens, 40)
  const partialLine = formatCostLines(partial)[0]!
  assert.match(partialLine, /cache reported on 1\/2 calls: hit 170 · miss 40 · hit 81\.0% \(partial\)/)
  assert.match(partialLine, /cache missing on 1 call/)

  const noCache = sessionCostStats([assistantEvent(1, { inputTokens: 130, outputTokens: 25 })] as never)
  const noCacheLine = formatCostLines(noCache)[0]!
  assert.match(noCacheLine, /input 130 · output 25 · cache hit\/miss not reported/)
  assert.equal(noCache.usage.hitPct, null)
})

test('prefer full-call totals and retain cache reads without a write counter', () => {
  const stats = sessionCostStats([assistantEvent(1, { inputTokens: 20, outputTokens: 10,
    cacheReadTokens: 70, totalTokens: 110 })] as never)
  assert.equal(stats.usage.totalTokens, 110)
  assert.equal(stats.usage.cacheMissTokens, 30)
  assert.equal(stats.usage.hitPct, 70)
  assert.match(formatCostLines(stats)[0]!, /total 110/)
})

test('cost usage explicitly reports missing provider usage and partial missing calls', () => {
  const none = sessionCostStats([assistantEvent(1), assistantEvent(2)] as never)
  assert.equal(none.usage.calls, 0)
  assert.equal(none.usage.missingCalls, 2)
  assert.equal(formatCostLines(none)[0], '  model usage: not reported (2 assistant calls without provider usage)')

  const empty = sessionCostStats([])
  assert.equal(formatCostLines(empty)[0], '  model usage: not reported (no assistant calls yet)')

  const some = sessionCostStats([
    assistantEvent(1, { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }),
    assistantEvent(2),
  ] as never)
  assert.equal(some.usage.calls, 1)
  assert.equal(some.usage.missingCalls, 1)
  assert.match(formatCostLines(some)[0]!, /usage missing on 1 assistant call/)
})

test('cost estimates nudges and summaries with the kernel tokenizer', () => {
  const nudgeText = 'COMPRESSION REQUIRED — 上下文提醒 '.repeat(4)
  const summaryText = 'summary: keep the task state and file paths '.repeat(3)
  const stats = sessionCostStats([
    nudgeEvent(1, nudgeText),
    nudgeEvent(2, 'legacy nudge', true),
    summaryEvent(3, summaryText, [1]),
  ] as never)
  assert.equal(stats.nudges.count, 2)
  assert.equal(stats.nudges.tokens, defaultCountTokens(nudgeText) + defaultCountTokens('legacy nudge'))
  assert.equal(stats.summaries.count, 1)
  assert.equal(stats.summaries.tokens, defaultCountTokens(summaryText))
  const line = formatCostLines(stats)[1]!
  assert.match(line, /estimated overhead \(not provider usage, defaultCountTokens\):/)
  assert.match(line, new RegExp(`nudges 2 ~${stats.nudges.tokens} tok`))
  assert.ok(line.includes(`summaries 1 ~${stats.summaries.tokens} tok`))
})

test('repeat reads need same tool, same params, same content AND a compressed earlier result', () => {
  const secret = 'PRIVATE_RESULT_MARKER_7f3a '.repeat(5)
  const events = [
    assistantEvent(1, undefined, toolCallContent('c1')),
    toolResultEvent(2, 'c1', secret),
    summaryEvent(3, 'compressed the first read', [1, 2]),
    // identical args + content, different call id -> counted
    assistantEvent(4, undefined, toolCallContent('c2')),
    toolResultEvent(5, 'c2', secret),
    // different content -> NOT a repeat read
    assistantEvent(6, undefined, toolCallContent('c3')),
    toolResultEvent(7, 'c3', `${secret} changed`),
    // different params -> NOT a repeat read
    assistantEvent(8, undefined, toolCallContent('c4', 'read_file', '{"path":"other.txt"}')),
    toolResultEvent(9, 'c4', secret),
    assistantEvent(10, undefined, toolCallContent('c5', 'bash')),
    toolResultEvent(11, 'c5', secret),
    summaryEvent(12, 'command', [10, 11]),
    assistantEvent(13, undefined, toolCallContent('c6', 'bash')),
    toolResultEvent(14, 'c6', secret),
  ]
  const stats = sessionCostStats(events as never)
  assert.equal(stats.repeatReads.count, 1)
  assert.equal(stats.repeatReads.tokens, defaultCountTokens(secret))
  const lines = formatCostLines(stats).join('\n')
  assert.ok(lines.includes(`post-compaction repeat reads 1 ~${defaultCountTokens(secret)} tok`))
  assert.ok(!lines.includes('PRIVATE_RESULT_MARKER_7f3a'), 'content must not leak into status text')
  assert.ok(!lines.includes('secret.txt'), 'tool arguments must not leak into status text')
})

test('repeat reads before any compression or without a matching tool call are not counted', () => {
  const content = 'same result body '.repeat(4)
  const beforeCompaction = sessionCostStats([
    assistantEvent(1, undefined, toolCallContent('c1')),
    toolResultEvent(2, 'c1', content),
    assistantEvent(3, undefined, toolCallContent('c2')),
    toolResultEvent(4, 'c2', content),
    summaryEvent(5, 'compressed both reads', [1, 2, 3, 4]),
  ] as never)
  assert.equal(beforeCompaction.repeatReads.count, 0)

  const unmatched = sessionCostStats([
    assistantEvent(1, undefined, toolCallContent('c1')),
    toolResultEvent(2, 'c1', content),
    summaryEvent(3, 'compressed', [1, 2]),
    toolResultEvent(4, 'unknown-call', content),
    // missing args cannot prove same params
    assistantEvent(5, undefined, toolCallContent('c6', 'read_file', '')),
    toolResultEvent(6, 'c6', content),
  ] as never)
  assert.equal(unmatched.repeatReads.count, 0)
})

function makeEnv(limit = 128000): ToolEnvironment {
  return {
    kernel: createCore({}) as CompressionCore,
    store: new AcpStateStore(),
    modelContextLimit: limit,
    userVerbatimKeep: 1,
    nudgeMaxContextLimitPct: 0.7,
    nudgeEmergencyThresholdPct: 0.85,
    compressCallIdsToHide: new Set(),
  }
}

function fakeAgent(session: Session): Agent {
  return {
    id: session.id,
    session,
    options: { provider: 'test-provider', model: 'test-model' },
    ctx: new Context(),
  } as unknown as Agent
}

async function runAcp(env: ToolEnvironment, agent: Agent, rawInput: string): Promise<string> {
  const result = await acpCommand(env).handler({
    commandId: 'cmd-cost-test' as never,
    agent,
    rawInput,
    signal: new AbortController().signal,
  } as never)
  assert.equal(result.kind, 'success')
  return (result as { text: string }).text
}

function appendAssistantWithUsage(
  session: Session,
  text: string,
  usage: UsageFixture,
  turn = 1,
  step = 1,
): void {
  session.append('assistant/message', {
    turn,
    step,
    stream: [],
    message: createAssistantMessage({
      content: [{ type: 'text', text }],
      provider: 'test-provider',
      model: 'test-model',
    }),
    usage,
  }, { surfaceOp: 'append' })
}

test('/acp-prune status appends provider usage and estimated overhead, including real post-compaction repeat reads', async () => {
  const session = Session.create('cost-status-session')
  appendTurn(session, 1)
  appendUser(session, 'please read the file twice around compression')
  const read = (id: string) => session.append('assistant/message', {
    turn: 1, step: 1, stream: [], message: createAssistantMessage({
      provider: 'test-provider', model: 'test-model',
      content: [{ type: 'tool-call', id, name: 'read', arguments: '{"file_path":"test.txt"}' }],
    }),
  }, { surfaceOp: 'append' })
  read('c1')
  const secret = 'AUTH_TOKEN_PLACEHOLDER body '.repeat(6)
  appendToolResult(session, secret, 'c1')
  const events = session.snapshotEvents()
  const callSeq = events.find((event) => event.type === 'assistant/message')!.seq
  const resultSeq = events.find((event) => event.type === 'tool/result')!.seq

  const env = makeEnv()
  const agent = fakeAgent(session)
  const compressResult = await runAcp(env, agent, `compress ${callSeq} ${resultSeq} compressed the first read`)
  assert.match(compressResult, /^Compressed seqs /)

  appendAssistantWithUsage(session, 'one more step', {
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 50,
    cacheWriteTokens: 10,
  })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'COMPRESSION REQUIRED reminder text' }],
    source: { kind: 'plugin:acp-nudge', form: 'all' },
  }), { surfaceOp: 'append' })
  read('c2')
  appendToolResult(session, secret, 'c2')

  const text = await runAcp(env, agent, 'status')
  assert.match(text, /\n  model usage \(provider-reported\): input 160 = 100 uncached \+ 50 cache hit \+ 10 cache write · output 20 · cache miss 110 · hit 31\.3% · 1 call/)
  assert.match(text, /\n  estimated overhead \(not provider usage, defaultCountTokens\): nudges 1 ~\d[\d,]* tok · summaries 1 ~\d[\d,]* tok · post-compaction repeat reads 1 ~\d[\d,]* tok/)
  assert.ok(!text.includes('AUTH_TOKEN_PLACEHOLDER'), 'tool result content must not appear in status')
  assert.ok(!text.includes('calling read'), 'tool arguments/content must not appear in status')
})

test('/acp-prune status explains the nudge candidate suffix only when the kernel nudge is ACTIVE', async () => {
  const session = Session.create('nudge-candidate-session')
  appendTurn(session, 1)
  for (let index = 0; index < 15; index += 1) appendAssistant(session, '文'.repeat(7000), 1, index + 1)
  const env = makeEnv(128000)
  const text = await runAcp(env, fakeAgent(session), 'status')
  assert.match(
    text,
    /\n  nudge: ACTIVE(?: \[T\d+\])? — .+ \(kernel candidate, before host filters\)$/,
    'ACTIVE nudge keeps the original format and appends the kernel-candidate suffix',
  )

  const idleSession = Session.create('nudge-idle-session')
  appendTurn(idleSession, 1)
  appendUser(idleSession, 'short question')
  appendAssistant(idleSession, 'short answer', 1, 1)
  const idleText = await runAcp(makeEnv(128000), fakeAgent(idleSession), 'status')
  assert.match(idleText, /\n  nudge: idle — /)
  assert.ok(!idleText.includes('kernel candidate, before host filters'), 'idle keeps the original format only')
})
