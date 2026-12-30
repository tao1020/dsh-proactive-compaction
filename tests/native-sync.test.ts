import assert from 'node:assert/strict'
import test from 'node:test'
import { BLOCKED_REF, createCore } from 'acp-kernel'
import { appendAssistant, appendToolCall, appendToolResult, appendTurn, longText } from './helpers.ts'
import { Session } from './session.ts'
import { AcpStateStore } from '../src/state.ts'
import { allLogMessages, nativeHiddenSeqs } from '../src/messages.ts'
import { kernelConfigFor } from '../src/config.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { blockRegistry, checkpointSourceFor, runCompactionTransaction, summarySeqOfKernelBlock } from '../src/region.ts'
import { buildSearchDocs, makeTools, type ToolEnvironment } from '../src/tools.ts'

function fixture() {
  const session = Session.create('native-sync')
  appendTurn(session, 1)
  for (let i = 1; i <= 8; i++) appendAssistant(session, longText(`original-${i}`, i).repeat(3))
  const fold = (seq: number, kernelBlockId: string) => runCompactionTransaction(session, {
    start: seq, end: seq, shadowedSeqs: [seq], kernelBlockId,
    summary: [{ type: 'text', text: `historical ${kernelBlockId}` }],
    shadowedTokenCount: 123, provider: 'test', model: 'test',
  })
  const first = fold(1, 'b1')
  fold(2, 'b2')
  return { session, first, seq: session.surface.nodes[0]! }
}

function nativeFold(session: Session, count: number, afterSummary?: () => void, prefix = true) {
  const shadowedSeqs = session.surface.nodes.slice(0, count)
  const start = shadowedSeqs[0]!
  const end = shadowedSeqs.at(-1)!
  const compactionId = `native-${start}` as Parameters<typeof checkpointSourceFor>[1]
  const summary = [{ type: 'text' as const, text: 'host summary' }]
  const opened = session.append('compaction/start', { compactionId, turn: 1 })
  const written = session.append('compaction/summary', {
    compactionId, summary, shadowedRange: { start, end }, shadowedSeqs,
    shadowedTokenCount: 10, provider: 'test', model: 'test', rawOutput: summary,
  })
  afterSummary?.()
  session.append('user/message', createUserMessage({ content: summary, source: checkpointSourceFor(session, compactionId) }), {
    surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
    sourceEventSeqs: prefix ? [opened.seq, written.seq, ...shadowedSeqs] : shadowedSeqs,
  })
  session.append('compaction/end', { compactionId, turn: 1 })
}

test('native replacement deactivates only covered ACP blocks, including after restart and kernel sync', async () => {
  const { session, seq, first } = fixture()
  const store = new AcpStateStore()
  const before = store.stateFor(session)
  const refs = createCore({}).processTurn({ state: before, messages: allLogMessages(session),
    config: kernelConfigFor({ modelContextLimit: 128000 }), tokenCount: 20000 }).state.messageRefs
  nativeFold(session, 1, () => {
    assert.equal(summarySeqOfKernelBlock(session, 'b1'), seq)
    assert.equal(store.stateFor(session).blocks[0]?.active, true)
  })
  assert.ok(!allLogMessages(session).some(row => row.text?.includes('original-1')))
  const length = session.snapshotEvents().length
  for (const current of [store, new AcpStateStore()]) {
    const state = current.stateFor(session)
    assert.deepEqual(state.blocks.filter(b => b.active).map(b => b.blockId), ['b2'])
    assert.equal(state.nextBlockId, 3)
    for (const [ref, id] of Object.entries(refs.byRef)) assert.equal(state.messageRefs.byRef[ref], id)
    const env: ToolEnvironment = { kernel: createCore({}), store: current, modelContextLimit: 128000,
      userVerbatimKeep: 1, compressCallIdsToHide: new Set() }
    const execute = (name: string, args: object) => makeTools(env).find(t => t.name === name)!.execute(args as never, {
      agent: { session, ctx: {}, options: {} }, signal: new AbortController().signal, callId: 'test',
    } as never)
    const status = JSON.stringify(await execute('acp_status', {}))
    assert.doesNotMatch(status, /historical b1|b1 →/)
    assert.match(status, /b2/)
    assert.match(JSON.stringify(await execute('decompress', { blockId: 'b1' })), /original-1/)
    await assert.rejects(async () => execute('compress', {
      content: [{ startSeq: 'b1', endSeq: 'b1', summary: 'history' }],
    }), /not an active block/)
  }
  assert.equal(before.blocks[0]?.active, true)
  assert.deepEqual(blockRegistry(session).map(b => b.active), [false, true])
  assert.equal(summarySeqOfKernelBlock(session, 'b1'), null)
  assert.ok(buildSearchDocs(session).some(d => d.blockId === first.compactionId && d.text.includes('original-1')))
  assert.equal(session.snapshotEvents().length, length)
  const tool = makeTools({ kernel: createCore({}), store, modelContextLimit: 128000,
    userVerbatimKeep: 1, compressCallIdsToHide: new Set() }).find(t => t.name === 'compress')!
  await tool.execute({ content: [{ startSeq: 3, endSeq: 3, summary: 'Remaining authentication evidence: JWT expires after 15 min.' }] } as never, {
    agent: { session, ctx: {}, options: { provider: 'test', model: 'test' } }, signal: new AbortController().signal, callId: 'live',
  } as never)
  assert.deepEqual(blockRegistry(session).filter(b => b.active).map(b => b.kernelBlockId), ['b2', 'b3'])
})

test('rebuilding after a native fold reserves the same refs and respects protected tools', () => {
  const { session } = fixture()
  appendToolCall(session, 'read listing', 'list')
  appendToolResult(session, 'listing', 'list')
  appendAssistant(session, 'live answer')
  const overrides = { protectedTools: ['bash'] }
  const config = kernelConfigFor({ modelContextLimit: 128000, coreOverrides: overrides })
  const store = new AcpStateStore(undefined, overrides)
  const turn = createCore({}).processTurn({ state: store.stateFor(session), messages: allLogMessages(session), config, tokenCount: 20000 })
  store.set(session, turn.state)
  nativeFold(session, 1)
  const hot = store.stateFor(session).messageRefs
  const cold = new AcpStateStore(undefined, overrides).stateFor(session).messageRefs
  assert.equal(Object.values(hot.byRaw).filter(ref => ref === BLOCKED_REF).length, 2)
  assert.deepEqual(cold, hot)
})

test('a native fold cannot retire a still-visible checkpoint or use a foreign transaction', () => {
  const { session } = fixture()
  const [first, live] = session.surface.nodes
  nativeFold(session, 1)
  const events = session.snapshotEvents()
  for (const bad of ['prefix', 'suffix', 'visible', 'end']) {
    const log = events.map(event => {
      const nodes = bad === 'visible' ? [first, live, first] : bad === 'end' ? [first, live] : [first]
      if (event.type === 'compaction/summary' && String(event.data.compactionId).startsWith('native-')) {
        return { ...event, data: { ...event.data, shadowedSeqs: nodes } }
      }
      if (event.seq !== session.surface.nodes[0]) return event
      const start = bad === 'prefix' ? 0 : event.sourceEventSeqs![0]
      const sourceEventSeqs = [start, event.seq - 1, ...(bad === 'suffix' ? [live] : nodes)]
      return { ...event, sourceEventSeqs }
    })
    const replay = { snapshotEvents: () => log, surface: session.surface } as unknown as Session
    assert.equal(nativeHiddenSeqs(replay).size, 0, bad)
  }
})

test('cached projection ignores mismatched checkpoints and tracks repeated native replacements', () => {
  const { session } = fixture()
  for (let i = 0; i < 260; i++) appendAssistant(session, `line ${i}`)
  const store = new AcpStateStore()
  const before = store.stateFor(session)
  assert.ok(allLogMessages(session).some(row => row.text?.includes('original-1')))
  nativeFold(session, 1)
  const log = session.snapshotEvents().map(event => {
    if (event.type !== 'compaction/summary' || !String(event.data.compactionId).startsWith('native-')) return event
    return { ...event, data: { ...event.data, compactionId: 'unmatched' } }
  })
  assert.equal(nativeHiddenSeqs({ snapshotEvents: () => log } as unknown as Session).size, 0)
  assert.notEqual(before, store.stateFor(session))
  assert.ok(!allLogMessages(session).some(row => row.text?.includes('original-1')))
  assert.ok(allLogMessages(session).some(row => row.text?.includes('original-2')))
  nativeFold(session, 2)
  const after = store.stateFor(session)
  assert.deepEqual(after.blocks, [])
  appendAssistant(session, 'afterwards')
  assert.equal(store.stateFor(session), after)
  const rows = allLogMessages(session)
  assert.ok(!rows.some(row => row.text?.includes('original-2')))
  assert.equal(rows.at(-1)?.text, 'afterwards')
})

test('ACP distillation keeps its anchors until native coverage removes the entire nested span', () => {
  const { session } = fixture()
  const [a, b] = blockRegistry(session)
  const [start, end] = session.surface.nodes
  runCompactionTransaction(session, {
    start: start!, end: end!, shadowedSeqs: [start!, end!],
    tier: 2, kernelBlockId: 'b3', parentBlockIds: [a!.blockId, b!.blockId],
    summary: [{ type: 'text', text: 'distilled' }], shadowedTokenCount: 20, provider: 'test', model: 'test',
  })
  assert.equal(nativeHiddenSeqs(session).size, 0)
  const store = new AcpStateStore()
  assert.deepEqual(store.stateFor(session).blocks.filter(b => b.active).map(b => b.blockId), ['b3'])
  nativeFold(session, 2, undefined, false) // T2 checkpoint followed by a much older raw message.
  assert.equal(store.stateFor(session).nextBlockId, 4)
  assert.deepEqual(store.stateFor(session).blocks, [])
  assert.deepEqual(allLogMessages(session).map(m => Number(m.id)), [...session.surface.nodes].sort((a, b) => a - b))
  assert.ok(allLogMessages(session).some(row => row.text?.includes('original-4')))
})
