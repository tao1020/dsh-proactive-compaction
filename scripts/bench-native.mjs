// npm run bench:native [-- <built, unmodified checkout>] — no user sessions.
// Each measurement starts a fresh process. Hold the same source text across GC.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const self = fileURLToPath(import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const mib = 1024 ** 2
const timed = fn => {
  const start = performance.now()
  const value = fn()
  return [performance.now() - start, value]
}

function corpus(kind) {
  let seed = 3589
  function word() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed.toString(36)
  }
  return Array.from({ length: 2048 }, (_, i) => {
    let text = `request ${i} `
    while (text.length < 1024) {
      if (kind === 'prose') text += 'Access tokens expire and refresh after a successful authentication. '
      else if (kind === 'chinese') text += `第${word()}次检查发现，用户登录后可以从缓存读取历史消息。请求超时时，先核对服务日志，再检查连接是否已经恢复。`
      else text += `${kind === 'mixed' ? '登录 缓存 日志 ' : ''}auth_${word()} ${word()}=${word()} ${word()} `
    }
    // Materialize flat strings before the occupancy baseline.
    return { ref: `m${i}`, title: `row ${i}`, kind: 'message', role: ['assistant', 'user', 'tool'][i % 3],
      text: Buffer.from(text.slice(0, 1024)).toString() }
  })
}

function search(k, kind) {
  const docs = corpus(kind)
  const queries = ['request 177 authentication', 'refresh', '登录 缓存', 'request 789', 'expire',
    'successful', 'auth', 'request 999', '登录 日志', 'request 177 authentication']
  k.searchBlocks(docs.slice(0, 32), queries[0])
  k.clearDocFeatures()
  const memory = () => { global.gc(); global.gc(); return process.memoryUsage() }
  const start = memory()
  const samples = queries.map(query => timed(() => k.searchBlocks(docs, query, { limit: 5, previewLength: 160 })))
  const checksum = digest(samples.map(s => s[1]))
  const [coldMs, ...warm] = samples.map(s => s[0])
  samples.length = 0
  const end = memory()
  assert.equal(docs.length, k.docCacheInfo().entries)
  const nativeMiB = (k.nativeIndexBytes?.() ?? 0) / mib
  const heapMiB = (end.heapUsed - start.heapUsed) / mib
  k.clearDocFeatures()
  assert.equal(k.nativeIndexBytes?.() ?? 0, 0)
  const cleared = memory()
  assert.equal(docs[2047].text.length, 1024) // keep source strings live across GC
  return { coldMs, warmMs: median(warm),
    rssMiB: (end.rss - start.rss) / mib, heapMiB, nativeMiB, indexEstimateMiB: heapMiB + nativeMiB,
    clearedHeapMiB: (cleared.heapUsed - start.heapUsed) / mib, peakProcessMiB: process.resourceUsage().maxRSS / 1024, checksum }
}

async function history(k, load, n) {
  const { Context } = await load('node_modules/@deepseek-ai/cordis/lib/index.js')
  const { Session } = await load('tests/session.ts')
  const { appendTurn, appendUser, appendToolCall, appendToolResult } = await load('tests/helpers.ts')
  const { runCompactionTransaction } = await load('src/region.ts')
  const { buildNudge } = await load('src/nudge.ts')
  const { AcpStateStore } = await load('src/state.ts')
  // The log supplies createdAt for restored blocks. Use a deterministic
  // event clock; timings below use performance.now(), not Date.now().
  Date.now = () => 1_800_000_000_000
  const session = Session.create('benchmark')
  appendTurn(session, 1)
  appendUser(session, 'Investigate the build output')
  for (let i = 0; i < n / 2; i++) {
    appendToolCall(session, `check ${i}`, `call-${i}`)
    appendToolResult(session, `build result ${i} ${'x'.repeat(80)}`, `call-${i}`)
  }
  const size = (n - 128) / 16
  for (let i = 0; i < 16; i++) {
    const slice = session.surface.nodes.slice(1 + i, 1 + i + size)
    runCompactionTransaction(session, { start: slice[0], end: slice.at(-1), shadowedSeqs: slice,
      summary: [{ type: 'text', text: `build section ${i}` }], shadowedTokenCount: size * 10,
      provider: 'test-provider', model: 'test-model', kernelBlockId: `b${i + 1}` })
  }
  const agent = { id: session.id, session, ctx: new Context(), options: { provider: 'test-provider', model: 'test-model' } }
  const kernel = k.createCore({})
  const env = { modelContextLimit: 128000, store: new AcpStateStore(), kernel }
  const last = new Map(), emergency = new Map()
  const samples = [], outputs = [], passes = []
  let latest
  const processTurn = kernel.processTurn
  kernel.processTurn = input => {
    const [ms, result] = timed(() => processTurn(input))
    passes.push(ms)
    latest = result
    return result
  }
  assert.equal(session.surface.nodes.length, 145)
  for (let i = 0; i < 19; i++) {
    appendToolCall(session, 'next', `extra-${i}`)
    appendToolResult(session, `result ${i}`, `extra-${i}`)
    const [ms, value] = timed(() => buildNudge(agent, env, last, emergency))
    samples.push(ms)
    assert.equal(value, null)
    outputs.push([latest.nudge, latest.messages, latest.state.blocks])
  }
  const state = env.store.stateFor(session)
  assert.equal(state.blocks.filter(b => b.active).length, 16)
  return { nudgeMs: median(samples.slice(4)), kernelMs: median(passes.slice(4)),
    checksum: digest([outputs, state]) }
}

if (process.argv[2] === '--worker') {
  const [, , , base, kind, engine] = process.argv
  const load = file => import(pathToFileURL(resolve(base, file)).href)
  const k = await load('kernel/dist/index.js')
  if (engine === 'original') assert.equal(k.nativeStatus, undefined, 'expected the pre-native baseline')
  else assert.equal(k.nativeStatus().engine, engine)
  const calls = { planHistory: 0, splitPairs: 0, rank: 0 }
  if (engine === 'rust') {
    const api = createRequire(import.meta.url)(resolve(base, `native/acp-${process.platform}-${process.arch}.node`))
    for (const key of Object.keys(calls)) {
      const fn = api[key]
      api[key] = (...args) => { calls[key]++; return fn(...args) }
    }
  }
  const result = Number(kind) ? await history(k, load, Number(kind)) : search(k, kind)
  if (engine === 'rust') {
    if (Number(kind)) assert.equal(calls.planHistory, 19)
    else assert(result.nativeMiB > 0 && calls.rank === 11)
  }
  console.log(JSON.stringify({ ...result, ...(engine === 'rust' ? calls : {}) }))
} else {
  const rounds = 5
  console.log(process.version, process.platform, process.arch, `median of ${rounds} processes; search: 2048 × 1024 UTF-16 units`)
  const engines = { ...(process.argv[2] ? { original: resolve(process.argv[2]) } : {}), typescript: root, rust: root }
  if (engines.original) {
    assert.notEqual(realpathSync(engines.original), realpathSync(root), 'baseline must be a separate build')
    for (const base of [engines.original, root]) {
      assert.equal(realpathSync(resolve(base, 'node_modules/acp-kernel')), realpathSync(resolve(base, 'kernel')))
      console.log('kernel entry SHA-256:', createHash('sha256').update(readFileSync(resolve(base, 'kernel/dist/index.js'))).digest('hex'))
    }
  } else console.log('No original build provided: comparing this checkout with and without Rust only.')
  for (const kind of ['prose', 'logs', 'mixed', 'chinese', '256', '2048', '8192']) {
    let checksum
    for (const [engine, base] of Object.entries(engines)) {
      const runs = Array.from({ length: rounds }, () => {
        const out = execFileSync(process.execPath, ['--import', 'tsx', '--expose-gc', self, '--worker', base, kind, engine], {
          env: { ...process.env, ACP_NATIVE: engine === 'rust' ? 'required' : 'off' }, encoding: 'utf8', timeout: 120_000,
        })
        const { checksum: hash, ...stats } = JSON.parse(out.trim())
        checksum ??= hash
        assert.equal(hash, checksum, `output divergence: ${kind}/${engine}`)
        return stats
      })
      console.log(kind, engine, Object.fromEntries(Object.keys(runs[0]).map(key =>
        [key, +median(runs.map(run => run[key])).toFixed(3)])))
    }
  }
}
