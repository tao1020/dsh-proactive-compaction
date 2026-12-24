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
  const ctx = {
    locale: {
      bind: () => (key: string) => key,
      register: () => () => {},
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
})
