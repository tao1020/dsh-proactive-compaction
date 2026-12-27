import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { defaultCountTokens } from 'acp-kernel'
import { buildSessionTimeline, collectDashboardSnapshot } from '../src/dashboard.ts'
import AcpCompactionEngine from '../src/index.ts'

function claim(seq: number, shadowedTokenCount: number, start = 1) {
  return { type: 'compaction/summary', seq, data: {
    compactionId: 'c' + seq, shadowedTokenCount, shadowedRange: { start, end: start },
    summary: [{ type: 'text', text: '原始摘要' }],
    usage: { inputTokens: 2000, outputTokens: 300, cacheReadTokens: 400 },
  } }
}

function checkpoint(seq: number, text: string, start = 1) {
  return { type: 'user/message', seq, data: {
    role: 'user', content: [{ type: 'text', text }],
    source: { kind: 'compact-checkpoint', compactionId: 'c' + (seq - 1) },
  }, surfaceOp: { op: 'replace', startSeq: start, endSeq: start } }
}

test('savings price the full replacement once, including quotes, without subtracting generation or counting prunes', async () => {
  // Fixed host heuristic: message (4), one text block (4), 16 chars (4).
  const events = [
    claim(2, 100), checkpoint(3, '原始摘要' + '引用原文'.repeat(3)),
    { type: 'compaction/prune', seq: 4, data: { shadowedTokenCount: 999 } },
    // Distillation replaces the last checkpoint. Its prior price cancels.
    claim(5, 12, 3), checkpoint(6, '精炼摘要', 3),
  ]
  const dashboard = buildSessionTimeline(events as never)
  assert.deepEqual(dashboard.history.map(h => h.savedTokens), [88, 3])
  assert.deepEqual(dashboard.contextSavings, { netTokens: 91, missing: 0, estimated: 0 })
  const ctx = { get: (name: string) => name === 'sessionData' ? {
    open: async () => ({ header: { id: 'session' }, readEvents: async () => events }),
  } : undefined } as unknown as Context
  const engine = new AcpCompactionEngine(new Context(), {})
  const snapshot = await collectDashboardSnapshot(ctx, engine.env, 'session')
  assert.deepEqual(snapshot.session?.stats.contextSavings, dashboard.contextSavings)
  assert.equal(snapshot.session?.stats.totalSavedTokens, 91)
})

test('signed checkpoint growth offsets savings while the legacy total remains non-negative', () => {
  const events = [claim(2, 10), checkpoint(3, 'abc'), claim(4, 2), checkpoint(5, 'abc')]
  const dashboard = buildSessionTimeline(events as never)
  assert.deepEqual(dashboard.history.map(h => h.savedTokens), [1, -7])
  assert.deepEqual(dashboard.contextSavings, { netTokens: -6, missing: 0, estimated: 0 })
  assert.equal(dashboard.totalSavedTokens, 0)
})

test('unpriced or mismatched replacements remain missing without inflating or reducing the known total', () => {
  const events = [
    claim(2, 100), checkpoint(3, 'abc'),
    claim(4, 0), checkpoint(5, 'ignored'),
    claim(6, 300), checkpoint(7, 'wrong range', 2),
    claim(8, 400), checkpoint(10, 'wrong id'),
    claim(11, 500), { ...checkpoint(12, 'wrong operation'), surfaceOp: 'append' },
    claim(13, 600),
  ]
  const dashboard = buildSessionTimeline(events as never)
  assert.deepEqual(dashboard.history.map(h => h.savedTokens), [91, null, null, null, null, null])
  assert.deepEqual(dashboard.contextSavings, { netTokens: 91, missing: 5, estimated: 0 })
})

test('only legacy text-only summaries with a known original price use the old estimate', () => {
  const events = [
    { type: 'compaction/summary', seq: 1, data: { shadowedTokenCount: 120, summary: '摘要' } },
    { type: 'compaction/summary', seq: 2, data: { summary: '无原文计数' } },
    { type: 'compaction/summary', seq: 3, data: { shadowedTokenCount: 500 } },
  ]
  const dashboard = buildSessionTimeline(events as never)
  assert.deepEqual(dashboard.contextSavings, { netTokens: 120 - defaultCountTokens('摘要'), missing: 2, estimated: 1 })
})
