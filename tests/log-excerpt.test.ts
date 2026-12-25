import { test } from 'node:test'
import assert from 'node:assert/strict'
import { logExcerpt } from '../src/log-excerpt.ts'

const TS = '2026-01-02T03:04:05.000Z'

function buildLog(extraLines: string[] = []): string {
  const lines: string[] = []
  for (let i = 0; i < 360; i++) {
    if (i === 120) {
      lines.push(`${TS} ERROR failed to compile widget.ts`)
      for (let f = 1; f <= 6; f++) lines.push(`    at compileWidget${f} (/repo/src/widget.ts:${40 + f}:7)`)
    } else if (i === 250) {
      lines.push(`${TS} WARNING unused export legacy`)
      lines.push('    at build (/repo/src/index.ts:10:3)')
    } else {
      lines.push(`${TS} INFO build step ${i} completed in ${i % 7}.32ms`)
    }
  }
  if (extraLines.length > 0) lines.splice(180, 0, ...extraLines)
  return lines.join('\n')
}

test('logExcerpt: excerpts a large repetitive build log with head, tail, error/warning context and markers', () => {
  const input = buildLog()
  const result = logExcerpt(input)
  assert.equal(typeof result, 'string')
  const excerpt = result as string

  assert.ok(excerpt.includes(`${TS} INFO build step 0 completed`), 'keeps first line')
  assert.ok(excerpt.includes(`${TS} INFO build step 359 completed`), 'keeps last line')
  assert.ok(excerpt.includes(`${TS} ERROR failed to compile widget.ts`), 'keeps error line')
  assert.ok(excerpt.includes('at compileWidget1 (/repo/src/widget.ts:41:7)'), 'keeps stack frames')
  assert.ok(excerpt.includes('at compileWidget6 (/repo/src/widget.ts:46:7)'), 'keeps contiguous stack frames beyond the base window')
  assert.ok(excerpt.includes(`${TS} WARNING unused export legacy`), 'keeps warning line')
  assert.ok(excerpt.includes('at build (/repo/src/index.ts:10:3)'), 'keeps warning stack context')
  assert.ok(!excerpt.includes('build step 200 completed'), 'omits middle repetitive lines')

  const markers = excerpt.match(/\[\.\.\. \d+ lines \(\d+ chars\) omitted \.\.\.\]/g) ?? []
  assert.ok(markers.length >= 2, 'at least two gaps are marked')
  assert.ok(excerpt.length < input.length * 0.65, 'output is at most 65% of the input')
  assert.ok(excerpt.length < input.length, 'output is smaller than the input')
  assert.equal(logExcerpt(input), excerpt, 'deterministic')
})

test('logExcerpt: retains the lines immediately before an error', () => {
  const input = buildLog([
    `${TS} INFO preparing context alpha`,
    `${TS} INFO preparing context beta`,
    `${TS} ERROR boom happened here`,
    '    at explode (/repo/src/boom.ts:9:1)',
  ])
  const excerpt = logExcerpt(input)
  assert.equal(typeof excerpt, 'string')
  assert.ok((excerpt as string).includes('preparing context alpha'))
  assert.ok((excerpt as string).includes('preparing context beta'))
  assert.ok((excerpt as string).includes('ERROR boom happened here'))
  assert.ok((excerpt as string).includes('at explode (/repo/src/boom.ts:9:1)'))
})

test('logExcerpt: caps oversized stack traces at the necessary top frames', () => {
  const stack: string[] = []
  for (let f = 1; f <= 20; f++) stack.push(`    at frame${String(f).padStart(2, '0')} (/repo/src/deep.ts:${f}:3)`)
  const input = buildLog([`${TS} ERROR deep stack`, ...stack])
  const excerpt = logExcerpt(input) as string
  assert.ok(excerpt.includes('at frame01 (/repo/src/deep.ts:1:3)'))
  assert.ok(excerpt.includes('at frame12 (/repo/src/deep.ts:12:3)'), 'keeps the bounded stack window')
  assert.ok(!excerpt.includes('at frame20 (/repo/src/deep.ts:20:3)'), 'drops the overflow tail of the stack')
  assert.match(excerpt, /\[\.\.\. \d+ lines \(\d+ chars\) omitted \.\.\.\]/)
})

test('logExcerpt: preserves CRLF, trailing newline and ANSI codes', () => {
  const lines: string[] = []
  for (let i = 0; i < 300; i++) {
    if (i === 150) {
      lines.push(`\u001b[31m${TS} ERROR colored failure\u001b[0m`)
      lines.push('\u001b[2m    at colored (/repo/src/c.ts:1:1)\u001b[0m')
    } else {
      lines.push(`2026-01-02T03:04:05.000Z INFO build step ${i}`)
    }
  }
  const input = `${lines.join('\r\n')}\r\n`
  const excerpt = logExcerpt(input)
  assert.equal(typeof excerpt, 'string')
  const out = excerpt as string
  assert.ok(out.endsWith('\r\n'))
  assert.ok(!/[^\r]\n/.test(out), 'uses CRLF throughout')
  assert.ok(out.includes('\u001b[31m2026-01-02T03:04:05.000Z ERROR colored failure\u001b[0m'))
  assert.ok(out.includes('\u001b[2m    at colored (/repo/src/c.ts:1:1)\u001b[0m'))
})

test('logExcerpt: skips non-logs (prose, source code, JSON)', () => {
  const prose = Array.from({ length: 300 }, (_, i) => `Paragraph ${i} explains why the design is simple and safe.`).join('\n')
  assert.equal(logExcerpt(prose), undefined)

  const repeatedProse = 'This is a perfectly ordinary sentence with no structure.\n'.repeat(300)
  assert.equal(logExcerpt(repeatedProse), undefined)

  const code = Array.from({ length: 400 }, (_, i) => `const value${i} = compute(${i}) + offset`).join('\n')
  assert.equal(logExcerpt(code), undefined)

  const json = JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ id: i, path: `/a/${i}`, ok: i % 2 === 0 })), null, 2)
  assert.equal(logExcerpt(json), undefined)
})

test('logExcerpt: skips small inputs and logs below the line threshold', () => {
  assert.equal(logExcerpt(buildLog(['-'.repeat(50_000) + 'x'])), undefined)
  assert.equal(logExcerpt(''), undefined)
  assert.equal(logExcerpt(`${TS} ERROR tiny\n${TS} INFO tiny`), undefined)
  const shortLog = Array.from({ length: 80 }, (_, i) => `${TS} INFO step ${i}`).join('\n')
  assert.ok(shortLog.length < 8_000)
  assert.equal(logExcerpt(shortLog), undefined)
})

test('logExcerpt: skips large structured logs with little repetition', () => {
  const words = Array.from({ length: 300 }, (_, i) => {
    let n = i
    let word = ''
    do {
      word = String.fromCharCode(97 + (n % 26)) + word
      n = Math.floor(n / 26)
    } while (n > 0)
    return word
  })
  const input = words.map((word) => `2026-01-02T03:04:05.000Z INFO processed record ${word}`).join('\n')
  assert.equal(logExcerpt(input), undefined)
})

test('logExcerpt: skips logs that are mostly errors or warnings (high loss)', () => {
  const input = Array.from({ length: 200 }, () => `${TS} ERROR request failed`).join('\n')
  assert.equal(logExcerpt(input), undefined)
})

test('logExcerpt: skips when keeping context would leave too little omitted', () => {
  const lines: string[] = []
  for (let i = 0; i < 42; i++) {
    if (i === 22) {
      lines.push(`${TS} ERROR middle failure`)
      for (let f = 1; f <= 6; f++) lines.push(`    at frame${f} (/repo/src/mid.ts:${f}:2)`)
    } else {
      lines.push(`${TS} INFO repetitive step ${i} done in ${i % 5}ms payload=${'detail-'.repeat(18)}end`)
    }
  }
  const input = lines.join('\n')
  assert.ok(input.length >= 8_000, 'input is large enough to pass the size gate')
  assert.equal(logExcerpt(input), undefined)
})
