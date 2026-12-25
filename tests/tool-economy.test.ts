import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { Session } from './session.ts'
import { appendTurn, appendToolCall, appendToolResult, appendMultiToolCall, appendAssistant } from './helpers.ts'
import { AcpCompactionEngine } from '../src/index.ts'
import { duplicateRead, trimLatestLog, logPage } from '../src/tool-economy.ts'
import { summaryBudget } from '../src/nudge.ts'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildCompressibleSeqRanges } from '../src/region.ts'

const args = { file_path: 'src/entry.ts', offset: 1 }
const body = 'const a = 10\n'.repeat(600)
function read(session: Session, id: string, text: string) {
  session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
    provider: 'test', model: 'test', content: [{ type: 'tool-call', id, name: 'read', arguments: JSON.stringify(args) }],
  }) }, { surfaceOp: 'append' })
  appendToolResult(session, text, id)
}

test('post-execute: unchanged read only; retry, disabled, changed and policy-owned results pass through', async () => {
  for (const enabled of [true, false]) {
    const root = new Context()
    const fiber = root.plugin(ctx => { new AcpCompactionEngine(ctx, { autoNudge: enabled }) })
    await fiber
    try {
      const session = Session.create('duplicate')
      appendTurn(session, 1)
      read(session, 'a', body)
      const exec = { name: 'read', arguments: args, agent: { session }, signal: new AbortController().signal }
      const result = { isError: false, content: [{ type: 'text', text: body }] }
      const run = async (decision: unknown) => root.waterfall('tools/post-execute' as never, exec as never,
        result as never, async () => decision as never) as unknown as Promise<{content?: {text:string}[]}>
      const note = (await run({kind:'accept'})).content?.[0]?.text
      assert.equal(Boolean(note), enabled)
      const blocked = {kind: 'block', feedback: []}
      assert.deepEqual(await run(blocked), blocked)
      const replaced = {kind: 'accept', content: [{type:'text',text:'redacted'}]}
      assert.deepEqual(await run(replaced), replaced)
      assert.equal(duplicateRead(session, args, body+'new'), undefined)
      assert.equal(duplicateRead(session, {...args, offset: 2}, body), undefined)
      if (note) {
        assert.match(note, /identical/)
        read(session, 'b', note)
        assert.equal(duplicateRead(session, args, body), undefined)
      }
    } finally { await fiber.dispose() }
  }
})

test('a read ages out even if the original is still visible', () => {
  const session = Session.create('age')
  appendTurn(session, 1)
  read(session, 'a', body)
  for (let i = 0; i < 62; i++) appendAssistant(session, 'other')
  assert.ok(duplicateRead(session, args, body))
  appendAssistant(session, 'later')
  assert.equal(duplicateRead(session, args, body), undefined)
})

test('dense results receive more space, and active code splits the ordinary table', () => {
  const dense = summaryBudget(10000, body, 100)
  assert.ok(dense > summaryBudget(10000, 'ok\n'.repeat(100), 100))
  const session = Session.create('split')
  appendTurn(session, 1)
  appendAssistant(session, 'past')
  read(session, 'r', body)
  appendAssistant(session, 'later')
  const [a,b,c,d] = session.surface.nodes
  const view = { ranges: [{ startRef: 'm1', endRef: 'm4' }], refs: {byRef:{m1:String(a),m4:String(d)}} }
  const ranges = buildCompressibleSeqRanges(session, view, {preserveRecent:0, activeCode:new Set([b!,c!])})
  assert.deepEqual(ranges.map(r=>[r.start,r.end]), [[a,a],[d,d]])
})

test('standalone log excerpt is reversible through decompress, not an arbitrary event lookup', async () => {
  const session = Session.create('log')
  appendTurn(session,1)
  const raw = Array.from({length:1200},(_,i)=>`[INFO] Building module ${i} 测试🚀`).join('\n')+'\nERROR: compilation failed\n[exit code: 1]'
  appendToolCall(session,'building','cmd')
  appendToolResult(session,raw,'cmd')
  const blockId = `log:${session.surface.nodes.at(-1)}`
  trimLatestLog(session, () => false)
  assert.match(logPage(session,blockId), /not found/)
  const root = new Context()
  await root.plugin(MemorySessionDataService, {})
  await root.plugin(SessionProjectionRegistry, {})
  await root.plugin(SystemPrompt, {})
  await root.plugin(Tools, {})
  await root.plugin(NativeToolRegistry, {})
  const fiber = root.plugin(ctx => { new AcpCompactionEngine(ctx, {
    autoNudge: true, autoModelContextLimit: false, modelContextLimit: 128000,
  }) })
  await fiber
  const tool = root.get('tools')!.get('decompress')!
  try {
    const agent = { id: session.id, session, ctx: root, options: { provider: 'test', model: 'test' } }
    const step = (kind: string) => root.waterfall('agent/pre-step' as never, { agent } as never,
      async () => ({ kind, messages: [] }) as never)
    await step('reject')
    assert.match(logPage(session, blockId), /not found/)
    await step('enter')
  } finally { await fiber.dispose() }
  const visible = JSON.stringify(session.deriveMessages())
  assert.match(visible,/ACP log excerpt/)
  assert.match(visible,/compilation failed/)
  assert.doesNotMatch(visible, /"command"/)
  assert.match(logPage(session, blockId, -1), /invalid log offset/)
  assert.ok(visible.length < raw.length / 2)
  let recovered = ''
  while (recovered.length < raw.length) {
    const page = await tool.execute({blockId,offset:recovered.length}, {agent:{session}} as never) as {text:string}
    assert.ok(page.text.length <= 7000)
    const chunk = page.text.split('\nMore: decompress(')[0]!
    assert.ok(chunk.length && !/[\uD800-\uDBFF]$/.test(chunk))
    assert.equal(chunk,raw.slice(recovered.length,recovered.length+chunk.length))
    recovered += chunk
  }
  assert.equal(recovered,raw)
  appendMultiToolCall(session,'batch',['a','b'])
  appendToolResult(session,raw,'a')
  appendToolResult(session,raw,'b')
  const before = session.snapshotEvents().length
  trimLatestLog(session, () => true)
  assert.equal(session.snapshotEvents().length,before)
})
