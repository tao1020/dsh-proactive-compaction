import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

test('client bundle registers the Context insights sidebar entry and main page only', () => {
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
  const sidebar = byName.get('sidebar.panellist')
  const main = byName.get('main')
  assert.ok(sidebar, 'sidebar.panellist entry registered')
  assert.ok(main, 'main page registered')
  assert.equal(byName.has('conversation.view'), false, 'no conversation tab (keeps the composer out of the Dashboard)')
  assert.equal(sidebar!.options.id, 'dsh-proactive-compaction')
  assert.equal((sidebar!.options as { order?: number }).order, 9)
  assert.equal(sidebar!.options.label!(), 'dashNav')
  assert.equal(main!.options.key, 'dsh-proactive-compaction')

  // The main page can produce its initial loading view without touching a DOM.
  const element = (main!.component as () => any)()
  assert.equal(typeof element.type, 'function')
  const rendered = (element.type as (props: unknown) => any)(element.props)
  assert.equal(rendered.type, 'div')
  assert.equal(rendered.props.className, 'acp-dash')
})
