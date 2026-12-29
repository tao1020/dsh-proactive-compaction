import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import semver from 'semver'

// DSH 0.4.0-alpha.1 compatibility band.
//
// DSH checks a plugin's declared requirements against the RUNNING host before
// install (packages/boot/app-boot plugin-compatibility). Since 0.4 this
// plugin declares `engines.dsh = ^0.4.0-alpha.1`; when engines.dsh is present
// it alone decides and the @deepseek-ai/dsh-* peer ranges are ignored by that
// gate. The peer ranges stay in the manifest for package managers, so they
// carry the SAME verified band here.
//
// The runtime VALUE-imported seam packages and the static peers all move in
// lockstep with the DSH host. The floor is the exact running prerelease:
// earlier lines have not been verified against this code (0.4 replaced
// agent/request-error with agent/request-finish and moved Session creation
// to an async SessionStore path).
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  engines: Record<string, string>
  peerDependencies: Record<string, string>
}

const HOST = '0.4.0-alpha.1'
const RANGE = '>=0.4.0-alpha.1 <0.5.0-0'

const seamPeers = [
  '@deepseek-ai/dsh-compaction',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-settings',
]

const staticPeers = [
  '@deepseek-ai/dsh-brand',
  '@deepseek-ai/dsh-session-format',
  '@deepseek-ai/dsh-session-format-catalog',
  '@deepseek-ai/dsh-session-format-v1-to-v2',
  '@deepseek-ai/dsh-session-format-v2-to-v3',
  '@deepseek-ai/dsh-session-persistence',
  '@deepseek-ai/dsh-session-persistence-jsonl',
  '@deepseek-ai/dsh-timeout',
  '@deepseek-ai/dsh-typert-protocol',
  '@deepseek-ai/dsh-util-crypto',
  '@deepseek-ai/dsh-util-values',
]

for (const peerName of [...seamPeers, ...staticPeers]) {
  const peerRange = pkg.peerDependencies[peerName]
  assert.equal(typeof peerRange, 'string', `${peerName} must be declared as a peer`)

  test(`${peerName}: peer range covers the verified 0.4.0-alpha.1 line`, () => {
    assert.equal(peerRange, RANGE)
    for (const v of [
      '0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-alpha.999', '0.4.0-rc.1',
      '0.4.0', '0.4.1-alpha.1', '0.4.1', '0.4.9',
    ]) {
      assert.equal(
        semver.satisfies(v, peerRange, { includePrerelease: true }),
        true,
        `${v} must satisfy ${peerRange}`,
      )
    }
  })

  test(`${peerName}: peer range rejects older lines and 0.5+`, () => {
    for (const v of [
      '0.1.5', '0.2.0-rc.2', '0.2.2-rc.5', '0.2.2', '0.3.0-rc.1', '0.3.0',
      '0.4.0-0', '0.4.0-alpha.0', '0.5.0-0', '0.5.0-rc.1', '0.5.0',
    ]) {
      assert.equal(
        semver.satisfies(v, peerRange, { includePrerelease: true }),
        false,
        `${v} must NOT satisfy ${peerRange}`,
      )
    }
  })
}

test('every runtime VALUE-imported seam package is declared as a peer', () => {
  for (const name of seamPeers) {
    assert.equal(typeof pkg.peerDependencies[name], 'string', `${name} must be a peer`)
  }
})

test('every declared DSH peer range admits the 0.4.0-alpha.1 host', () => {
  let count = 0
  for (const [name, range] of Object.entries(pkg.peerDependencies)) {
    if (!name.startsWith('@deepseek-ai/dsh-')) continue
    count += 1
    assert.equal(
      semver.satisfies(HOST, range, { includePrerelease: true }),
      true,
      `${name}: ${HOST} must satisfy ${range}`,
    )
  }
  assert.ok(count >= 16, 'expected the full DSH peer set')
})

test('engines.dsh admits the running 0.4.0-alpha.1 host and stays on the 0.4 line', () => {
  const range = pkg.engines.dsh
  assert.equal(range, '^0.4.0-alpha.1')
  for (const v of ['0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-rc.1', '0.4.0', '0.4.1-alpha.1', '0.4.7']) {
    assert.equal(semver.satisfies(v, range, { includePrerelease: true }), true, `${v} accepted`)
  }
  for (const v of ['0.3.0', '0.3.0-rc.1', '0.4.0-0', '0.4.0-alpha.0', '0.5.0', '0.5.0-0']) {
    assert.equal(semver.satisfies(v, range, { includePrerelease: true }), false, `${v} rejected`)
  }
})

test('cordis and schemastery peer ranges admit the 0.4 host line', () => {
  for (const [name, version] of [
    ['@deepseek-ai/cordis', '4.2.2-alpha.3'],
    ['@deepseek-ai/schemastery', '3.20.2-alpha.3'],
    ['@deepseek-ai/cordis', '4.3.1-alpha.1'],
    ['@deepseek-ai/schemastery', '3.21.1-alpha.1'],
  ] as const) {
    const range = pkg.peerDependencies[name]
    assert.equal(typeof range, 'string', `${name} must be a peer`)
    assert.equal(
      semver.satisfies(version, range, { includePrerelease: true }),
      true,
      `${name}@${version} must satisfy ${range}`,
    )
  }
})
