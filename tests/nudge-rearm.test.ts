import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { createCore } from 'acp-kernel'
import { buildNudge } from '../src/nudge.ts'
import { AcpStateStore } from '../src/state.ts'
import { makeTools, type ToolEnvironment } from '../src/tools.ts'
import { appendAssistant, appendTurn } from './helpers.ts'
import { Session } from './session.ts'

function fixture(id: string) {
  const session = Session.create(id)
  appendTurn(session, 1)
  let step = 0
  function request(text = 'next request') {
    appendAssistant(session, text, 1, ++step)
    return session.surface.nodes.at(-1)!
  }
  const ranges = [32_000, 32_000, 32_000, 1000, 2000].map(tokens => {
    const seq = request('x'.repeat(4 * tokens))
    return { startSeq: seq, endSeq: seq, summary: 'Completed inspection and recorded the verified results in the test report.' }
  })
  for (let i = 0; i < 5; i++) request('recent'.repeat(900))
  const pressure = { projectedTokens: 200_000 }
  const projections = { snapshot: () => ({ values: { contextPressure: pressure } }) }
  const agent = { session, options: {}, ctx: { get: (name: string) => name === 'sessionProjections' ? projections : undefined } } as unknown as Agent
  const env: ToolEnvironment = {
    kernel: createCore({}), store: new AcpStateStore(), modelContextLimit: 256_000,
    nudgeMaxContextLimitPct: 0.75, nudgeEmergencyThresholdPct: 0.9,
    modelBatch: { minNetTokens: 10_000, cooldownRequests: 5, onDeferred() {} },
  }
  const normal = new Map<string, number>()
  const emergencies = new Map<string, { turn: number; count: number }>()
  function pre(tokens: number) {
    pressure.projectedTokens = tokens
    return buildNudge(agent, env, normal, emergencies)
  }
  const tool = makeTools(env).find(t => t.name === 'compress')!
  async function compress(index: number) {
    request()
    const exec = { agent, name: 'compress', callId: `compress-${step}`, signal: new AbortController().signal } as unknown as ToolRunContext
    return (await tool.execute({ content: [ranges[index]!] }, exec) as { text: string }).text
  }
  return { pre, request, compress }
}

test('each landed model batch permits one more normal reminder only after cooldown and fresh growth', async () => {
  const { pre, request, compress } = fixture('rearm')
  assert.equal(pre(200_000)?.emergency, false)
  for (const index of [0, 1]) {
    assert.match(await compress(index), /Compressed 1 block/)
    assert.equal(pre(195_000), null)
    for (let i = 1; i <= 5; i++) {
      request()
      if (i < 5) assert.equal(pre(index === 0 ? 225_000 : 195_000), null)
    }
    if (index === 1) assert.equal(pre(195_100), null, 'standing pressure alone is not growth')
    assert.equal(pre(225_000)?.emergency, false)
    assert.equal(pre(229_000), null)
  }
})

test('a landed batch cannot fund two reminders even with another large growth', async () => {
  const { pre, request, compress } = fixture('one-shot')
  assert.equal(pre(195_000)?.emergency, false)
  assert.match(await compress(0), /Compressed 1 block/)
  assert.equal(pre(165_000), null)
  for (let i = 0; i < 5; i++) request()
  assert.equal(pre(195_000)?.emergency, false)
  for (let i = 0; i < 5; i++) request()
  assert.equal(pre(225_000), null)
})

test('failed and deferred batches cannot rearm a normal reminder; emergency stays independent', async () => {
  const { pre, request, compress } = fixture('deferred')
  assert.equal(pre(195_000)?.emergency, false)
  assert.match(await compress(3), /compress failed/i)
  assert.match(await compress(4), /deferred/i)
  for (let i = 0; i < 6; i++) request()
  assert.equal(pre(225_000), null)
  assert.equal(pre(231_000)?.emergency, true)
})
