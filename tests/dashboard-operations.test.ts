import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { encodeAcpBlockLedger } from '../src/block-ledger.ts'
import { buildSessionTimeline } from '../src/dashboard.ts'
import { overflowMarkerSummary } from '../src/messages.ts'

function call(seq: number, callId: string, name = 'compress') {
  return { type: 'tool/call', seq, data: { turn: 1, step: 1, callId, name, arguments: '{}' } }
}

function result(seq: number, callId: string) {
  const message = createToolResultMessage({ callId, content: [{ type: 'text', text: 'private output' }], isError: false })
  return { type: 'tool/result', seq, data: { turn: 1, step: 1, message } }
}

function summary(seq: number, extra: Record<string, unknown> = {}) {
  return { type: 'compaction/summary', seq, data: {
    compactionId: 'c' + seq, rawOutput: encodeAcpBlockLedger({ kernelBlockId: 'b' + seq }), ...extra,
  } }
}

test('one operation per landed compress batch, even for multiple calls in a single request gap', () => {
  const events = [
    call(0, 'private-a'), summary(1), call(2, 'private-read', 'read'), result(3, 'private-read'),
    summary(4), result(5, 'private-a'),
    call(6, 'private-b'), summary(7), result(8, 'private-b'),
    call(9, 'private-empty'), { type: 'compaction/start', seq: 10, data: { compactionId: 'failed' } },
    result(11, 'private-empty'),
    { type: 'assistant/message', seq: 12, data: { usage: { inputTokens: 75 } } },
  ]
  const { history, compactions, foldCount } = buildSessionTimeline(events as never)
  assert.equal(foldCount, 3)
  assert.equal(compactions.length, 1)
  assert.deepEqual(history.map(row => row.operationSeq), [0, 0, 6])
  assert.doesNotMatch(JSON.stringify(history), /private|callId|rawOutput/)
})

test('overlap, missing results and step boundaries never yield invented operation groups', () => {
  const events = [
    summary(0), call(1, 'a'), call(2, 'b'), summary(3), result(4, 'a'), result(5, 'b'),
    call(6, 'c'), summary(7), result(8, 'other'), { type: 'step/end', seq: 9 }, result(10, 'c'),
    call(11, 'd'), call(12, 'd'), summary(13), result(14, 'd'),
    call(15, 'pending'), summary(16),
  ]
  const { history } = buildSessionTimeline(events as never)
  assert.equal(history.length, 5)
  assert.ok(history.every(row => row.source === 'acp-tool' && row.operationSeq === undefined))
})

test('single-summary native, command and overflow operations keep their own sequence numbers', () => {
  const native = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context.'
  const events = [
    { type: 'command/run', seq: 0, data: { name: 'acp-prune', args: 'compress 1 2 test' } },
    { type: 'compaction/start', seq: 1, data: { compactionId: 'c2' } },
    summary(2, { rawOutput: encodeAcpBlockLedger({}) }),
    summary(3, {
      rawOutput: encodeAcpBlockLedger({ kernelBlockId: 'overflow', topic: 'context-overflow recovery' }),
      summary: [{ type: 'text', text: overflowMarkerSummary(2) }],
    }),
    summary(4, { rawOutput: [] }),
    { type: 'user/message', seq: 5, data: {
      role: 'user', content: [{ type: 'text', text: native }], source: { kind: 'compact-checkpoint', compactionId: 'c4' },
    } },
    summary(6, { rawOutput: [] }), summary(7, { rawOutput: encodeAcpBlockLedger({}) }),
  ]
  assert.deepEqual(buildSessionTimeline(events as never).history.map(row => [row.source, row.operationSeq]), [
    ['acp-command', 2], ['acp-overflow', 3], ['dsh', 4], ['unknown', undefined], ['acp', undefined],
  ])
})
