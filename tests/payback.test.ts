import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { createCore, defaultConfig } from 'acp-kernel'
import { Session } from './session.ts'
import { appendTurn } from './helpers.ts'
import { makeTools } from '../src/tools.ts'
import { buildNudge } from '../src/nudge.ts'
import { AcpStateStore } from '../src/state.ts'
import { decodeAcpBlockLedger, encodeAcpBlockLedger } from '../src/block-ledger.ts'
import { sessionEventsOf } from '../src/session-events.ts'
import { forecast, marketFor, paybackBatch, rates, requestUsd, sampleOf, stampFor, type Market } from '../src/payback.ts'
import { paybackLedger, paybackStats } from '../src/payback-ledger.ts'

const route = { provider: 'openai-codex', model: 'gpt-6.3-astra' }
const market: Market = { route, tokens: 180_000, native: 225_000, limit: 256_000,
  horizon: 24, growth: 1500, hit: 0.96, nativeUsd: null }
const late = { from: 6, to: 8, summary: 800, suffix: 35_000, net: 30_000, reminder: 300 }
const early = { ...late, from: 0, to: 3, suffix: 167_000, net: 36_000 }

test('replay: preserve a warm prefix, but choose the larger batch with a cold cache', () => {
  const hot = forecast(market, late)
  assert.ok(hot.accept)
  assert.equal(hot.estimate!.rebuildTokens, 4800)
  assert.equal(hot.estimate!.generation, 0.032)
  assert.equal(hot.estimate!.breakEven, 13)
  assert.equal(forecast(market, early).accept, false)
  assert.deepEqual(paybackBatch([early, late], market, 10_000, 300), [late])
  assert.deepEqual(paybackBatch([early, late], { ...market, hit: 0 }, 10_000, 300), [early, late])
  assert.equal(forecast({ ...market, horizon: 2 }, late).accept, false)
  assert.equal(paybackBatch([late, late], market, 40_000, 300).length, 0)
})

test('do not invent prices, cache data, future native fees or long-context benefits', () => {
  assert.equal(forecast({ ...market, hit: null }, late).estimate, null)
  assert.equal(rates({ ...route, provider: 'custom' }, 100), null)
  assert.equal(rates({ ...route, model: 'other' }, 100), null)
  assert.equal(rates(route, 272_000)?.output, 40)
  assert.equal(rates(route, 272_001)?.output, 60)
  assert.equal(rates({ ...route, model: 'gpt-6.1-terra' }, 272_001)?.read, 0.1)
  assert.equal(forecast({ ...market, tokens: 271_000, native: null, limit: 400_000 }, late).estimate!.premium > 0, true)
  assert.equal(forecast(market, late).estimate!.nativeCredit, 0)
  assert.ok(forecast({ ...market, growth: 1900, nativeUsd: 1 }, late).estimate!.nativeCredit > 0)
  assert.ok(forecast({ ...market, tokens: 224_000, hit: null }, early).accept)
  const usage = sampleOf({ inputTokens: 100, cacheWriteTokens: 20, cacheReadTokens: 300, outputTokens: 50 })!
  assert.equal(requestUsd(route, usage), 0.00312)
  assert.equal(sampleOf({ inputTokens: 300, outputTokens: 5, totalTokens: 22 }), null)
})

test('rawOutput survives JSON and ignores a malformed extension without losing old metadata', () => {
  const payback = stampFor(market, late, defaultConfig(256_000), false)
  const raw = encodeAcpBlockLedger({ kernelBlockId: 'b1', payback })
  assert.deepEqual(decodeAcpBlockLedger(JSON.parse(JSON.stringify(raw))).payback, payback)
  const damaged = [{ type: 'text', text: JSON.stringify({ $dshAcpBlockLedger: 1, kernelBlockId: 'b1', payback: {} }) }]
  assert.deepEqual(decodeAcpBlockLedger(damaged), { kernelBlockId: 'b1' })
  assert.equal(paybackStats([]).localUsd, null)
})

function setup() {
  const session = Session.create('payback')
  appendTurn(session, 1)
  let step = 0
  const pressure = { projectedTokens: market.tokens }
  const projections = { snapshot: () => ({ values: { contextPressure: pressure } }) }
  const agent = { session, options: route, ctx: { get: (name: string) => name === 'sessionProjections' ? projections : undefined } } as unknown as Agent
  const env = { kernel: createCore({}), store: new AcpStateStore(), modelContextLimit: market.limit,
    nudgeMinContextLimitPct: 0.45, nudgeMaxContextLimitPct: 0.65, nudgeEmergencyThresholdPct: 0.9,
    modelBatch: { minNetTokens: 10_000, cooldownRequests: 5, onDeferred() {} } }
  function request(input: number, read: number | null, text = 'ok', model = route.model) {
    return session.append('assistant/message', { turn: 1, step: ++step, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text }], source: { kind: 'model', ...route, model } }),
      usage: { inputTokens: input, outputTokens: 500, ...(read === null ? {} : { cacheReadTokens: read }),
        totalTokens: input + (read ?? 0) + 500 },
    }, { surfaceOp: 'append' }).seq
  }
  const ranges = [0, 1].map(() => {
    const seq = request(1000, 179_000, 'x'.repeat(120_000))
    return { startSeq: seq, endSeq: seq, summary: 'Completed inspection and recorded the verified results in the test report.' }
  })
  for (let i = 0; i < 6; i++) request(1000, 179_000, 'recent'.repeat(900))
  const last = new Map(), emergency = new Map()
  const pre = () => buildNudge(agent, env, last, emergency)
  const events = () => sessionEventsOf(session)
  async function compress() {
    request(1000, 179_000)
    const exec = { agent, name: 'compress', callId: 'batch', signal: new AbortController().signal } as unknown as ToolRunContext
    const result = await makeTools(env).find(t => t.name === 'compress')!.execute({ content: ranges }, exec)
    assert.match((result as { text: string }).text, /Compressed 2 block/)
  }
  return { request, events, compress, pre, pressure, env }
}

function dispatched(events: ReturnType<typeof sessionEventsOf>, mixed = false) {
  const index = events.findIndex(e => e.type === 'compaction/start')
  const ops = (mixed ? ['compress', 'read'] : ['compress']).map((name, i) => ({
    type: 'tool/ptc-dispatch-start', data: { name, rootCallId: 'root', parentCallId: 'parent', subCallId: String(i) },
  }))
  return [...events.slice(0, index), ...ops, ...events.slice(index)] as typeof events
}

test('real tool: one allocation across two blocks; recover the ledger after reload and stop at switch', async () => {
  const { compress, request, events } = setup()
  await compress()
  assert.equal(paybackStats(paybackLedger(events())).localUsd, null)
  request(7000, 114_000)
  for (let i = 0; i < 12; i++) request(1000, 122_000)
  request(1000, 122_000, 'ok', 'another')
  const rows = paybackLedger(JSON.parse(JSON.stringify(dispatched(events()))))
  assert.equal(rows.length, 1)
  const row = rows[0]!
  assert.equal(row.blocks, 2)
  assert.equal(row.reclaimed, row.plan!.net)
  assert.equal(row.before?.tokens, 180_000)
  assert.equal(row.after?.tokens, 121_000)
  assert.equal(row.dedicated, true)
  assert.equal(row.observed, 13)
  assert.equal(row.end, 'route')
  assert.ok(row.netUsd! > 0)
  assert.equal(paybackStats(rows).recovered, 1)
  const mixed = paybackLedger(dispatched(events(), true))[0]!
  assert.equal(mixed.dedicated, false)
  assert.ok(mixed.directUsd! < row.directUsd!)
})

test('missing usage and failed transactions never claim payback', async () => {
  const { compress, request, events } = setup()
  await compress()
  const orphan = events().slice(0, events().findIndex(e => e.type === 'compaction/summary') + 1)
  assert.equal(paybackLedger(orphan).length, 0)
  request(123_000, null)
  assert.equal(paybackStats(paybackLedger(dispatched(events()))).measured, 0)
})

test('normal veto does not consume reminder; fresh history and emergency independently enable it', () => {
  const { request, events, pre, pressure } = setup()
  assert.equal(marketFor(events(), route, 180_000, 256_000).horizon, 8)
  pressure.projectedTokens = 221_000
  assert.equal(pre(), null)
  for (let i = 0; i < 24; i++) request(1000, 179_000)
  pressure.projectedTokens = 180_000
  const offered = pre()
  assert.equal(offered?.emergency, false)
  assert.match(JSON.stringify(offered.message.content), /m0[0-9]+/)
  assert.equal(pre(), null)
})

test('emergency and explicit forced mode do not depend on payback history', () => {
  const urgent = setup()
  urgent.pressure.projectedTokens = 232_000
  assert.ok(urgent.pre()?.emergency)
  const forced = setup()
  forced.pressure.projectedTokens = 221_000
  Object.assign(forced.env, { forceNormal: true })
  assert.equal(forced.pre()?.emergency, false)
})

test('only contiguous same-route reports inform forecasts, and native usage cuts the horizon', () => {
  const { request, events } = setup()
  request(180_000, null)
  assert.equal(marketFor(events(), route, 180_000, 256_000).hit, null)
  request(1000, 179_000)
  const cut = { type: 'compaction/summary', data: { ...route, usage: {
    inputTokens: 1000, cacheReadTokens: 199_000, outputTokens: 500, totalTokens: 200_500,
  } } }
  const past = [...events(), cut, events().at(-1)] as ReturnType<typeof events>
  const m = marketFor(past, route, 180_000, 256_000)
  assert.equal(m.horizon, 1)
  assert.ok(m.nativeUsd! > 0)
  cut.data.model = 'other'
  assert.equal(marketFor(past, route, 180_000, 256_000).nativeUsd, null)
  assert.equal(marketFor(past, route, 180_000, 256_000).horizon, 1)
  assert.equal(sampleOf({ inputTokens: 100, cacheReadTokens: 80, outputTokens: 5, totalTokens: 20 }), null)
  assert.equal(sampleOf({ inputTokens: 100, outputTokens: 1, cacheReadTokens: -1 }), null)
})

test('recovery and cut points do not turn incomplete data into savings', async () => {
  const { request, compress, events } = setup()
  await compress()
  request(7000, 114_000)
  const observed = dispatched(events())
  const recover = { type: 'tool/call', data: { name: 'decompress' } }
  const native = { type: 'compaction/summary', data: { ...route, rawOutput: [] } }
  const row = paybackLedger([...observed, recover, native, observed.at(-1)] as typeof observed)[0]!
  assert.equal(row.recoveryCalls, 1)
  assert.equal(row.observed, 1)
  assert.equal(row.end, 'cut')
  const old = JSON.parse(JSON.stringify(observed))
  for (const e of old) if (e.type === 'compaction/summary') {
    const block = decodeAcpBlockLedger(e.data.rawOutput)
    e.data.rawOutput = encodeAcpBlockLedger({ ...block, payback: undefined })
  }
  assert.equal(paybackLedger(old).length, 1)
  assert.equal(paybackStats(paybackLedger(old)).measured, 0)
  for (const e of old) if (e.type === 'assistant/message') delete e.data.message.source
  assert.equal(paybackStats(paybackLedger(old)).measured, 0)
  request(90_000, 130_000)
  const limited = paybackLedger(dispatched(events()))[0]!
  assert.equal(limited.end, 'limit')
  assert.equal(limited.observed, 1)
})
