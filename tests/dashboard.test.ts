import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defaultCountTokens } from 'acp-kernel'
import AcpCompactionEngine from '../src/index.ts'
import {
  buildSessionTimeline,
  collectDashboardSnapshot,
  DASHBOARD_RPC_PATH,
  registerDashboardRpc,
} from '../src/dashboard.ts'
import { buildTextSession } from './helpers.ts'

function usageEvent(seq: number, time: number, usage: Record<string, number>): unknown {
  return { type: 'assistant/message', seq, time, data: { usage } }
}

test('dashboard timeline reads provider usage, cache hit and compaction marks', () => {
  const events = [
    usageEvent(10, 1000, { inputTokens: 100, outputTokens: 20 }),
    { type: 'compaction/summary', seq: 15, time: 1500, data: { shadowedTokenCount: 500, summary: [{ type: 'text', text: 'summary of five hundred tokens' }] } },
    usageEvent(20, 2000, { inputTokens: 30, cacheReadTokens: 170, cacheWriteTokens: 10, outputTokens: 5 }),
  ]
  const timeline = buildSessionTimeline(events as never)
  assert.equal(timeline.totalPoints, 2)
  assert.equal(timeline.points[0]!.tokens, 100)
  assert.equal(timeline.points[0]!.hitPct, null)
  assert.equal(timeline.points[1]!.tokens, 210)
  assert.ok(Math.abs(timeline.points[1]!.hitPct! - (170 / 210) * 100) < 1e-9)
  assert.equal(timeline.peakTokens, 210)
  assert.equal(timeline.foldCount, 1)
  assert.equal(timeline.totalSavedTokens, 500 - defaultCountTokens('summary of five hundred tokens'))
  assert.equal(timeline.compactions.length, 1)
  assert.equal(timeline.compactions[0]!.atPoint, 1)
  assert.equal(timeline.compactions[0]!.shadowed, 500)
})

test('dashboard timeline caps the chart window and adjusts compaction marks', () => {
  const events: unknown[] = []
  for (let index = 0; index < 130; index += 1) {
    events.push(usageEvent(index * 2 + 1, 1000 + index, { inputTokens: 10 + index, outputTokens: 1 }))
    if (index === 5) events.push({ type: 'compaction/summary', seq: index * 2 + 2, time: 1100, data: { shadowedTokenCount: 100 } })
  }
  const timeline = buildSessionTimeline(events as never)
  assert.equal(timeline.totalPoints, 130)
  assert.equal(timeline.points.length, 120)
  assert.equal(timeline.points[0]!.tokens, 20)
  // The early compaction fell outside the retained window and must not clamp onto point 0.
  assert.equal(timeline.compactions.length, 0)
})

test('dashboard snapshot exposes live pressure, window and history without model calls', async () => {
  const ctx = new Context()
  const engine = new AcpCompactionEngine(ctx, { modelContextLimit: 100000, userVerbatimKeep: 1, coreOverrides: { userVerbatimKeep: 1 } })
  const session = buildTextSession(8)
  const agent = {
    id: session.id,
    session,
    options: { provider: 'test-provider', model: 'test-model' },
    ctx,
  } as unknown as Agent
  const hostCtx = {
    get(name: string) {
      if (name === 'sessions') return { list: () => [session], get: () => session }
      if (name === 'agents') return { list: () => [agent] }
      return undefined
    },
  } as unknown as Context
  const snapshot = await collectDashboardSnapshot(hostCtx, engine.env)
  assert.equal(snapshot.sessions.length, 1)
  assert.equal(snapshot.selectedId, session.id)
  assert.ok(snapshot.session)
  assert.equal(snapshot.session!.available, true)
  assert.ok(snapshot.session!.pressure)
  assert.equal(snapshot.session!.pressure!.window.limit, 100000)
  assert.ok(snapshot.session!.pressure!.thresholds.maxPct > 0)
  assert.equal(snapshot.session!.totalPoints, 0)
})

test('dashboard RPC is owner-only, bounded and delegates the selected session', async () => {
  let route: string | undefined
  let handler: ((endpoint: string, payload: unknown, signal: AbortSignal, peer?: { principal?: { kind?: string } }) => Promise<any>) | undefined
  const calls: Array<string | undefined> = []
  const connection = {
    allowsRemoteAuthorities: false,
    rpc: {
      handle(path: string, callback: typeof handler) {
        route = path
        handler = callback
        return () => {}
      },
    },
  }
  const hostCtx = {
    inject(names: string[], callback: (scope: unknown) => unknown) {
      assert.deepEqual(names, ['connection', 'webServer'])
      return callback({ connection })
    },
    logger: { warn() {} },
  } as unknown as Context
  registerDashboardRpc(hostCtx, {
    async dashboardSnapshot(sessionId?: string) {
      calls.push(sessionId)
      return { generatedAt: 1, sessions: [], selectedId: sessionId ?? null, session: null }
    },
  })
  assert.equal(route, DASHBOARD_RPC_PATH)
  assert.equal(typeof handler, 'function')
  const signal = new AbortController().signal
  const owner = { principal: { kind: 'owner' } }

  const ok = await handler!('api', { action: 'dashboard', sessionId: 'session-a' }, signal, owner)
  assert.equal(ok.ok, true)
  assert.deepEqual(calls, ['session-a'])

  const notOwner = await handler!('api', { action: 'dashboard' }, signal, { principal: { kind: 'external' } })
  assert.equal(notOwner.ok, false)
  assert.equal(notOwner.error.code, 'forbidden')

  const badAction = await handler!('api', { action: 'other' }, signal, owner)
  assert.equal(badAction.ok, false)
  assert.equal(badAction.error.code, 'invalid')

  const tooLong = await handler!('api', { action: 'dashboard', sessionId: 'x'.repeat(200) }, signal, owner)
  assert.equal(tooLong.ok, false)
  assert.equal(tooLong.error.code, 'invalid')

  connection.allowsRemoteAuthorities = true
  const remote = await handler!('api', { action: 'dashboard' }, signal, owner)
  assert.equal(remote.ok, false)
  assert.equal(remote.error.code, 'forbidden')
})
