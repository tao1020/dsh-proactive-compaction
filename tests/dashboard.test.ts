import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { defaultCountTokens } from 'acp-kernel'
import AcpCompactionEngine from '../src/index.ts'
import { encodeAcpBlockLedger, isPluginWrittenCompaction } from '../src/block-ledger.ts'
import { overflowMarkerSummary } from '../src/messages.ts'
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
  assert.equal(timeline.history[0]!.savedTokens, timeline.totalSavedTokens, 'actual input increased despite the savings')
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
  assert.equal(timeline.history.length, 1)
  assert.equal(timeline.history[0]!.afterRequest, 6)
})

test('dashboard uses each recorded route and the exact native model policy, never a previous window', () => {
  const config = {
    auto: true, thresholdRatio: 0.9, headroomTokens: 32768,
    modelPolicies: [
      { provider: 'p', model: 'a', thresholdRatio: 0.75 },
      { provider: 'p', model: 'b', headroomTokens: 1000 },
    ],
  }
  const events: unknown[] = []
  function request(provider: string, model: string, contextWindow?: number) {
    events.push({ type: 'request/context', data: { provider, model, contextWindow } })
    events.push(usageEvent(events.length, 1000, { inputTokens: 1200 }))
  }
  request('other', 'a', 258400)
  request('p', 'a', 200001)
  request('p', 'b', 100001)
  request('p', 'c')
  request('p', 'c', 32000)
  events.push({ type: 'request/context', data: { provider: 'p', model: 'new', contextWindow: 500000 } })
  const result = buildSessionTimeline(events as never, config)
  assert.deepEqual(result.points.map(p => [p.modelWindow, p.nativeThreshold, p.nativeStatus]), [
    [258400, 225632, 'current'], [200001, 150000, 'current'], [100001, 90000, 'current'],
    [null, null, 'unknown'], [32000, null, 'unknown'],
  ])
  assert.deepEqual(result.points.map(p => p.model), ['a', 'a', 'b', 'c', 'c'])
  assert.deepEqual(result.limits, { provider: 'p', model: 'new', modelWindow: 500000, nativeThreshold: 450000, nativeStatus: 'current' })
  assert.deepEqual(buildSessionTimeline(events as never).limits, { ...result.limits, nativeStatus: 'estimated' })
  assert.deepEqual(buildSessionTimeline(events as never, { auto: false }).limits,
    { ...result.limits, nativeThreshold: null, nativeStatus: 'disabled' })
  assert.equal(buildSessionTimeline(events as never, { ...config, headroomTokens: -1 }).limits.nativeThreshold, null)
  assert.equal(buildSessionTimeline(events as never, { auto: true }).limits.nativeStatus, 'unknown')
  const small = [{ type: 'request/context', data: { provider: 'p', model: 's', contextWindow: 40000 } }] as never
  const largeTail = { ...config, retainTail: true, retainTokens: 8192 }
  assert.equal(buildSessionTimeline(small, largeTail).limits.nativeThreshold, null)
  assert.equal(buildSessionTimeline(small, { ...largeTail, modelPolicies: [{ provider: 'p', model: 's', retainRatio: 0.1 }] }).limits.nativeThreshold, 7232)
  assert.equal(buildSessionTimeline(small, { ...config, summarizationProvider: '', minSummaryTokens: 24577 }).limits.nativeThreshold, null)
  assert.equal(buildSessionTimeline(small, { ...config, summarizationProvider: '', minSummaryTokens: 24576 }).limits.nativeThreshold, 7232)
  assert.equal(buildSessionTimeline(small, { ...config, summarizationProvider: '', minSummaryTokens: 1024, maxTokens: 512 }).limits.nativeThreshold, null)
})

const preamble = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context.'
function checkpoint(compactionId: string, text = preamble, sourceCommandId?: string) {
  return { type: 'user/message', data: {
    role: 'user', content: [{ type: 'text', text }], source: { kind: 'compact-checkpoint', compactionId, sourceCommandId },
  } }
}

function summary(seq: number, data: Record<string, unknown> = {}) {
  return { type: 'compaction/summary', seq, time: 1000 + seq, data: {
    compactionId: 'c' + seq, summary: [{ type: 'text', text: 'private summary' }], shadowedTokenCount: 100, ...data,
  } }
}

test('dashboard groups only visible marks; every source retains its own row and adjacent metered inputs', () => {
  const ledger = encodeAcpBlockLedger({ kernelBlockId: 'b1' })
  const events = [
    summary(0),
    usageEvent(1, 1000, { inputTokens: 80, cacheReadTokens: 20 }),
    summary(2, { rawOutput: ledger }),
    summary(3, { rawOutput: encodeAcpBlockLedger({}) }),
    { type: 'command/run', data: { name: 'acp-prune', commandId: 'cmd', args: ' compress 1 2 note' } },
    { type: 'compaction/start', data: { compactionId: 'c6' } },
    summary(6, { rawOutput: encodeAcpBlockLedger({ tier: 1 }) }),
    summary(7, { rawOutput: encodeAcpBlockLedger({ kernelBlockId: 'b2', topic: 'context-overflow recovery' }),
      summary: [{ type: 'text', text: overflowMarkerSummary(3) }] }),
    summary(8, { llmStreamCall: true }), checkpoint('c8'),
    summary(10), checkpoint('c10', preamble, 'cmd2'),
    summary(12, { llmStreamCall: true }), checkpoint('wrong'),
    summary(14), checkpoint('c14', 'ordinary text'),
    usageEvent(16, 1600, { outputTokens: 42 }),
    usageEvent(17, 1700, { inputTokens: 10, cacheWriteTokens: 15 }),
    summary(18, { tier: 2 }),
  ]
  const { history, compactions, foldCount } = buildSessionTimeline(events as never)
  assert.equal(foldCount, 10)
  assert.deepEqual(history.map(h => h.source), [
    'unknown', 'acp-tool', 'acp', 'acp-command', 'acp-overflow', 'dsh', 'dsh-command', 'unknown', 'unknown', 'acp',
  ])
  assert.deepEqual(compactions.map(m => [m.atPoint, m.source, m.count, m.shadowed]), [
    [0, 'unknown', 1, 100], [1, 'acp', 4, 400], [1, 'dsh', 2, 200], [1, 'unknown', 2, 200],
  ])
  assert.equal(history[0]!.beforeTokens, null)
  assert.equal(history[0]!.afterTokens, 100)
  assert.ok(history.slice(1, -1).every(h => h.afterRequest === 1 && h.beforeTokens === 100 && h.afterTokens === 25))
  assert.deepEqual(history.at(-1), {
    seq: 18, time: 1018, source: 'acp', afterRequest: 2, beforeTokens: 25, afterTokens: null,
    savedTokens: 100 - defaultCountTokens('private summary'),
  })
  assert.doesNotMatch(JSON.stringify(history), /private summary|rawOutput|kernelBlockId|compactionId/)
  assert.equal(isPluginWrittenCompaction({}), true, 'replay still accepts missing legacy rawOutput')
  assert.equal(isPluginWrittenCompaction({ rawOutput: encodeAcpBlockLedger({}) }), true)
  assert.equal(isPluginWrittenCompaction({ rawOutput: [{ type: 'text', text: 'not a ledger' }] }), false)
})

test('dashboard retains more than 40 marks and does not clamp a pending summary to the last request', () => {
  const events: unknown[] = []
  for (let i = 0; i < 125; i++) {
    events.push(usageEvent(i * 2, i, { inputTokens: i + 1 }), summary(i * 2 + 1, { kernelBlockId: 'b' + i }))
  }
  const result = buildSessionTimeline(events as never)
  assert.equal(result.history.length, 125)
  assert.equal(result.compactions.length, 120)
  assert.equal(result.compactions[0]!.seq, 9)
  assert.equal(result.compactions[0]!.atPoint, 0)
  assert.equal(result.compactions.at(-1)!.seq, 247)
  assert.equal(result.history.at(-1)!.afterTokens, null)
})

test('dashboard refuses to infer the trigger from summary text or an unrelated command', () => {
  const events = [
    summary(1, { summary: overflowMarkerSummary(1), rawOutput: encodeAcpBlockLedger({ kernelBlockId: 'b1' }) }),
    { type: 'command/run', data: { name: 'acp-prune', args: 'compress 1 3 note' } },
    { type: 'compaction/start', data: { compactionId: 'other' } },
    summary(4, { rawOutput: encodeAcpBlockLedger({}) }),
    summary(5, { summary: preamble, rawOutput: [{ type: 'text', text: preamble }] }),
    summary(6, { sourceCommandId: 'cmd' }), checkpoint('c6'),
  ]
  assert.deepEqual(buildSessionTimeline(events as never).history.map(row => row.source), ['acp-tool', 'acp', 'unknown', 'dsh-command'])
})

test('dashboard snapshot exposes live pressure, window and history without model calls', async () => {
  const ctx = new Context()
  const engine = new AcpCompactionEngine(ctx, { modelContextLimit: 100000, userVerbatimKeep: 1, coreOverrides: { userVerbatimKeep: 1 } })
  const session = buildTextSession(8)
  let service: unknown = engine
  const agent = {
    id: session.id,
    session,
    options: { provider: 'test-provider', model: 'test-model' },
    ctx: { get: (name: string) => name === 'compaction' ? service : ctx.get(name as never) },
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
  assert.equal(snapshot.session!.limits.modelWindow, null, 'manual ACP budget is not a model window')
  const recorded = { provider: 'test-provider', model: 'switched-model', modelWindow: 258400 }
  session.append('request/context', { provider: recorded.provider, model: recorded.model, contextWindow: recorded.modelWindow })
  const before = session.snapshotEvents().length
  const acpOnly = await collectDashboardSnapshot(hostCtx, engine.env)
  assert.deepEqual(acpOnly.session!.limits, { ...recorded, nativeThreshold: 225632, nativeStatus: 'estimated' })
  service = { config: { auto: true, thresholdRatio: 0.7, headroomTokens: 1000 } }
  const native = await collectDashboardSnapshot(hostCtx, engine.env)
  assert.equal(native.session!.pressure?.window.limit, 100000)
  assert.deepEqual(native.session!.limits, { ...recorded, nativeThreshold: 180880, nativeStatus: 'current' })
  service = { config: { auto: true, modelPolicies: [{ get provider() { throw new Error('unavailable') } }] } }
  const unavailable = await collectDashboardSnapshot(hostCtx, engine.env)
  assert.deepEqual(unavailable.session!.limits, { ...recorded, nativeThreshold: 225632, nativeStatus: 'estimated' })
  assert.equal((await collectDashboardSnapshot(hostCtx, engine.env, 'closed')).session, null, 'reject a different session from get()')
  assert.equal(session.snapshotEvents().length, before)
})

test('dashboard and ACP follow the isolated preset, not the root, and leave room for a last reminder', async () => {
  const engine = new AcpCompactionEngine(new Context(), { modelContextLimit: 272000,
    nudgeMinContextLimitPct: 0.55, nudgeMaxContextLimitPct: 0.75, nudgeEmergencyThresholdPct: 0.85 })
  const session = buildTextSession(4)
  session.append('request/context', { provider: 'p', model: 'new', contextWindow: 258400 })
  let policy = { auto: true, thresholdRatio: 0.9, headroomTokens: 32768 }
  const presets = {
    serviceFor(target: unknown, name: string) {
      assert.equal(this, presets)
      assert.equal(target, agent)
      assert.equal(name, 'compaction')
      return { config: policy }
    },
  }
  const agent = { session, options: { provider: 'p', model: 'old' }, ctx: { get(name: string) {
    if (name === 'compaction') return engine
    if (name === 'agentPresets') return presets
    if (name === 'llm') return { resolveModelInfo: async () => ({ defaultMaxTokens: 8192 }) }
    if (name === 'sessionProjections') return { snapshot: () => ({ values: { contextPressure: { projectedTokens: 209834 } } }) }
  } } }
  const ctx = { get(name: string) {
    if (name === 'sessions') return { list: () => [session] }
    if (name === 'agents') return { list: () => [agent] }
  } } as unknown as Context
  const snapshot = async () => (await collectDashboardSnapshot(ctx, engine.env)).session!
  const live = await snapshot()
  assert.equal(live.limits.nativeStatus, 'current')
  assert.equal(live.limits.nativeThreshold, 225632)
  assert.equal(live.pressure!.window.limit, 250208)
  assert.equal(live.pressure!.window.configuredLimit, 272000)
  const { minPct, maxPct, emergencyPct } = live.pressure!.thresholds
  assert.equal(Math.round(emergencyPct * 250208), 203068)
  assert.ok(minPct < maxPct && maxPct < emergencyPct && maxPct <= 0.75)
  policy = { ...policy, auto: false }
  const disabled = await snapshot()
  assert.equal(disabled.limits.nativeStatus, 'disabled')
  assert.equal(disabled.pressure!.thresholds.emergencyPct, 0.85)
  policy = { ...policy, auto: true, thresholdRatio: 0.6 }
  const custom = await snapshot()
  assert.equal(custom.limits.nativeThreshold, 155040)
  assert.ok(custom.pressure!.thresholds.emergencyPct * 250208 <= 139537)
  assert.equal(engine.env.modelContextLimit, 272000, 'never rewrite the configured cap')
})

test('dashboard reads the current projection independently of a manual ACP budget without rewriting history', async () => {
  const engine = new AcpCompactionEngine(new Context(), { modelContextLimit: 272000 })
  const session = buildTextSession(2)
  session.append('request/context', { provider: 'p', model: 'new' })
  session.append('assistant/message', {
    turn: 1, step: 2, stream: [], usage: { inputTokens: 12400, outputTokens: 50 },
    message: createAssistantMessage({ content: [{ type: 'text', text: 'reply' }], provider: 'p', model: 'new' }),
  }, { surfaceOp: 'append' })
  const projections = { snapshot: () => ({ values: { contextPressure: { contextWindow: 828400, projectedTokens: 150265 } } }) }
  const config = {
    auto: true, thresholdRatio: 0.9, headroomTokens: 32768,
    modelPolicies: [{ provider: 'p', model: 'old', thresholdRatio: 0.6 }],
  }
  let probes = 0
  const agent = {
    id: session.id, session, options: { provider: 'p', model: 'old' },
    ctx: { get(name: string) {
      if (name === 'sessionProjections') return projections
      if (name === 'compaction') return { config }
      if (name === 'llm') probes++
    } },
  }
  const ctx = {
    get(name: string) {
      if (name === 'sessions') return { list: () => [session] }
      if (name === 'agents') return { list: () => [agent] }
    },
  } as unknown as Context
  const snapshot = await collectDashboardSnapshot(ctx, engine.env)
  assert.equal(snapshot.session?.pressure?.window.limit, 272000)
  assert.deepEqual(snapshot.session?.limits,
    { provider: 'p', model: 'new', modelWindow: 828400, nativeThreshold: 745560, nativeStatus: 'current' })
  assert.equal(snapshot.session?.timeline[0]?.modelWindow, null)
  assert.equal(snapshot.session?.timeline[0]?.nativeThreshold, null)
  assert.equal(probes, 1, 'read the output limit for this route, even with a manual ceiling')

  const byRoute = (model: string) => collectDashboardSnapshot(ctx, {
    ...engine.env,
    windowFor: async () => ({
      source: 'auto', provider: 'p', model, limit: 242016, rawLimit: 258400, outputReserved: 16384,
    }),
  })
  const switched = await byRoute('new')
  assert.equal(switched.session?.pressure?.window.limit, 242016)
  assert.equal(switched.session?.limits.modelWindow, 258400)
  assert.equal(switched.session?.limits.nativeThreshold, 225632)
  const stale = await byRoute('old')
  assert.equal(stale.session?.limits.model, 'new')
  assert.equal(stale.session?.limits.modelWindow, null)
})

test('dashboard opens an explicitly selected evicted session read-only and validates its identity', async () => {
  const engine = new AcpCompactionEngine(new Context(), {})
  const opened: string[] = []
  const sessionData = {
    async open(id: string, options: unknown) {
      opened.push(id)
      assert.deepEqual(options, { mode: 'read' })
      return {
        header: { id: 'archived', cwd: '/example/work' },
        async readEvents() {
          return [
            { type: 'request/context', data: { provider: 'p', model: 'm', contextWindow: 258400 } },
            usageEvent(2, 100, { inputTokens: 150265 }),
            { type: 'request/context', data: { provider: 'p', model: 'new' } },
            usageEvent(4, 102, { inputTokens: 1200 }),
          ]
        },
      }
    },
  }
  const ctx = { get: (name: string) => name === 'sessionData' ? sessionData : undefined } as unknown as Context
  assert.equal((await collectDashboardSnapshot(ctx, engine.env)).session, null)
  assert.equal((await collectDashboardSnapshot(ctx, engine.env, '../unsafe')).session, null)
  assert.equal((await collectDashboardSnapshot(ctx, engine.env, 'other')).session, null)
  const snapshot = await collectDashboardSnapshot(ctx, engine.env, 'archived')
  assert.deepEqual(opened, ['other', 'archived'])
  assert.equal(snapshot.selectedId, 'archived')
  assert.equal(snapshot.session?.pressure, null)
  assert.deepEqual(snapshot.session?.timeline.map(p => [p.modelWindow, p.nativeThreshold, p.nativeStatus]), [
    [258400, 225632, 'estimated'], [null, null, 'unknown'],
  ])
  assert.equal(snapshot.session?.limits.model, 'new')
  assert.equal(snapshot.session?.limits.modelWindow, null)
})

test('dashboard keeps metered history without a live agent but never substitutes another session', async () => {
  const engine = new AcpCompactionEngine(new Context(), {})
  const session = buildTextSession(2)
  session.append('request/context', { provider: 'p', model: 'm', contextWindow: 200000 })
  const sessions = { list: () => [session], get: () => { throw new Error('closed') } }
  const ctx = { get: (name: string) => name === 'sessions' ? sessions : undefined } as unknown as Context
  const result = await collectDashboardSnapshot(ctx, engine.env, String(session.id))
  assert.equal(result.session!.pressure, null)
  assert.equal(result.session!.manualGuides, undefined, 'never use a default budget for an archived session')
  const manual = new AcpCompactionEngine(new Context(), {
    modelContextLimit: 272000,
    nudgeMinContextLimitPct: 0.45, nudgeMaxContextLimitPct: 0.7, nudgeEmergencyThresholdPct: 0.85,
  })
  const archived = await collectDashboardSnapshot(ctx, manual.env, String(session.id))
  assert.equal(archived.session!.pressure, null)
  const guides = archived.session!.manualGuides!
  assert.deepEqual(guides.window, { limit: 200000, source: 'explicit', configuredLimit: 272000 })
  assert.equal(guides.thresholds.minPct, 0.45)
  assert.equal(Math.round(guides.thresholds.emergencyPct * 200000), 150508)
  const fixed = new AcpCompactionEngine(new Context(), { modelContextLimit: 272000, autoModelContextLimit: false })
  const fixedView = await collectDashboardSnapshot(ctx, fixed.env, String(session.id))
  assert.equal(fixedView.session!.manualGuides!.window.limit, 272000)
  assert.equal(Math.round(fixedView.session!.manualGuides!.thresholds.emergencyPct * 272000), 150508)
  assert.equal(result.session!.limits.nativeStatus, 'estimated')
  assert.equal(result.session!.limits.modelWindow, 200000)
  const closed = await collectDashboardSnapshot(ctx, engine.env, 'closed')
  assert.equal(closed.selectedId, null)
  assert.equal(closed.session, null)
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
