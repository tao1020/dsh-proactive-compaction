import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  clearDocFeatures, createContentStore, createCore, createInitialState, defaultConfig, defaultCountTokens,
  docCacheInfo, getSearchAlgorithm, makeIO, nativeIndexBytes,
  nativeStatus, registerSearchAlgorithm, searchBlocks, searchBlocksAsync, setDocCacheCap,
  type CoreMessage, type SearchDoc,
} from 'acp-kernel'
import { allLogMessages, eventsToCoreMessages, setForcedCompressPlugins } from '../src/messages.ts'
import { indexCjkTokens, tokenize, CJK } from '../kernel/src/search/tokenizer.ts'
import { appendAssistant, appendMultiToolCall, appendToolCall, appendToolResult, appendTurn, appendUser } from './helpers.ts'
import { Session } from './session.ts'

const rust = nativeStatus().engine === 'rust'
const docs: SearchDoc[] = [
  'caches cached cities ties ss classes brushes boxes authentication ment movements',
  '12.3.4 v2 p95 12abc 1_x__ abc___ 127.0.0.1', '缓存 登录\t中文 日本語 한국어 国際化',
  '🦊😺\0 abc\u2000foo \u0085\ufeff 一\u3000二', 'A\u0301 İΣﬂ abc___x', '', 'tie', 'tie',
  '请求 logs build 版本 12.3 '.repeat(45), 'xyz 123 😺😺\u0000 '.repeat(5500),
].map((text, i) => ({ kind: i % 4 ? 'message' : 'block', ref: `b${i}`, text, title: `hit ${i}`,
  role: (['user', 'assistant', 'tool'] as const)[i % 3], tier: 2, tokens: 7 }))

test('native mode is observable; UTF-16 estimates match the reference including NUL and lone surrogates', () => {
  if (process.env.ACP_NATIVE === 'required') assert.ok(rust)
  if (process.env.ACP_NATIVE === 'off') assert.deepEqual(nativeStatus(), { engine: 'typescript', reason: 'disabled' })
  for (const n of [0, 1, 3, 4, 5, 127, 128, 129, 2049]) {
    for (const part of ['\0', '中a\ud800', '中文あ한😺', 'a\u3400\uf900\udfff\u4e00\ud7af']) {
      const text = part.repeat(n)
      const count = text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/gu)?.length ?? 0
      assert.equal(defaultCountTokens(text), count + Math.ceil((text.length - count) / 4))
    }
  }
})

test('native ranked results equal registered reference scorers, including weights, ties and irregular input', async () => {
  for (const algorithm of ['bm25', 'fuzzy', 'hybrid']) {
    const reference = `reference-${algorithm}`
    registerSearchAlgorithm({ ...getSearchAlgorithm(algorithm)!, name: reference })
    for (const query of ['', '登入,缓存', '12.3 12abc', 'Cache caches cached', 'abc___x', 'ties boxes', 'tie',
      'abc\u2000foo', '中文 日本語 한국어', '😺😺\0', '国際化', 'xyz xyz 123', 'a\ud800']) {
      for (const limit of [0, 1, 5, docs.length]) {
        const opts = { algorithm, limit, minScore: 0, previewLength: 15, roleWeights: { assistant: 1.3, user: 0.5, tool: 1.3 } }
        const expected = searchBlocks(docs, query, { ...opts, algorithm: reference })
        assert.deepEqual(searchBlocks(docs, query, opts), expected)
        assert.deepEqual(await searchBlocksAsync(docs, query, opts), expected)
      }
    }
    for (const corpus of [[...docs, docs[0]!], [{ ...docs[0]!, text: 'cities\ud800' }]]) {
      assert.deepEqual(searchBlocks(corpus, 'cities', { algorithm }), searchBlocks(corpus, 'cities', { algorithm: reference }))
    }
  }
  const builtin = getSearchAlgorithm('hybrid')!
  try {
    registerSearchAlgorithm({ name: 'hybrid', description: 'host override', async score() { return [{ ref: 'b0', score: 10 }] } })
    assert.throws(() => searchBlocks(docs, 'xyz'), /is async/)
    assert.equal((await searchBlocksAsync(docs, 'xyz'))[0]?.ref, 'b0')
  } finally { registerSearchAlgorithm(builtin) }
})

test('repeated Han fields retain ICU frequencies, including unknown words and mixed scripts', () => {
  for (const part of ['登录 缓存 日志 ', '鱻龘麤 龘 词典 ', '登录：缓存 ', '日本語 ひらがな ', '한글 ', '一\u0301 二 ', '🦊 登录 ', '登录_foo']) {
    const text = (`${part} auth_12 log 34 `).repeat(60)
    assert.deepEqual(indexCjkTokens(text), tokenize(text).filter(t => CJK.test(t)))
  }
})

test('both scorers share one bounded LRU; clear releases the native cache accounting', () => {
  clearDocFeatures()
  try {
    setDocCacheCap(6)
    searchBlocks(docs.slice(6, 8), 'tie')
    assert.deepEqual(docCacheInfo(), { entries: 1, chars: 3 })
    assert.equal(nativeIndexBytes() > 0, rust)
    searchBlocks([{ ...docs[0]!, text: '12345' }], '12345')
    assert.deepEqual(docCacheInfo(), { entries: 1, chars: 5 })
    setDocCacheCap(2)
    assert.equal(nativeIndexBytes(), 0)
    assert.deepEqual(docCacheInfo(), { entries: 0, chars: 0 })
  } finally { setDocCacheCap(8 * 1024 * 1024); clearDocFeatures() }
})

test('public sync node neither shares caller refs nor exposes staleable indexes to custom pipelines', () => {
  const messages: CoreMessage[] = Array.from({ length: 300 }, (_, i) => ({
    id: String(i), role: 'assistant', contentType: 'text', text: 'body',
  }))
  const state = createInitialState()
  const sync = createCore({}).defaultNodes().find(node => node.name === 'sync-blocks')!
  const output = sync.run(makeIO(messages, state), {
    config: defaultConfig(128000), countTokens: defaultCountTokens, tokenCount: 500, contentStore: createContentStore(),
  })
  output.state.messageRefs.byRaw['1'] = 'm00001'
  output.state.messageRefs.byRef.m00001 = '1'
  assert.deepEqual(state.messageRefs, { byRaw: {}, byRef: {} })
  assert.deepEqual(output.effects, {})
})

test('append projection rechecks late and renamed calls and never exposes cached rows', () => {
  const session = Session.create('append-index')
  appendTurn(session, 1)
  appendUser(session, 'keep this')
  for (let i = 0; i < 260; i++) appendAssistant(session, `line ${i}`)
  appendToolResult(session, 'late result', 'late')
  const check = () => assert.deepEqual(allLogMessages(session), eventsToCoreMessages(session.snapshotEvents()))
  check()
  allLogMessages(session)[0]!.text = 'mutated'
  check()
  appendToolCall(session, 'late', 'late')
  check()
  appendMultiToolCall(session, 'multi', ['one', 'two'])
  appendToolResult(session, 'first result', 'one')
  check()
  session.append('assistant/message', { turn: 1, step: 2, stream: [], message: createAssistantMessage({
    content: [{ type: 'tool-call', id: 'late', name: 'read', arguments: '{}' }], provider: 'test', model: 'test',
  }) }, { surfaceOp: 'append' })
  check()
  assert.equal(allLogMessages(session).find(m => m.text === 'late result')?.toolName, 'read')
})

test('hot settings invalidate the protection classification of earlier plugin rows', () => {
  const session = Session.create('settings-index')
  appendTurn(session, 1)
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'old plugin' }], source: { kind: 'plugin:example' },
  }), { surfaceOp: 'append' })
  for (let i = 0; i < 260; i++) appendAssistant(session, `row ${i}`)
  try {
    assert.equal(allLogMessages(session)[0]?.provenance, 'host-policy')
    setForcedCompressPlugins(['example'])
    assert.equal(allLogMessages(session)[0]?.provenance, 'host-content')
    appendAssistant(session, 'append')
    setForcedCompressPlugins(['other'])
    assert.equal(allLogMessages(session)[0]?.provenance, 'host-policy')
  } finally { setForcedCompressPlugins([]) }
})

function worker(mode: string, args: string[]): string {
  return execFileSync(process.execPath, args, { cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, ACP_NATIVE: mode }, encoding: 'utf8', timeout: 30_000 }).trim()
}

test('compare history, protected rows, anchors and turn decisions in independent processes', { skip: !rust }, () => {
  const args = ['--import', 'tsx', 'tests/native-history-fixture.ts']
  assert.equal(worker('required', args), worker('off', args))
})

test('native batches use corpus-wide scores; a trailing lone surrogate never churns the index', { skip: !rust }, () => {
  worker('required', ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    const original = process.dlopen
    let batches = 0, built = 0, stats = 0, tailBuilds = 0
    process.dlopen = function (mod, file, ...args) {
      original.call(this, mod, file, ...args)
      if (!file.endsWith('.node') || !file.includes('acp-')) return
      const { indexText, scoreBatch, queryStats } = mod.exports
      // Exercise the real split and eviction paths without allocating hundreds of MiB.
      mod.exports.indexText = (...a) => {
        built++
        if (a[0].startsWith('tail')) tailBuilds++
        return { ...indexText(...a), bytes: 9 * 1024 * 1024 }
      }
      mod.exports.scoreBatch = (...a) => { batches++; return scoreBatch(...a) }
      mod.exports.queryStats = (...a) => { stats++; return queryStats(...a) }
    }
    const k = await import('acp-kernel')
    const inputs = ['alpha alpha', 'bravo 中文', 'charlie', 'alpha alpha', 'bravo '.repeat(20), 'alphe', 'tail 中文 alpha bravo']
    const docs = inputs.map((text,i) => ({ text, ref: 'r'+i, kind: 'message', title: '', role: i === 2 ? 'user' : 'tool' }))
    const invalid = [...docs, { ...docs[0], ref: 'bad', text: 'end' + String.fromCharCode(0xd800) }]
    for (let i = 0; i < 2; i++) k.searchBlocks(invalid, 'alpha')
    assert.equal(built, 0)
    k.setDocCacheCap(12)
    for (const algorithm of ['hybrid', 'bm25', 'fuzzy']) {
      k.registerSearchAlgorithm({ ...k.getSearchAlgorithm(algorithm), name: 'baseline' })
      for (const limit of [2, 7]) {
        const query = 'alpha 中文 bravo alpha'
        const reference = k.searchBlocks(docs, query, { algorithm: 'baseline', minScore: 0, limit })
        assert.deepEqual(k.searchBlocks(docs, query, { algorithm, minScore: 0, limit }), reference)
      }
    }
    assert.equal(batches, 24)
    assert.equal(stats, 16) // hybrid and BM25 only; no second pass for fuzzy
    assert.equal(tailBuilds, 6) // the last batch cannot fit but is never rebuilt within a query
  `])
})

test('wrong ABI and runtime errors fail closed in required mode and retry in auto mode', { skip: !rust }, () => {
  for (const fault of ['version', 'runtime']) {
    const args = ['--input-type=module', '-e', `
      import assert from 'node:assert/strict'
      const original = process.dlopen
      process.dlopen = function (mod, file, ...args) {
        if (!file.endsWith('.node') || !file.includes('acp-')) return original.call(this, mod, file, ...args)
        original.call(this, mod, file, ...args)
        if ('${fault}' === 'version') mod.exports.apiVersion = () => -1
        else mod.exports.countTokens = s => { if (s.length > 128) throw new Error('test fault'); return 2 }
      }
      const k = await import('acp-kernel')
      const count = () => k.defaultCountTokens('中'.repeat(256))
      if (process.env.ACP_NATIVE === 'required') assert.throws(count, /Incompatible ACP|test fault/)
      else {
        assert.equal(count(), 256)
        assert.deepEqual(k.nativeStatus(), { engine: 'typescript', reason: '${fault === 'version' ? 'incompatible' : 'runtime'}' })
      }
    `]
    worker('auto', args)
    worker('required', args)
  }
})
