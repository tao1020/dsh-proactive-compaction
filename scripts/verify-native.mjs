// Exercise the actual npm tarball in a separate directory, with only host
// peers resolved from the checkout. Each load runs in a clean Node process.
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const work = mkdtempSync(join(root, 'scratch-package-'))
const artifacts = join(work, 'artifacts')
mkdirSync(artifacts)
const packed = execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--ignore-scripts',
  '--json', '--pack-destination', artifacts], { cwd: root, encoding: 'utf8' })
const [{ files, filename }] = JSON.parse(packed)
const binary = `acp-${process.platform}-${process.arch}.node`
assert.equal(basename(filename), filename)
const paths = files.map(file => file.path)
assert.deepEqual(paths.filter(path => path.endsWith('.node')), [`native/${binary}`])
for (const path of ['dist/index.js', 'client.js', 'cordis.patch.yml']) assert(paths.includes(path), path)
assert(!paths.some(path => /^(kernel|node_modules|scratch-[^/]+)\//.test(path)))
execFileSync('tar', ['-xzf', join(artifacts, filename)], { cwd: work })
const addon = join(work, 'package', 'native', binary)
const saved = join(artifacts, binary)
copyFileSync(addon, saved)
assert.deepEqual(readFileSync(saved), readFileSync(join(root, 'native', binary)))
const notices = ['NOTICE', 'LICENSE', 'LICENSE-acp-kernel']
for (const name of notices) copyFileSync(join(work, 'package', name), join(artifacts, name))

function probe(mode, engine, reason) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { nativeStatus, nativeIndexBytes, AcpCompactionEngine } from './package/dist/index.js'
    if (typeof AcpCompactionEngine !== 'function' || nativeIndexBytes() !== 0) throw Error('bad bundle')
    console.log(JSON.stringify(nativeStatus()))
  `], { cwd: work, encoding: 'utf8', timeout: 30_000, env: { ...process.env, ACP_NATIVE: mode } })
  if (result.error) throw result.error
  if (!engine) {
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /ENOENT/)
    return
  }
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout.trim()), { engine, ...(reason ? { reason } : {}) })
}

probe('required', 'rust')
probe('auto', 'rust')
probe('off', 'typescript', 'disabled')
// Only the extracted test copy is changed, never the build or the archive.
const hidden = join(work, 'unloaded.node')
assert.equal(addon, join(work, 'package', 'native', basename(addon)))
renameSync(addon, hidden)
probe('auto', 'typescript', 'unavailable')
probe('required')
if (process.platform !== 'win32') {
  symlinkSync(hidden, addon)
  probe('auto', 'typescript', 'unavailable')
}
const checksums = [binary, filename, ...notices].map(name =>
  `${createHash('sha256').update(readFileSync(join(artifacts, name))).digest('hex')}  ${name}\n`)
writeFileSync(join(artifacts, 'SHA256SUMS'), checksums.join(''))
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `directory=${basename(work)}/artifacts\n`)
console.log(`Verified bundle, fallback modes and ${binary} in ${artifacts}`)
