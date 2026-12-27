import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { sessionCostStats } from '../src/cost.ts'
import { buildSessionTimeline, collectDashboardSnapshot } from '../src/dashboard.ts'
import AcpCompactionEngine from '../src/index.ts'

function assistant(seq: number, usage?: Record<string, number>) {
  return { type: 'assistant/message', seq, data: {
    usage, stream: [{ type: 'usage', usage }], message: { content: [{ type: 'text', text: 'answer' }] },
  } }
}

test('dashboard usage covers the whole session and counts each provider report once', () => {
  const events = [
    assistant(1, { inputTokens: 20, cacheReadTokens: 70, outputTokens: 10, reasoningTokens: 4, totalTokens: 110 }),
    assistant(2, { inputTokens: 5, cacheWriteTokens: 6, outputTokens: 3, totalTokens: 1 }),
    ...Array.from({ length: 120 }, (_, i) => assistant(i + 3, { inputTokens: 10, outputTokens: 1 })),
    assistant(123),
    assistant(124, { inputTokens: -1, outputTokens: 9 }),
  ]
  const { points, usageTotals } = buildSessionTimeline(events as never)
  assert.equal(points.length, 120)
  assert.deepEqual(usageTotals.main, {
    requests: 122, missingRequests: 2, input: 1225, cacheRead: 70, cacheWrite: 6, output: 133, total: 1444,
  })
  assert.equal(usageTotals.main.total, sessionCostStats(events as never).usage.totalTokens)
})

test('a partial cache-only report is distinguishable from a fully cached input', () => {
  const { points } = buildSessionTimeline([
    assistant(1, { outputTokens: 1, cacheReadTokens: 12 }),
    assistant(2, { inputTokens: 0, outputTokens: 1, cacheReadTokens: 12 }),
  ] as never)
  assert.deepEqual(points.map(point => [point.tokens, point.inputMissing]), [[12, true], [12, undefined]])
})

test('dashboard keeps unreported cache buckets distinct from zero and incomplete calls out of totals', () => {
  const { usageTotals, points } = buildSessionTimeline([
    assistant(1, { inputTokens: 12, outputTokens: 5, cacheReadTokens: 0 }),
    assistant(2, { inputTokens: 9 }),
    assistant(3, { inputTokens: 0, outputTokens: 4 }),
  ] as never)
  assert.deepEqual(usageTotals.main, {
    requests: 2, missingRequests: 1, input: 12, cacheRead: 0, cacheWrite: null, output: 9, total: 21,
  })
  assert.deepEqual(points.map(point => point.tokens), [12, 9], 'partial input measurements remain visible on the chart')
})

test('archived dashboard separates extra summary requests from ACP and counts missing usage', async () => {
  const engine = new AcpCompactionEngine(new Context(), {})
  const events = [
    assistant(1, { inputTokens: 8, outputTokens: 5 }),
    { type: 'compaction/summary', seq: 2, data: { kernelBlockId: 'b1', shadowedTokenCount: 5000 } },
    { type: 'compaction/summary', seq: 3, data: {
      llmStreamCall: true, usage: { inputTokens: 100, cacheReadTokens: 900, outputTokens: 10 },
    } },
    { type: 'compaction/summary', seq: 4, data: { llmStreamCall: true } },
    { type: 'compaction/summary', seq: 5, data: { llmStreamCall: true, usage: {} } },
    { type: 'compaction/summary', seq: 6, data: {} },
  ]
  const sessionData = { open: async () => ({ header: { id: 'archived' }, readEvents: async () => events }) }
  const ctx = { get: (name: string) => name === 'sessionData' ? sessionData : undefined } as unknown as Context
  const { session } = await collectDashboardSnapshot(ctx, engine.env, 'archived')
  assert.equal(session?.timeline.length, 1)
  assert.deepEqual(session?.stats.usageTotals, {
    main: { requests: 1, missingRequests: 0, input: 8, cacheRead: null, cacheWrite: null, output: 5, total: 13 },
    summary: { requests: 1, missingRequests: 2, input: 100, cacheRead: 900, cacheWrite: null, output: 10, total: 1010 },
  })
})
