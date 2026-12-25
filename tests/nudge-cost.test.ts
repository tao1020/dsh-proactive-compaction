import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createCore, createInitialState, defaultConfig, defaultCountTokens } from 'acp-kernel'
import { runCompactionTransaction } from '../src/region.ts'
import { DEFAULT_RESOLVED, resolvePrompts } from '../src/prompts.ts'
import { buildNudge, cacheFriendlyBatch, resolveTokenCount } from '../src/nudge.ts'
import { AcpStateStore } from '../src/state.ts'
import { appendAssistant, appendTurn } from './helpers.ts'
import { Session } from './session.ts'

// Replay identical meter samples without acting on the reminders. This measures
// injected text only, not provider billing or the effect of a model's summaries.
function replay(samples: number[], legacy = false, size = 4500, limit = 256000) {
  const session = Session.create('cost')
  const env = {
    kernel: createCore({}), store: new AcpStateStore(), modelContextLimit: limit,
    nudgeMinContextLimitPct: 0.5, nudgeMaxContextLimitPct: 0.75, nudgeEmergencyThresholdPct: 0.88,
    coreOverrides: legacy ? { nudge: { ...defaultConfig(limit).nudge,
      minContextLimitPct: 0.5, maxContextLimitPct: 0.75, emergencyThresholdPct: 0.88 } } : {},
  }
  const last = new Map(), emergency = new Map()
  return samples.map((projectedTokens, index) => {
    appendTurn(session, index + 1)
    if (!index) for (let i = 1; i <= 15; i++) appendAssistant(session, '文'.repeat(size), 1, i)
    const meter = { snapshot: () => ({ values: { contextPressure: { projectedTokens } } }) }
    const agent = { session, ctx: { get: (key: string) => key === 'sessionProjections' ? meter : undefined } } as unknown as Agent
    assert.equal(resolveTokenCount(agent, []), projectedTokens)
    const n = buildNudge(agent, env, last, emergency)
    return { emergency: n?.emergency, tokens: n ? defaultCountTokens(JSON.stringify(n.message.content)) : 0 }
  })
}

test('small changes above 100K do not keep injecting guidance; pressure still fires', t => {
  const samples = [103005, 104000, 105000, 192000, 225280]
  const old = replay(samples, true), current = replay(samples)
  t.diagnostic(JSON.stringify({ old, current }))
  assert.ok(old.slice(0, 3).every(n => n.tokens > 0))
  assert.deepEqual(current.map(n => n.emergency), [undefined, undefined, undefined, false, true])
})

test('large backlog remains actionable, then waits for growth below pressure', () => {
  assert.deepEqual(replay([145000, 146000], false, 7000).map(n => n.emergency), [false, undefined])
})

test('large windows scale the backlog threshold but cap it at 100K', () => {
  assert.equal(replay([550000], false, 7000, 1000000)[0].tokens, 0)
  assert.ok(replay([550000], false, 11000, 1000000)[0].tokens > 0)
})

test('keep a small prefix, but not at the expense of a large offer', () => {
  const rows = [100, 900, 9000].map(tokens => ({ tokens }))
  assert.deepEqual(cacheFriendlyBatch(rows, 5000), rows.slice(2))
  assert.deepEqual(cacheFriendlyBatch(rows, 9800), rows.slice(1))
  assert.deepEqual(cacheFriendlyBatch(rows, 10001), [])
  assert.deepEqual(cacheFriendlyBatch([...Array(7).fill(rows[0]), ...rows], 5000), rows.slice(1))
})

// Force the same reminders in both arms to isolate prompt size. A custom
// template with the original text must retain full guidance on every repeat.
function repeatReplay(custom: boolean) {
  const session = Session.create('brief')
  let outbound = 0
  const env = { kernel: createCore({}), store: new AcpStateStore(), modelContextLimit: 256000,
    prompts: custom ? resolvePrompts({ nudge: { normal: DEFAULT_RESOLVED.nudge.normal } }) : DEFAULT_RESOLVED,
    coreOverrides: { nudge: defaultConfig(256000).nudge } }
  const last = new Map(), emergency = new Map()
  const costs = [110000, 111000, 112000, 250000].map((projectedTokens, index) => {
    appendTurn(session, index + 1)
    if (!index) for (let i = 1; i <= 15; i++) appendAssistant(session, '文'.repeat(4500), 1, i)
    const meter = { snapshot: () => ({ values: { contextPressure: { projectedTokens } } }) }
    const agent = { session, ctx: { get: (key: string) => key === 'sessionProjections' ? meter : undefined } } as unknown as Agent
    const n = buildNudge(agent, env, last, emergency)
    assert.ok(n)
    session.append('user/message', n.message, { surfaceOp: 'append' })
    outbound += defaultCountTokens(JSON.stringify(session.deriveMessages().map(message => message.content)))
    const text = JSON.stringify(n.message.content)
    assert.match(text, /KEEP VERBATIM/)
    assert.match(text, /m\d+\.\.m\d+/)
    assert.match(text, /startSeq/)
    assert.equal(text.includes('Soft targets only'), !custom && !n.emergency)
    return defaultCountTokens(text)
  })
  return { costs, outbound }
}

test('visible full reminder enables one brief repeat; emergency and custom retain full instructions', t => {
  const full = repeatReplay(true), adaptive = repeatReplay(false)
  t.diagnostic(JSON.stringify({ full, adaptive }))
  assert.ok(full.costs.every(c => c > 2000))
  assert.deepEqual(adaptive.costs.map(c => c < 500), [false, true, false, false])
  assert.ok(full.outbound - adaptive.outbound > 6000)
})

test('host veto preserves refs and does not consume the next reminder', () => {
  const kernel = createCore({})
  const state = createInitialState()
  const messages = Array.from({ length: 15 }, (_, i) => ({ id: String(i), role: 'assistant' as const,
    contentType: 'text' as const, text: '文'.repeat(7000) }))
  const input = { messages, state, config: defaultConfig(256000), tokenCount: 145000 }
  const held = kernel.processTurn({ ...input, acceptNudge: () => false })
  assert.equal(held.nudge?.shouldInject, false)
  assert.equal(held.state.nudge.lastNudgeShownTokens, 0)
  assert.ok(Object.keys(held.state.messageRefs.byRef).length)
  assert.ok(kernel.processTurn({ ...input, state: held.state }).nudge?.shouldInject)
})

test('a small eligible offer does not pay for full guidance, except under pressure', () => {
  assert.deepEqual(replay([110000, 200000], true, 800).map(n => n.emergency), [undefined, false])
})

test('rewriting the later batch retains the outbound prefix byte for byte', () => {
  const session = Session.create('prefix')
  appendTurn(session, 1)
  const rows = [200, 12000, 13000].map((tokens, i) => {
    appendAssistant(session, '文'.repeat(tokens), 1, i + 1)
    return { tokens, seq: session.surface.nodes.at(-1)! }
  })
  const before = session.deriveMessages()
  const selected = cacheFriendlyBatch(rows, 5000)
  assert.equal(selected.length, 2)
  for (const { seq } of selected) {
    runCompactionTransaction(session, { start: seq, end: seq, shadowedSeqs: [seq],
      summary: [{ type: 'text', text: 'Consumed fixture' }], shadowedTokenCount: 0,
      provider: 'test-provider', model: 'test-model' })
  }
  const after = session.deriveMessages()
  assert.equal(JSON.stringify(after[0]), JSON.stringify(before[0]))
  assert.notEqual(JSON.stringify(after[1]), JSON.stringify(before[1]))
})
