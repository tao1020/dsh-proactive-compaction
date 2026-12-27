import { execFileSync } from 'node:child_process'
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

// Build for this Node process, not a guessed cross-target. A load check catches
// Rosetta, incompatible libc, and stale JS/native interface versions early.
const crate = fileURLToPath(new URL('../kernel/native/', import.meta.url))
const output = resolve(fileURLToPath(new URL('../native/', import.meta.url)))
const library = { darwin: 'libacp_native.dylib', linux: 'libacp_native.so', win32: 'acp_native.dll' }[process.platform]
if (!library) throw new Error(`Unsupported native target: ${process.platform}`)
execFileSync('cargo', ['build', '--locked', '--release', '--target-dir', 'target'], { cwd: crate, stdio: 'inherit' })
mkdirSync(output, { recursive: true })
if (!lstatSync(output).isDirectory()) throw new Error(`Expected a real directory: ${output}`)
const target = join(output, `acp-${process.platform}-${process.arch}.node`)
// Never overwrite a memory-mapped library in place. Smoke-test in a child so
// Windows releases its file handle before we rename the verified candidate.
const temp = mkdtempSync(join(output, '.build-'))
const staged = join(temp, 'candidate.node')
try {
  copyFileSync(join(crate, 'target', 'release', library), staged, constants.COPYFILE_EXCL)
  execFileSync(process.execPath, ['--input-type=commonjs', '-e', `
    const addon = require(process.argv[1])
    if (addon.apiVersion() !== 2 || addon.countTokens('A中😺') !== 2 ||
        !['indexText', 'queryStats', 'scoreBatch', 'rank', 'planHistory', 'splitPairs'].every(key => typeof addon[key] === 'function')) {
      throw new Error('Native ACP smoke check failed')
    }
  `, staged], { stdio: 'inherit' })
  if (dirname(target) !== output || dirname(temp) !== output) throw new Error('Unexpected native output path')
  renameSync(staged, target)
  console.log(`Verified ${target}`)
} finally {
  if (dirname(temp) === output && temp.startsWith(join(output, '.build-'))) rmSync(temp, { recursive: true })
}
