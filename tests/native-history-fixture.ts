// Standalone worker: do not mix module caches or native flags in a single VM.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createCore, createInitialState, defaultConfig, nativeStatus, prune, type CoreMessage } from 'acp-kernel'
import { computeIntegrityWithdrawals } from '../kernel/src/turn-integrity.ts'
import { planHistory } from '../kernel/src/native-history.ts'

const native = process.env.ACP_NATIVE === 'required'
assert.equal(nativeStatus().engine === 'rust', native)
const fingerprint = createHash('sha256')
const record = (input: unknown) => fingerprint.update(JSON.stringify(input))
const messages: CoreMessage[] = [{ id: '0', role: 'user', contentType: 'text', text: 'opening', provenance: 'user-turn' }]
for (let i = 0; i < 90; i++) {
  for (const side of ['tool-call', 'tool-result'] as const) {
    for (const j of [0, 1]) {
      messages.push({ id: String(messages.length), role: side === 'tool-call' ? 'assistant' : 'tool', contentType: side,
        toolCallId: `${i}-${j}`, toolName: i === 75 ? 'skill' : 'read', text: `test ${i} ${'中文 '.repeat(70)}` })
    }
  }
}
messages.push({ id: String(messages.length), role: 'user', contentType: 'text', text: 'last request', provenance: 'user-turn' })
const state = createInitialState()
state.blocks = [['0', '1', '3'], ['2', '4'], ['6', '8'], ['800'], ['9', '11']].map((ids, i) => ({
  blockId: `b${i + 1}`, runId: 'r1', tier: 1, active: true, generation: 'young', survivedCount: 0, createdAt: 1,
  directMessageIds: i === 1 ? [] : ids.slice(-1), directBlockIds: [], effectiveMessageIds: ids,
  summary: `summary ${i}`, compressedTokens: 1500, retired: i === 4,
}))
assert.equal(!!planHistory(messages, state.blocks), native)
for (const headSummaryAnchors of [true, false]) {
  for (const injectSummaries of [true, false]) record(prune(messages, state, { headSummaryAnchors, injectSummaries }))
}
for (const change of [{}, { id: '2#call' }, { ledgerSeq: 2 }, { id: '0002' }, { id: '999999999' },
  { contentType: 'reasoning' as const }, { toolCallId: '0-0' }, { id: '1' }]) {
  const view = messages.slice()
  view[2] = { ...view[2]!, ...change }
  record(prune(view, state))
  for (const folded of [['1', '4'], ['2', '3'], ['5', '7'], [], ['2', '6', '7', '19']]) {
    const verdict = computeIntegrityWithdrawals(view, new Set(folded), undefined, new Set(['3']))
    record({ ...verdict, withdrawn: [...verdict.withdrawn] })
  }
}
const kernel = createCore({})
for (const turnAligned of [true, false]) {
  const config = defaultConfig(128000, { turnAligned, protectedTools: ['skill'] })
  let current = state
  for (const tokenCount of [12000, 118000, 140000]) {
    const before = JSON.stringify(current)
    const turn = kernel.processTurn({ messages, state: current, config, tokenCount, tokenCountSource: 'usage' })
    if (tokenCount === 140000) {
      assert.equal(turn.nudge?.shouldInject, true)
      assert.equal(turn.nudge.breakdown.emergencyOverride, 1)
    }
    assert.ok(turn.messages.some(m => m.id === '0'))
    assert.ok(turn.messages.some(m => m.id === '361'))
    assert.equal(JSON.stringify(current), before)
    record([turn.messages, turn.state, turn.nudge])
    current = turn.state
  }
}
console.log(fingerprint.digest('hex'))
