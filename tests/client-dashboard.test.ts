import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function loadTab() {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let definition: { id: string; factory: (require: (name: string) => unknown) => any } | undefined
  const sandbox = {
    window: { __ModuleLoader__: { load(input: typeof definition) { definition = input } } },
    document: { hidden: false },
    AbortSignal: { timeout: () => new AbortController().signal },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    console,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(definition, 'client bundle registered its module factory')
  assert.equal(definition!.id, 'dsh-proactive-compaction')

  const state: unknown[] = []
  let cursor = 0
  let boot = false
  let dispose: (() => void) | undefined
  let id = 0
  let toggleCost: (() => void) | undefined
  const ReactStub = {
    createElement(type: unknown, props: unknown, ...children: unknown[]) {
      const attrs = props as { className?: string; onClick?: () => void } | null
      if (attrs?.className === 'acp-cost-btn') toggleCost = attrs.onClick
      return { type, props, children }
    },
    useEffect: (effect: () => () => void) => { if (boot) dispose = effect() },
    useId: () => 'id-' + id++,
    useState(initial: unknown) {
      const slot = cursor++
      if (!(slot in state)) state[slot] = initial
      return [state[slot], (next: unknown) => { state[slot] = next }]
    },
    useRef: (initial: unknown) => ({ current: initial }),
    Fragment: 'Fragment',
  }
  const mod = definition!.factory((name: string) => {
    if (name === 'react') return ReactStub
    throw new Error(`unexpected client require: ${name}`)
  })
  assert.ok(mod.inject.includes('connection'), 'dashboard RPC needs the connection service')

  const registrations: Array<{ options: { name: string; id?: string; key?: string; label?: () => string }; component: unknown }> = []
  const locales: Array<Record<string, Record<string, string>>> = []
  const ctx = {
    locale: {
      bind: () => (key: string) => key,
      register: (_ns: string, tables: Record<string, Record<string, string>>) => {
        locales.push(tables)
        return () => {}
      },
    },
    effect: (fn: () => unknown) => fn(),
    slots: {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (options: { name: string; id?: string; key?: string; label?: () => string }, component: unknown) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
    inject: () => () => {},
    configForms: { whileServed: () => () => {} },
    connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
  }
  mod.apply(ctx)

  const byName = new Map(registrations.map((entry) => [entry.options.name, entry]))
  const view = byName.get('conversation.view')
  assert.ok(view, 'conversation.view tab registered')
  assert.equal(byName.has('sidebar.panellist'), false, 'left sidebar entry removed')
  assert.equal(byName.has('main'), false, 'standalone main page removed')
  assert.equal(view!.options.id, 'acp-context-insights')
  assert.equal(view!.options.label!(), 'dashNav')

  // The tab receives the sessionId slot prop and can render its initial loading view without a DOM.
  const element = (view!.component as (props: unknown) => any)({ sessionId: 'session-test' })
  assert.equal(typeof element.type, 'function')
  assert.equal(element.props.sessionId, 'session-test')
  const locale = locales[0]!
  async function snapshot(session: unknown) {
    const props = {
      ...element.props,
      request: async () => ({ session }),
      t: (key: string) => locale.zh![key] ?? key,
    }
    boot = true
    element.type(props)
    boot = false
    await new Promise(resolve => setImmediate(resolve))
    dispose?.()
    cursor = 0
    return element.type(props)
  }
  function expandCost(tree: unknown) {
    const start = cursor
    renderTree(tree, [])
    assert.ok(toggleCost, 'cost details are available')
    toggleCost()
    cursor = start
    return renderTree(tree, [])
  }
  return { element, locale, snapshot, expandCost }
}

test('client bundle registers the Context insights conversation tab only', () => {
  const { element, locale } = loadTab()
  const rendered = (element.type as (props: unknown) => any)(element.props)
  assert.equal(rendered.type, 'div')
  assert.equal(rendered.props.className, 'acp-dash')

  assert.ok(locale?.zh && locale?.en, 'zh and en locale tables registered')
  const dashboardKeys = (table: Record<string, string>) => Object.keys(table).filter(k => k.startsWith('dash')).sort()
  assert.deepEqual(dashboardKeys(locale.zh), dashboardKeys(locale.en))
  for (const key of dashboardKeys(locale.zh)) {
    assert.deepEqual(locale.zh[key]!.match(/\{\w+\}/g)?.sort(), locale.en[key]!.match(/\{\w+\}/g)?.sort(), key)
  }
  for (const table of [locale.zh, locale.en]) {
    for (const key of ['dashModelWindow', 'dashNativeLine', 'dashCardWindow', 'dashAcpTool', 'dashAcpCommand',
      'dashAcpOverflow', 'dashDsh', 'dashDshCommand', 'dashEstimated', 'dashUnknown', 'dashHistoryLegacy']) assert.ok(table[key], key)
    assert.notEqual(table.dashModelWindow, table.dashCardWindow)
    assert.match(table.dashHistoryCount!, /\{n\}/)
  }
  assert.match(locale!.zh.paramModelLimitHint, /正整数/)
  assert.match(locale!.zh.paramModelLimitHint, /256000/)
  assert.match(locale!.zh.paramModelLimitHint, /较小值/)
  assert.match(locale!.zh.paramModelLimitHint, /自行预留输出/)
  assert.match(locale!.zh.paramIntError, /正整数/)
  assert.match(locale!.en.paramModelLimitHint, /positive integer/i)
  assert.match(locale!.en.paramModelLimitHint, /256000/)
  assert.match(locale!.en.paramModelLimitHint, /smaller of/i)
  assert.match(locale!.en.paramModelLimitHint, /reserve output tokens yourself/i)
  assert.match(locale!.en.paramIntError, /positive integer/i)
})

// Walk the registered React tree including its function components. The host
// supplies React at runtime, so the plugin has no DOM or React test dependency.
function renderTree(tree: unknown, buttons: string[], lines?: string[]): string {
  if (tree == null || typeof tree === 'boolean') return ''
  if (Array.isArray(tree)) return tree.map(child => renderTree(child, buttons, lines)).join(' ')
  if (typeof tree !== 'object') return String(tree)
  const { type, props, children } = tree as {
    type: string | ((props: unknown) => unknown)
    props?: Record<string, string>
    children: unknown[]
  }
  if (typeof type === 'function') return renderTree(type(props), buttons, lines)
  if (type === 'style') return ''
  if (props?.className === 'acp-mark') buttons.push(props['aria-label']!)
  if (props?.className === 'acp-event-line') lines?.push(props.d!)
  return renderTree(children, buttons, lines)
}

test('manual ACP budget does not set the model percentage or hide a native event after the chart was sliced', async () => {
  const limits = { model: 'test-model', modelWindow: 258400, nativeThreshold: 225632, nativeStatus: 'current' }
  const history = ['acp-tool', 'acp-tool', 'dsh'].map((source, i) => ({
    seq: 20 + i, source, afterRequest: 513, beforeTokens: 226224, afterTokens: 111165,
  }))
  const buttons: string[] = []
  const html = renderTree(await loadTab().snapshot({
    id: 'session-test', available: true, limits, totalPoints: 514, history,
    timeline: [{ seq: 19, tokens: 226224, ...limits }, { seq: 23, tokens: 111165, ...limits }],
    pressure: {
      tokens: 127627, usagePct: 12.4636, window: { limit: 1024000, source: 'explicit' },
      thresholds: { minPct: 0.45, maxPct: 0.7, emergencyPct: 0.85 },
    },
  }), buttons)
  assert.match(html, /49\.4%.*258,400.*225,632.*1,024,000.*12\.5%/)
  assert.match(html, /460,800/)
  assert.match(html, /暂时无法确认压缩次数/)
  assert.match(html, /3 条摘要缺少调用记录/)
  assert.match(html, /226,224 → 111,165/)
  assert.equal(buttons.length, 1)
  assert.match(buttons[0]!, /#514.*ACP.*× 2.*DSH.*× 1/)
})

test('a live ceiling shows the effective budget, configured value and earlier native-aware reminder', async () => {
  const limits = { modelWindow: 258400, nativeThreshold: 225632, nativeStatus: 'current' }
  const html = renderTree(await loadTab().snapshot({
    id: 'session-test', available: true, limits, totalPoints: 1, history: [],
    timeline: [{ seq: 1, tokens: 209834, ...limits }],
    pressure: { tokens: 209834, usagePct: 83.864,
      window: { limit: 250208, configuredLimit: 272000, rawLimit: 258400, outputReserved: 8192, source: 'projection' },
      thresholds: { minPct: 0.55, maxPct: 0.73, emergencyPct: 203068 / 250208 },
    },
  }), [])
  assert.match(html, /225,632.*250,208.*手动上限 272,000/)
  assert.match(html, /203,068/)
  assert.doesNotMatch(html, /预算比模型窗口高/)
})

test('vertical markers, right-axis reminders and operation counts stay distinct for a sliced, archived session', async () => {
  const limits = { modelWindow: 258400, nativeThreshold: 225632, nativeStatus: 'estimated' }
  const buttons: string[] = []
  const lines: string[] = []
  const html = renderTree(await loadTab().snapshot({
    id: 'session-test', available: false, limits, totalPoints: 123, pressure: null,
    manualGuides: {
      window: { limit: 272000, source: 'explicit' },
      thresholds: { minPct: 0.45, maxPct: 0.75, emergencyPct: 0.85 },
    },
    timeline: [210000, 160000, 111165].map((tokens, i) => ({ ...limits, seq: 300 + i, tokens })),
    history: [
      { seq: 4, operationSeq: 0, source: 'acp-tool', afterRequest: 1, afterTokens: 40500 },
      { seq: 240, operationSeq: 239, source: 'acp-tool', afterRequest: 121, afterTokens: 160000 },
      { seq: 242, operationSeq: 239, source: 'acp-tool', afterRequest: 121, afterTokens: 160000 },
      { seq: 280, operationSeq: 280, source: 'dsh', afterRequest: 122, afterTokens: 111165 },
      { seq: 320, operationSeq: 320, source: 'dsh', afterRequest: 123, afterTokens: null },
    ],
  }), buttons, lines)
  assert.match(html, /本会话共压缩 4 次.*ACP\s+2 次.*DSH 原生\s+2 次.*生成 5 条摘要/)
  assert.match(html, /图中压缩 2 次.*ACP 1 次.*DSH 原生 1 次/)
  assert.match(html, /起步 45%\s+122,400/)
  assert.match(html, /强提醒 75%\s+204,000/)
  assert.match(html, /紧急 85%\s+231,200/)
  assert.match(html, /最近一次压缩 #4.*等待下一次请求/)
  assert.deepEqual(lines, ['M500 0V100', 'M1000 0V100'])
  assert.equal(buttons.length, 2)
  assert.match(buttons[0]!, /#122.*#2 .*ACP.*× 2/)
  assert.match(buttons[1]!, /#123.*#3 .*DSH.*× 1/)
})

test('a stale backend is identified instead of reporting the ACP limit as a model window', async () => {
  const html = renderTree(await loadTab().snapshot({
    id: 'session-test', available: true, timeline: [{ seq: 1, tokens: 12000 }],
    pressure: { tokens: 12000, usagePct: 1.2, window: { limit: 1024000, source: 'explicit' } },
  }), [])
  assert.match(html, /重新加载新版插件/)
  assert.match(html, /模型实际窗口\s+—/)
  assert.match(html, /DSH 原生压缩线\s+—/)
})

test('the headline compares net context savings with the uncompressed estimate, independent of the budget', async () => {
  const html = renderTree(await loadTab().snapshot({
    id: 'session-test', available: true, limits: { modelWindow: 258400 },
    pressure: { tokens: 150265, window: { limit: 272000 }, usagePct: 55.2 },
    stats: { foldCount: 20, savedTokens: 121000, contextSavings: { netTokens: 350188, missing: 0, estimated: 0 } },
    history: [{ seq: 12, source: 'dsh', afterRequest: 1, operationSeq: 12, afterTokens: 149376 }],
    timeline: [{ seq: 11, tokens: 199004 }, { seq: 14, tokens: 149376 }],
  }), [])
  assert.match(html, /相比未压缩，预计节省\s+70\.0%\s+350,188 Token.*未压缩约 500,453.*当前 150,265.*费用参考/)
  assert.doesNotMatch(html, /本会话已上报用量/)
})

test('the dashboard distinguishes growth, missing data and a session with no compaction', async () => {
  const view = async (netTokens: number, missing: number, foldCount: number) => renderTree(await loadTab().snapshot({
    id: 'session-test', available: true, history: [], limits: {}, pressure: { tokens: 120 },
    stats: { foldCount, totalSavedTokens: 0, contextSavings: { netTokens, missing, estimated: 0 } },
  }), [])
  assert.match(await view(-20, 0, 1), /预计增加\s+20\.0%\s+20 Token.*未压缩约 100.*当前 120/)
  assert.match(await view(0, 0, 0), /未压缩过\s+0\.0%\s+0 Token/)
  assert.match(await view(0, 0, 2), /上下文暂无净节省\s+0\.0%/)
  const partial = await view(180, 1, 2)
  assert.match(partial, /节省比例暂无数据.*1 条摘要缺少大小记录/)
  assert.doesNotMatch(partial, /60\.0%|未压缩约 300/)
})

test('archived savings use a metered post-compaction input and never the input before a pending fold', async () => {
  const view = async (pending: boolean) => renderTree(await loadTab().snapshot({
    id: 'session-test', available: false, pressure: null, limits: {},
    stats: { foldCount: 1, totalSavedTokens: 200 },
    history: [{ seq: 2, operationSeq: 2, source: 'dsh', afterRequest: 1, afterTokens: pending ? null : 800 }],
    timeline: pending ? [{ seq: 1, tokens: 1000 }] : [{ seq: 1, tokens: 1000 }, { seq: 5, tokens: 800 }],
  }), [])
  assert.match(await view(false), /20\.0%.*未压缩约 1,000.*最近输入 800/)
  assert.match(await view(true), /节省比例暂无数据.*已记录净减少约 200 Token/)
})

test('cost details compare the correct two inputs in a sliced chart and guard rate comparisons', async () => {
  const view = async (after: Record<string, unknown>) => {
    const tab = loadTab()
    const route = { provider: 'test', model: 'model', cacheWrite: 0 }
    const tree = await tab.snapshot({
      id: 'session-test', available: true, limits: { modelWindow: 258400 }, totalPoints: 514,
      stats: {
        contextSavings: { netTokens: 350188, missing: 0, estimated: 0 },
        usageTotals: {
          main: { requests: 514, input: 1000000, cacheRead: 900000, cacheWrite: null, output: 5000, total: 1905000 },
          summary: { requests: 1, input: 2000, cacheRead: 100, cacheWrite: null, output: 10, total: 2110, missingRequests: 2 },
        },
      },
      history: [{ seq: 2, source: 'dsh', operationSeq: 2, afterRequest: 513, beforeTokens: 226224, afterTokens: 111165 }],
      timeline: [
        { ...route, seq: 1, tokens: 226224, input: 6864, cacheRead: 219360, hitPct: 97 },
        { ...route, seq: 4, tokens: 111165, input: 66365, cacheRead: 44800, hitPct: 40, ...after },
      ],
    })
    return tab.expandCost(tree)
  }
  const html = await view({})
  assert.match(html, /#513 → #514.*6,864 → 66,365.*219,360 → 44,800.*59,501.*34\.1%.*输入费用试算/)
  assert.match(html, /对话请求.*1,905,000.*额外摘要请求.*2,110.*2 次调用缺少完整用量/)
  assert.match(html, /未压缩估算已超过模型窗口/)
  assert.doesNotMatch(await view({ model: 'other' }), /34\.1%|输入费用试算/)
  assert.doesNotMatch(await view({ cacheWrite: 100, tokens: 111265 }), /34\.1%/)
  assert.doesNotMatch(await view({ inputMissing: true }), /34\.1%|输入费用试算|59,501/)
})

test('local payback keeps unknown batches out of the denominator and shows losses', async () => {
  const html = renderTree(await loadTab().snapshot({
    id: 'session-test', available: true, limits: { modelWindow: 258400 },
    stats: { foldCount: 4, payback: { batches: 4, measured: 3, recovered: 1, localUsd: -0.02, lastBreakEven: 12 } },
    history: [], timeline: [{ seq: 2, tokens: 120000 }],
  }), [])
  assert.match(html, /局部净收益估算 USD -0[.]0200.*已回本 1[/]3 批.*未知 1 批.*12 次请求.*不是账单/)
})
