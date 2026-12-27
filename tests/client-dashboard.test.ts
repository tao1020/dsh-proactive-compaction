import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

test('client bundle registers the Context insights conversation tab only', () => {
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

  const ReactStub = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useEffect: () => {},
    useState: (initial: unknown) => [initial, () => {}],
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
  const rendered = (element.type as (props: unknown) => any)(element.props)
  assert.equal(rendered.type, 'div')
  assert.equal(rendered.props.className, 'acp-dash')

  const locale = locales[0]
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
  assert.match(locale!.zh.paramModelLimitHint, /覆盖自动识别/)
  assert.match(locale!.zh.paramModelLimitHint, /自行预留输出/)
  assert.match(locale!.zh.paramIntError, /正整数/)
  assert.match(locale!.en.paramModelLimitHint, /positive integer/i)
  assert.match(locale!.en.paramModelLimitHint, /256000/)
  assert.match(locale!.en.paramModelLimitHint, /overrides automatic detection/i)
  assert.match(locale!.en.paramModelLimitHint, /reserve them yourself/i)
  assert.match(locale!.en.paramIntError, /positive integer/i)
})
