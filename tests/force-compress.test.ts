import { test, type TestContext } from 'node:test'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { buildSessionTimeline } from '../src/dashboard.ts'
import { acpCommand } from '../src/commands.ts'
import { AMBIENT_FRAME_PREFIX, overflowMarkerSummary, withSummaryFramePrefix } from '../src/messages.ts'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Session } from './session.ts'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createScope } from '@deepseek-ai/dsh-scope'
import AcpCompactionEngine, { resolveAcpConfig, type ForceCompressMode } from '../src/index.ts'
import { appendUser, appendAssistant, appendToolCall, appendToolResult, appendTurn } from './helpers.ts'
import { readFileSync } from 'node:fs'

/**
 * 0.7.0 — forceCompress (tools-only) PROMPT-LEVEL enforcement.
 *
 * Pre-0.7.0 this used `tools.restrict({ allow: ['compress'] })`, which caused
 * three measured bugs on a real flash session (2026-12-11):
 *   (1) a failed compress left the restriction un-released for the whole turn
 *       (release was gated ONLY on `compaction/summary`), so `read` / `job_kill`
 *       / `memory_log` became "unknown tool";
 *   (2) the 75→4 tool-list flip invalidated the prompt-prefix cache for two
 *       steps (~199K tokens re-sent uncached);
 *   (3) two plugins both calling restrict() intersect to a deadlock.
 *
 * 0.7.0 enforces through a STABLE prompt message instead: a nudge sets a pin for
 * the turn, and every FOLLOWING step in that pinned turn appends one constant
 * strong instruction to `decision.messages`. No tool is ever hidden. This file
 * asserts the new contract end-to-end through the real cordis event bus.
 *
 * The session content comes from a REAL long-session capture; only the pressure
 * SIGNAL is injected (sessionProjections.contextPressure.projectedTokens), the
 * same seam the host uses. The kernel makes its REAL nudge decision.
 */

const FIXTURE = new URL('./fixtures/real-session-excerpt.json', import.meta.url)
const excerpt = JSON.parse(readFileSync(FIXTURE, 'utf8')) as {
  source: string
  messages: { role: 'user' | 'assistant'; seq: number; text: string }[]
}

const longToolResult = readFileSync(
  new URL('./fixtures/real-long-tool-result.txt', import.meta.url),
  'utf8',
)

function sessionFromExcerpt(id: string): Session {
  const session = Session.create(id)
  appendTurn(session, 1)
  for (const m of excerpt.messages) {
    if (m.role === 'user') appendUser(session, m.text)
    else appendAssistant(session, m.text)
  }
  appendToolCall(session, 'inspect real session', 'real-call-1')
  appendToolResult(session, longToolResult, 'real-call-1')
  return session
}

interface TestAgent {
  agent: Agent
  dispose: () => Promise<void>
}

interface ToolHarness {
  root: Context
  tools: {
    register: (definition: unknown) => () => void
    getAll: () => readonly { name: string }[]
  }
  dispose: () => Promise<void>
}

/** Mount the host services this plugin actually talks to. */
async function mountTools(): Promise<ToolHarness> {
  const root = new Context()
  // DSH 0.4 inject chain: SessionProjectionRegistry → sessionData,
  // SystemPrompt → sessionProjections, Tools → systemPrompt.
  await root.plugin(MemorySessionDataService, {})
  await root.plugin(SessionProjectionRegistry, {})
  await root.plugin(SystemPrompt, {})
  const fiber = root.plugin(Tools, {})
  await fiber
  await root.plugin(NativeToolRegistry, {})
  const tools = root.get('tools') as unknown as ToolHarness['tools']
  if (tools === undefined) throw new Error('DSH 0.4 ToolsService did not activate; check the inject chain')
  tools.register({
    name: 'bash',
    description: 'bash',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => ({}) },
    execute: async () => ({}),
  })
  return { root, tools, dispose: () => fiber.dispose() }
}

async function agentWithPressure(
  host: ToolHarness,
  session: Session,
  projectedTokens: number,
  llm?: object,
): Promise<TestAgent> {
  const projections = {
    snapshot: () => ({ values: { contextPressure: { projectedTokens } } }),
  }
  const agent = {
    id: session.id,
    session,
    options: { provider: 'test-provider', model: 'test-model' },
  } as unknown as Agent
  const scope = createScope(host.root, agent)
  const ctx = new Proxy(scope.ctx, {
    get(target, property, receiver) {
      if (property === 'get') {
        return (name: string) =>
          name === 'sessionProjections' ? projections : name === 'llm' && llm ? llm : (target as unknown as { get: (n: string) => unknown }).get(name)
      }
      return Reflect.get(target, property, receiver)
    },
  })
  ;(agent as unknown as { ctx: unknown }).ctx = ctx
  return {
    agent,
    dispose: async () => { await scope.dispose() },
  }
}

async function mountEngine(
  root: Context,
  config: Record<string, unknown>,
): Promise<{ fiber: { dispose: () => Promise<void> }; engine: AcpCompactionEngine }> {
  let engine: AcpCompactionEngine | undefined
  const fiber = root.plugin((ctx) => {
    engine = new AcpCompactionEngine(ctx, {
      autoModelContextLimit: false,
      modelContextLimit: 1000,
      ...config,
    } as never)
  })
  await fiber
  if (engine === undefined) throw new Error('engine did not mount')
  return { fiber, engine }
}

interface StepDecision {
  kind: string
  messages: {
    role?: string
    content?: { type?: string; text?: string }[]
    source?: { form?: string }
  }[]
}

/** Run one pre-step through the real bus; producer returns a benign enter. */
async function preStep(root: Context, agent: Agent, modelSelection?: { provider: string; model: string }): Promise<StepDecision> {
  return await root.waterfall(
    'agent/pre-step' as never,
    { agent, modelSelection } as never,
    async () => ({ kind: 'enter', messages: [] }) as never,
  ) as StepDecision
}

/** The stable strong instruction message(s) appended while pinned. */
function forceInstructions(decision: StepDecision): string[] {
  return (decision.messages ?? [])
    // `form: 'all'` is this row's declared prune contract (docs/form-spec.md).
    .filter((m) => m.source?.form === 'all' && m.source?.kind === 'plugin:dsh-proactive-compaction')
    .flatMap((m) => (m.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? ''))
}

async function resolveToolNames(host: ToolHarness, _agent: Agent): Promise<string[]> {
  // DSH 0.4 removed ToolsService.resolve()/view(); the unscoped tools this
  // test registers are read back through the root registry's getAll().
  return host.tools.getAll().map((tool) => tool.name).sort()
}

const ALL_TOOLS = ['acp_status', 'bash', 'compress', 'decompress', 'search_context']

function emitSummary(root: Context, session: Session): void {
  root.emit('session/event' as never, session as never, {
    type: 'compaction/summary',
    time: Date.now(),
    seq: 1,
    data: {},
  } as never)
}

function startTurn(session: Session, turn: number): void {
  appendTurn(session, turn)
}

// Keep the input and replacement in the dashboard's host-token units.
function batchSession(id: string, savings: number[]) {
  const session = Session.create(id)
  appendTurn(session, 1)
  const summary = 'Completed inspection. The verified results are recorded in the test report.'
  const overhead = withSummaryFramePrefix(summary).length
  const ranges = savings.map((net, i) => {
    appendAssistant(session, 'x'.repeat(4 * net + overhead), 1, i + 1)
    const seq = session.surface.nodes.at(-1)!
    return { startSeq: seq, endSeq: seq, summary }
  })
  for (let i = 0; i < 5; i++) appendAssistant(session, 'recent'.repeat(900), 1, 20 + i)
  return { session, ranges }
}

async function batchHarness(t: TestContext, id: string, savings: number[], pressure = 150_000) {
  const host = await mountTools()
  const { fiber, engine } = await mountEngine(host.root, { forceCompress: 'tools-only', modelContextLimit: 256_000,
    nudgeEmergencyThresholdPct: 0.9, nudgeMaxContextLimitPct: 0.75 })
  const { session, ranges } = batchSession(id, savings)
  const scoped = await agentWithPressure(host, session, pressure)
  t.after(async () => { await scoped.dispose(); await fiber.dispose(); await host.dispose() })
  let step = 30
  const request = () => appendAssistant(session, `request ${++step}`, 1, step)
  async function call(name: 'compress' | 'acp_status', args: Record<string, unknown>, agent = scoped.agent) {
    const tool = host.tools.getAll().find(tool => tool.name === name) as ToolDefinition
    const exec = { agent, name, callId: `${name}-${step}`, signal: new AbortController().signal } as unknown as ToolRunContext
    return (await tool.execute(args, exec) as { text: string }).text
  }
  function compress(content: typeof ranges, agent = scoped.agent) {
    request()
    return call('compress', { content }, agent)
  }
  const status = () => call('acp_status', {})
  return { agent: scoped.agent, host, engine, session, ranges, compress, request, status, pre: () => preStep(host.root, scoped.agent) }
}

test('first pre-step of a model switch uses the selected route in both directions', async t => {
  const host = await mountTools()
  const { fiber } = await mountEngine(host.root, { autoModelContextLimit: true, modelContextLimit: 1_000_000 })
  t.after(async () => { await fiber.dispose(); await host.dispose() })
  const windows = { small: 258_400, large: 1_000_000 }
  for (const model of ['small', 'large'] as const) {
    const old = model === 'small' ? 'large' : 'small'
    const { session } = batchSession(`switch-${model}`, [6841])
    session.append('request/context', { provider: 'p', model: old, contextWindow: windows[old] })
    const probed: string[] = []
    const scoped = await agentWithPressure(host, session, 209_834, {
      resolveModelInfo: async (provider: string, selected: keyof typeof windows) => {
        probed.push(`${provider}/${selected}`)
        return { context: { contextWindow: windows[selected] } }
      },
    })
    try {
      const decision = await preStep(host.root, scoped.agent, { provider: 'p', model })
      assert.deepEqual(probed, [`p/${model}`])
      assert.equal(JSON.stringify(decision.messages).includes('CRITICAL CONTEXT PRESSURE'), model === 'small')
    } finally { await scoped.dispose() }
  }
})

test('model batches: emergency before the native fallback applies to both the reminder and compress', async t => {
  const { pre, session, ranges, compress } = await batchHarness(t, 'batch-native-pressure', [6841], 209_834)
  session.append('request/context', { provider: 'p', model: 'new', contextWindow: 258_400 })
  assert.match(JSON.stringify((await pre()).messages), /CRITICAL CONTEXT PRESSURE/)
  assert.match(await compress([ranges[0]!]), /Compressed 1 block/)
})

test('model batches: a low-yield offer does not arm force, but emergency can still nudge', async t => {
  const { host, pre, session } = await batchHarness(t, 'batch-small-offer', [6841], 200_000)
  assert.equal((await pre()).messages.length, 0)
  assert.deepEqual(forceInstructions(await pre()), [])
  const emergency = await agentWithPressure(host, session, 230_400)
  try {
    assert.match(JSON.stringify((await preStep(host.root, emergency.agent)).messages), /CRITICAL CONTEXT PRESSURE/)
  } finally { await emergency.dispose() }
})

test('model batches: suppress reminders through the fifth request and keep sessions independent', async t => {
  const { host, ranges, compress, request, pre } = await batchHarness(t, 'batch-remind', [31839, 45000], 200_000)
  assert.match(await compress([ranges[0]!]), /Compressed 1 block/)
  const other = await agentWithPressure(host, batchSession('batch-sibling', [45000]).session, 200_000)
  try {
    assert.match(JSON.stringify((await preStep(host.root, other.agent)).messages), /COMPRESSION REQUIRED/)
  } finally { await other.dispose() }
  for (let i = 0; i < 5; i++) {
    assert.equal((await pre()).messages.length, 0, `no nudge before request ${i + 1}`)
    request()
  }
  assert.match(JSON.stringify((await pre()).messages), /COMPRESSION REQUIRED/)
})

test('model batches: 6,841 + 5,237 pass together, not separately; deferral writes nothing', async t => {
  const { session, ranges, engine, compress } = await batchHarness(t, 'batch-combine', [6841, 5237])
  const [first, second] = ranges
  assert.match(await compress([first!, first!]), /deferred.*6841.*10000/i)
  assert.match(await compress([second!]), /deferred.*5237.*10000/i)
  assert.equal(session.snapshotEvents().filter(e => e.type === 'compaction/summary').length, 0)
  assert.equal(engine.env.store.stateFor(session).blocks.length, 0)
  assert.equal(engine.env.compressCallIdsToHide?.size, 0)
  assert.match(await compress(ranges), /Compressed 2 block/)
  const timeline = buildSessionTimeline(session.snapshotEvents())
  assert.deepEqual(timeline.history.map(row => row.savedTokens), [6841, 5237])
})

test('model batches: rejected and overlapping spans do not contribute to net savings', async t => {
  const { session, ranges, compress } = await batchHarness(t, 'batch-skip', [6841, 5237])
  const [first, second] = ranges
  const rejected = { ...second!, summary: `${AMBIENT_FRAME_PREFIX} transient data` }
  assert.match(await compress([first!, rejected]), /deferred.*6841/i)
  const overlapping = { ...first!, endSeq: second!.endSeq }
  assert.match(await compress([first!, overlapping]), /deferred.*6841/i)
  assert.equal(session.snapshotEvents().some(e => e.type === 'compaction/summary'), false)
  assert.match(await compress(ranges), /Compressed 2 block/)
})

test('model batches: manual compression and provider overflow recovery do not start cooldown', async t => {
  const { agent, host, engine, session, ranges, status } = await batchHarness(t, 'batch-non-model', [3166, 6841])
  const { startSeq, endSeq, summary } = ranges[0]!
  const command = acpCommand(engine.env)
  const manual = await command.handler({ agent, rawInput: `compress ${startSeq} ${endSeq} ${summary}` } as never)
  assert.match(JSON.stringify(manual), /Compressed seqs/)
  assert.doesNotMatch(await status(), /cooldown active/i)
  const failure = { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'input too long' }
  const recovery = await host.root.waterfall('agent/request-finish', {
    agent, turn: 1, step: 25, reason: { kind: 'error', failure }, signal: new AbortController().signal,
  }, () => Promise.resolve(undefined))
  assert.equal(recovery?.kind, 'retry')
  assert.equal(buildSessionTimeline(session.snapshotEvents()).history.at(-1)?.source, 'acp-overflow')
  assert.doesNotMatch(await status(), /cooldown active/i)
})

test('model batches: quoting the engine overflow marker cannot bypass cooldown', async t => {
  const { session, ranges, compress } = await batchHarness(t, 'batch-marker', [31000, 45000])
  const quoted = { ...ranges[0]!, topic: 'context-overflow recovery', summary: overflowMarkerSummary(1) }
  assert.match(await compress([quoted]), /Compressed 1 block/)
  assert.equal(buildSessionTimeline(session.snapshotEvents()).history[0]?.source, 'acp-tool')
  assert.match(await compress([ranges[1]!]), /deferred.*cooldown/i)
})

test('model batches: five intervening requests, not status calls, turns or summary count', async t => {
  const { session, ranges, compress, request, status } = await batchHarness(t, 'batch-cooldown', [31839, 3166, 10000])
  assert.match(await compress([ranges[0]!]), /Compressed 1 block/)
  request()
  for (let i = 0; i < 6; i++) assert.match(await status(), /cooldown active/i)
  appendTurn(session, 2)
  assert.match(await compress([ranges[1]!]), /deferred.*cooldown/i)
  request()
  request()
  assert.match(await compress([ranges[2]!]), /deferred.*cooldown/i)
  assert.match(await compress([ranges[2]!]), /Compressed 1 block/)
})

test('model batches: 9,999 is below the floor, 10,000 passes; emergency bypasses both gates', async t => {
  const { host, session, ranges, compress } = await batchHarness(t, 'batch-boundary', [9999, 10000], 230_399)
  assert.match(await compress([ranges[0]!]), /deferred.*9999/i)
  assert.match(await compress([ranges[1]!]), /Compressed 1 block/)
  const emergency = await agentWithPressure(host, session, 230_400)
  try {
    assert.match(await compress([ranges[0]!], emergency.agent), /Compressed 1 block/)
  } finally { await emergency.dispose() }
})

test('model batches: emergency cap also ends strong instructions for the turn', async t => {
  const { pre } = await batchHarness(t, 'batch-emergency-cap', [31_000], 230_400)
  for (let i = 0; i < 3; i++) assert.match(JSON.stringify((await pre()).messages), /CRITICAL CONTEXT PRESSURE/)
  for (let i = 0; i < 3; i++) assert.deepEqual((await pre()).messages, [])
})

test('model batches: an already folded span releases force without rearming a normal reminder', async t => {
  const { pre, compress, request, ranges } = await batchHarness(t, 'batch-stale', [31_000, 45_000], 200_000)
  assert.match(await compress([ranges[0]!]), /Compressed 1 block/)
  for (let i = 0; i < 5; i++) request()
  assert.ok((await pre()).messages.length > 0)
  assert.equal(forceInstructions(await pre()).length, 1)
  assert.match(await compress([ranges[0]!]), /already compressed/)
  assert.deepEqual((await pre()).messages, [])
})

test('model batches: a policy deferral releases force without pretending compression succeeded', async t => {
  const { pre, ranges, compress } = await batchHarness(t, 'batch-force', [3166, 45000], 200_000)
  await pre()
  assert.equal(forceInstructions(await pre()).length, 1)
  assert.match(await compress([ranges[0]!]), /deferred.*3166/i)
  assert.deepEqual(forceInstructions(await pre()), [])
})

// ── Config surface ─────────────────────────────────────────────────────────

test('FC-1: forceCompress defaults to off and rejects unknown modes', () => {
  const forcedOff = resolveAcpConfig({})
  assert.equal(forcedOff.forceCompress, 'off')
  assert.equal(resolveAcpConfig({ forceCompress: 'tools-only' }).forceCompress, 'tools-only')
  assert.throws(
    () => resolveAcpConfig({ forceCompress: 'tool-choice' as ForceCompressMode }),
    /forceCompress must be 'off' or 'tools-only'/,
    'the rejected provider-level mode must fail fast, never silently pass',
  )
})

test('FC-2 (0.7.0): NEVER narrows the toolset — even under a sustained nudge', async () => {
  const host = await mountTools()
  const { fiber } = await mountEngine(host.root, { forceCompress: 'tools-only' })
  const scoped = await agentWithPressure(host, sessionFromExcerpt('fc-off'), 900)
  try {
    await preStep(host.root, scoped.agent) // nudge step
    await preStep(host.root, scoped.agent) // pinned step
    await preStep(host.root, scoped.agent) // another pinned step
    assert.deepEqual(
      await resolveToolNames(host, scoped.agent),
      ALL_TOOLS,
      '0.7.0 never hides a tool — the whole point of the fix',
    )
  } finally {
    await scoped.dispose()
    await fiber.dispose()
    await host.dispose()
  }
})

// ── State machine (tools-only → prompt escalation) ─────────────────────────

test('FC-3: a nudge arms the pin; the NEXT step appends one STABLE strong instruction; success clears it', async () => {
  const host = await mountTools()
  const { fiber } = await mountEngine(host.root, { forceCompress: 'tools-only' })
  const scoped = await agentWithPressure(host, sessionFromExcerpt('fc-pin'), 900)
  try {
    // Step 1: nudge fires (sets pin in its after-next phase). The force listener
    // runs inner, before the pin exists → no instruction yet.
    const step1 = await preStep(host.root, scoped.agent)
    assert.deepEqual(forceInstructions(step1), [], 'nudge step itself carries no force instruction')

    // Step 2: the pin from step 1 is now visible → one instruction appended.
    const step2 = await preStep(host.root, scoped.agent)
    const instr2 = forceInstructions(step2)
    assert.equal(instr2.length, 1, 'pinned step appends exactly one force instruction')
    assert.match(instr2[0]!, /COMPRESSION STILL REQUIRED/, 'stable strong instruction text')

    // Step 3: still pinned → same STABLE instruction (cache-friendly constant).
    const step3 = await preStep(host.root, scoped.agent)
    const instr3 = forceInstructions(step3)
    assert.equal(instr3.length, 1)
    assert.equal(instr3[0], instr2[0], 'instruction text is identical across pinned steps')

    // Successful compress clears the pin → no more instructions.
    emitSummary(host.root, scoped.agent.session)
    const step4 = await preStep(host.root, scoped.agent)
    assert.deepEqual(forceInstructions(step4), [], 'successful compress stops the escalation')
    assert.deepEqual(await resolveToolNames(host, scoped.agent), ALL_TOOLS, 'tools never narrowed')
  } finally {
    await scoped.dispose()
    await fiber.dispose()
    await host.dispose()
  }
})

test('FC-4: a failed/partial compress does NOT clear the pin (no compaction/summary)', async () => {
  const host = await mountTools()
  const { fiber } = await mountEngine(host.root, { forceCompress: 'tools-only' })
  const session = sessionFromExcerpt('fc-fail')
  const scoped = await agentWithPressure(host, session, 900)
  try {
    await preStep(host.root, scoped.agent) // nudge → pin
    // Simulate a compress tool-result that returned `compress failed: …` with
    // NO compaction/summary following it.
    appendToolCall(session, 'compress', 'call-fail')
    appendToolResult(session, 'compress failed: Range contains no compressible messages', 'call-fail')
    host.root.emit('session/event' as never, session as never, {
      type: 'tool/result', time: Date.now(), seq: 2, data: { callId: 'call-fail' },
    } as never)

    // Still pinned → the next step keeps appending the stable instruction.
    const step = await preStep(host.root, scoped.agent)
    assert.equal(forceInstructions(step).length, 1, 'failed compress keeps the escalation active')
    // Crucially: no tool was taken away, so no "unknown tool" can occur.
    assert.deepEqual(await resolveToolNames(host, scoped.agent), ALL_TOOLS)
  } finally {
    await scoped.dispose()
    await fiber.dispose()
    await host.dispose()
  }
})

test('FC-5: a new turn clears a leftover pin even with NO idle event (user stop / hard kill)', async () => {
  const host = await mountTools()
  const { fiber } = await mountEngine(host.root, { forceCompress: 'tools-only' })
  const session = sessionFromExcerpt('fc-turn-boundary')
  const pinned = await agentWithPressure(host, session, 900)
  const fresh = await agentWithPressure(host, session, 100)
  try {
    await preStep(host.root, pinned.agent) // nudge → pin
    const step1 = await preStep(host.root, pinned.agent)
    assert.equal(forceInstructions(step1).length, 1, 'pinned before turn change')

    // Turn killed WITHOUT idle; a NEW turn starts with NO nudge (pressure 10%).
    startTurn(session, 2)
    const freshStep = await preStep(host.root, fresh.agent)
    assert.deepEqual(
      forceInstructions(freshStep),
      [],
      'a leftover pin must not leak an instruction into the next turn',
    )
    assert.deepEqual(await resolveToolNames(host, fresh.agent), ALL_TOOLS)
  } finally {
    await pinned.dispose()
    await fresh.dispose()
    await fiber.dispose()
    await host.dispose()
  }
})

test('FC-6: a new turn that DOES nudge re-arms the pin (uniform switching logic)', async () => {
  const host = await mountTools()
  const { fiber } = await mountEngine(host.root, { forceCompress: 'tools-only' })
  const session = sessionFromExcerpt('fc-renudge')
  const scoped = await agentWithPressure(host, session, 900)
  try {
    await preStep(host.root, scoped.agent) // turn 1 nudge → pin
    const t1 = await preStep(host.root, scoped.agent)
    assert.equal(forceInstructions(t1).length, 1)

    // New turn, still high pressure → nudge legitimately re-arms the pin.
    startTurn(session, 2)
    await preStep(host.root, scoped.agent) // turn 2 nudge
    const t2 = await preStep(host.root, scoped.agent)
    assert.equal(forceInstructions(t2).length, 1, 'new-turn nudge re-arms escalation')
    assert.deepEqual(await resolveToolNames(host, scoped.agent), ALL_TOOLS)
  } finally {
    await scoped.dispose()
    await fiber.dispose()
    await host.dispose()
  }
})

// ── Regression: the 0.5.2 crash ────────────────────────────────────────────

test('FC-7: a pinned session never mutates the frozen request envelope', async () => {
  const host = await mountTools()
  const { fiber } = await mountEngine(host.root, { forceCompress: 'tools-only' })
  const scoped = await agentWithPressure(host, sessionFromExcerpt('fc-frozen'), 900)
  try {
    await preStep(host.root, scoped.agent)

    const envelope = Object.freeze({
      provider: 'test-provider',
      model: 'test-model',
      sessionId: scoped.agent.session.id,
      tools: [{ name: 'compress' }, { name: 'bash' }],
      messages: Object.freeze([]),
    })
    let reachedAdapter = false
    await host.root.waterfall(
      'llm/stream' as never,
      envelope as never,
      () => {
        reachedAdapter = true
        return { [Symbol.asyncIterator]: async function* () {} } as never
      },
    )
    assert.equal(reachedAdapter, true, 'the request must reach the adapter untouched')
    assert.deepEqual(
      envelope.tools.map((t) => t.name),
      ['compress', 'bash'],
      'llm/stream must leave the frozen envelope untouched',
    )
    assert.deepEqual(await resolveToolNames(host, scoped.agent), ALL_TOOLS)
  } finally {
    await scoped.dispose()
    await fiber.dispose()
    await host.dispose()
  }
})

test('FC-8: escalation state is per-session — a sibling agent gets no instruction', async () => {
  const host = await mountTools()
  const { fiber } = await mountEngine(host.root, { forceCompress: 'tools-only' })
  const sessionA = sessionFromExcerpt('fc-scope-a')
  const sessionB = sessionFromExcerpt('fc-scope-b')
  const a = await agentWithPressure(host, sessionA, 900)
  const b = await agentWithPressure(host, sessionB, 100)
  try {
    await preStep(host.root, a.agent) // nudges → pin
    await preStep(host.root, b.agent) // quiet, no pin

    const aStep = await preStep(host.root, a.agent)
    const bStep = await preStep(host.root, b.agent)
    assert.equal(forceInstructions(aStep).length, 1, 'pinned agent gets the instruction')
    assert.deepEqual(forceInstructions(bStep), [], 'sibling agent must not inherit the pin')
    // No tools were narrowed on either agent.
    assert.deepEqual(await resolveToolNames(host, a.agent), ALL_TOOLS)
    assert.deepEqual(await resolveToolNames(host, b.agent), ALL_TOOLS)
  } finally {
    await a.dispose()
    await b.dispose()
    await fiber.dispose()
    await host.dispose()
  }
})

test('FC-9: the engine\'s own injected rows declare a legal form tag (docs/form-spec.md)', async () => {
  // Producers owe the contract they ask of everyone else: every user row this
  // plugin injects must carry a `form` in the three-tag vocabulary, or a reader
  // that only understands the contract has to treat our channels as permanent
  // barriers. The nudge is `all` (recomputed every time it fires), the
  // force-compress instruction is `all` (re-appended on each enforced step).
  const host = await mountTools()
  const { fiber } = await mountEngine(host.root, { forceCompress: 'tools-only' })
  const scoped = await agentWithPressure(host, sessionFromExcerpt('fc-form-tags'), 900)
  try {
    const nudgeStep = await preStep(host.root, scoped.agent)
    // The force instruction only appears on the STEP AFTER the nudge (the
    // listener order is load-bearing), so both rows are checked at their source.
    const forcedStep = await preStep(host.root, scoped.agent)
    const ours = [...(nudgeStep.messages ?? []), ...(forcedStep.messages ?? [])].filter(
      (m) => String(m.source?.kind ?? '').startsWith('plugin:dsh-proactive-compaction')
        || String(m.source?.kind ?? '') === 'plugin:acp-nudge',
    )
    assert.ok(ours.length >= 2, 'the nudge and the force instruction must both be injected')
    for (const row of ours) {
      assert.ok(
        row.source?.form === 'all' || row.source?.form === 'latest' || row.source?.form === 'protected',
        `injected row ${String(row.source?.kind)} declares form "${String(row.source?.form)}", which is outside the contract`,
      )
    }
    const nudgeRow = ours.find((m) => m.source?.kind === 'plugin:acp-nudge')
    assert.equal(nudgeRow?.source?.form, 'all', 'acp-nudge frames are one-shot: every copy is disposable')
    const forceRow = ours.find((m) => m.source?.kind === 'plugin:dsh-proactive-compaction')
    assert.equal(forceRow?.source?.form, 'all', 'the force instruction is re-appended each step: every copy is disposable')
    const forceText = (forceRow?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
    assert.match(forceText, /COMPRESSION STILL REQUIRED/u, 'the force row must be the stable strong instruction')
  } finally {
    await scoped.dispose()
    await fiber.dispose()
    await host.dispose()
  }
})
