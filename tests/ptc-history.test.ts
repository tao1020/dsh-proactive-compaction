import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { encodeAcpBlockLedger } from '../src/block-ledger.ts'
import { buildSessionTimeline } from '../src/dashboard.ts'

const ids = { rootCallId: 'private-root', parentCallId: 'private-root', subCallId: 'private-sub' }
function dispatch(seq: number, start: boolean, extra: Record<string, unknown> = {}) {
  return { seq, type: start ? 'tool/ptc-dispatch-start' : 'tool/ptc-dispatch', data: {
    ...ids, name: 'compress', arguments: {}, ...(start ? {} : { isError: false, content: [] }), ...extra,
  } }
}

function summary(seq: number) {
  return { seq, type: 'compaction/summary', data: {
    compactionId: `c${seq}`, rawOutput: encodeAcpBlockLedger({ kernelBlockId: `b${seq}` }),
  } }
}

function call(seq: number, callId: string, name = 'compress') {
  return { seq, type: 'tool/call', data: { turn: 1, step: 1, callId, name, arguments: '{}' } }
}

function result(seq: number, callId: string, isError = false) {
  const message = createToolResultMessage({ callId, isError, content: [] })
  return { seq, type: 'tool/result', data: { turn: 1, step: 1, message } }
}

function operations(...events: unknown[]) {
  return buildSessionTimeline(events as never).history.map(row => row.operationSeq)
}

test('run_code groups two ACP summaries by dispatch start, not by the enclosing program', () => {
  const { history, foldCount } = buildSessionTimeline([
    call(309, ids.rootCallId, 'run_code'), dispatch(310, true), summary(312), summary(316),
    dispatch(319, false), dispatch(320, true, { subCallId: 'second' }), summary(321),
    dispatch(322, false, { subCallId: 'second' }), result(323, ids.rootCallId),
  ] as never)
  assert.equal(foldCount, 3)
  assert.deepEqual(history.map(row => row.operationSeq), [310, 310, 320])
  assert.doesNotMatch(JSON.stringify(history), /private|CallId/)
})

test('only a successful result matching the complete PTC identity confirms a batch', () => {
  for (const extra of [
    { rootCallId: 'other' }, { parentCallId: 'other' }, { subCallId: 'other' }, { name: 'read' },
    { isError: true }, { isError: undefined },
  ]) {
    assert.deepEqual(operations(dispatch(1, true), summary(2), dispatch(3, false, extra)), [undefined])
  }
  assert.deepEqual(operations(dispatch(1, true), summary(2), result(3, ids.rootCallId)), [undefined])
  assert.deepEqual(operations(dispatch(1, true), summary(2), { type: 'step/end', seq: 3 }, dispatch(4, false)), [undefined])
  assert.deepEqual(operations(dispatch(1, true), dispatch(2, true), summary(3), dispatch(4, false)), [undefined])
})

test('overlapping direct and nested calls cannot claim ambiguous summaries or settle each other', () => {
  const nested = { parentCallId: 'nested', subCallId: 'second' }
  assert.deepEqual(operations(
    dispatch(1, true), dispatch(2, true, nested), summary(3), dispatch(4, false), summary(5),
    call(6, nested.subCallId), summary(7), result(8, nested.subCallId), summary(9), dispatch(10, false, nested),
    call(11, 'direct'), summary(12), result(13, 'direct'),
    call(14, 'failed'), summary(15), result(16, 'failed', true),
  ), [undefined, 2, undefined, 2, 11, undefined])
})

test('legacy nested tool results preserve successful direct batches but reject errors', () => {
  for (const isError of [false, true]) {
    const message = { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'old', content: [], isError }] }
    assert.deepEqual(operations(call(1, 'old'), summary(2), { seq: 3, type: 'tool/result', data: { message } }),
      [isError ? undefined : 1])
  }
})
