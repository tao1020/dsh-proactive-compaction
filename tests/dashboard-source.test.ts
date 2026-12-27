import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeAcpBlockLedger } from '../src/block-ledger.ts'
import { buildSessionTimeline } from '../src/dashboard.ts'
import { overflowMarkerSummary } from '../src/messages.ts'

test('dashboard distinguishes legacy ACP overflow recovery from a model tool call', () => {
  const topic = 'context-overflow recovery'
  const marker = overflowMarkerSummary(2)
  const summary = (seq: number, fields: Record<string, unknown>, text = marker) => ({
    type: 'compaction/summary', seq, time: seq * 1000,
    data: { compactionId: 'c' + seq, summary: [{ type: 'text', text }], ...fields },
  })
  const events = [
    summary(1, { kernelBlockId: 'b1', topic }),
    summary(2, { tier: 1, topic }),
    summary(3, { topic }),
    summary(4, { kernelBlockId: 'b4', topic }, 'A manually written note'),
    summary(5, { topic, rawOutput: encodeAcpBlockLedger({ kernelBlockId: 'b5', topic: 'other' }) }),
  ]
  assert.deepEqual(buildSessionTimeline(events as never).history.map(row => row.source), [
    'acp-overflow', 'acp-overflow', 'unknown', 'acp-tool', 'acp-tool',
  ])
})
