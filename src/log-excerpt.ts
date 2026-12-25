/**
 * Pure excerpting for oversized, repetitive, structured build/test logs.
 *
 * The caller owns the original text (and any recovery path); this function
 * only decides whether a bounded excerpt is worth returning. It performs no
 * IO and returns `undefined` when the input is not a log, when too much of the
 * signal would be lost, or when the saving would be too small.
 */

const MIN_INPUT_CHARS = 8_000
const MIN_NON_EMPTY_LINES = 40
const HEAD_LINES = 8
const TAIL_LINES = 12
const CONTEXT_BEFORE = 2
const CONTEXT_AFTER = 5
const MAX_STACK_AFTER = 12
const MIN_STRUCTURED_RATIO = 0.55
const MIN_REPEATED_RATIO = 0.3
const MAX_KEPT_LINE_RATIO = 0.5
const MAX_OUTPUT_RATIO = 0.65
const MIN_SAVED_CHARS = 2_000
const MAX_OUTPUT_CHARS = 32_000

function stripAnsi(line: string): string {
  return line.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

const STRUCTURED_LINE_PATTERNS: readonly RegExp[] = [
  // ISO-8601 or clock timestamp leading a record.
  /^\[?(?:\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?)\]?(?:\s|$)/,
  // Severity levels as a leading token or bracketed tag.
  /^(?:TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|CRITICAL)\b(?:\s*[:|\-\]]|\s|$)/,
  /^\[(?:TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|CRITICAL)\]/,
  // Bracketed module/tool prefix, e.g. `[vite] ...` or `[worker-1] ...`.
  /^\[[A-Za-z][\w .:/-]{0,40}\]\s/,
  // Test runner rows, icons, TAP and go test markers.
  /^(?:PASS|FAIL|SKIP|XFAIL|XPASS|PASSED|FAILED|SKIPPED)\b/,
  /^[✔✓✗✕✖×✘❌●○▪▸▶›»⚠ℹ]\s*/,
  /^(?:ok|not ok)\s+\d+\b/,
  /^--- (?:PASS|FAIL|SKIP)\b/,
  /^=== (?:RUN|PAUSE|CONT|NAME)\b/,
  /^#\s*(?:Subtest:|(?:tests?|pass|fail|cancelled|skipped|todo|duration_ms|ok|not ok)\b)/,
  /^(?:Tests?|Test Suites?|Snapshots?|Time|Duration|Total|Ran \d+ tests?)\s*:/,
  /^Ran (?:all )?test suites\b/,
  /^\d+ (?:passing|failing|pending)\b/,
  /^TAP version \d+\b/,
  /^\d+\.\.\d+$/,
  /^\S+::\S+\s+(?:PASSED|FAILED|SKIPPED|ERROR|XFAIL|XPASS)\b/,
  /^\S+\s+(?:PASSED|FAILED|SKIPPED)\s+\[\s*\d+%\]/,
  /^ℹ\s/,
  // Command echoes and package-manager output.
  /^(?:>|\$)\s+\S/,
  /^(?:npm|yarn|pnpm)\s+(?:ERR!|WARN\b|warn\b|info\b|error\b|notice\b)/i,
  /^npm ERR!/,
  // Compiler/linter diagnostics and locations.
  /^(?:error|warning|fatal)\b(?:\s*\[[A-Z]?\d+\])?\s*[:：]/i,
  /^(?:info|warn|debug|trace)\s*[:：]/i,
  /\berror\s+TS\d+\b/,
  /\berror\[[A-Z]?\d+\],?/,
  /^\s*-->\s+\S+:\d+(?::\d+)?/,
  /^\s*\d+\s*\|\s/,
  /^\s*\|\s*[\^~-]+/,
  /^(?:note|help|info):\s/,
  /\b[\w./@-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|kts?|c|cc|cpp|h|hpp|rb|php|cs|swift|scala|vue|svelte|json|ya?ml|toml|css|scss|less|md|sh|sql|proto|dart|lua|ex|exs)\b(?:\(\d+(?:,\s*\d+)?\)|:\d+(?::\d+)?)/i,
  // Stack frames and traceback headers.
  /^\s*at\s+.+(?::\d+(?::\d+)?\)?|\(native\)|\(node:[\w-]+:\d+:\d+\)|\(<anonymous>\))/,
  /^\s*File ".+", line \d+/,
  /^(?:Traceback \(most recent call last\)|Caused by:)/,
  /^(?:goroutine \d+ |panic: )/,
  // Build/bundler/package-manager progress lines.
  /^(?:Compiling|Checking|Finished|Building|Bundled?|Bundling|Generated?|Generating|Collecting|Collected|Downloading|Downloaded|Installing|Installed|Resolving|Resolved|Fetching|Fetched|Linking|Linked|Running|Executing|Transforming|Rendered|Rendering|Computing|Caching|Cached|Updating|Locking|Adding|Removing|Extracting|Verifying|Copying|Creating|Staging|Pushing|Pulling)\b/,
  /^(?:vite|webpack|rollup|esbuild|parcel|turbo|next|nuxt|remix|sveltekit)\b.*\b(?:build|building|compiled|version|v\d)/i,
  /^building for production\b/i,
  /^asset\s+\S+\b/,
  /^\s*[\d.,]+\s+modules?\b/,
  /^\S+\s+[\d.,]+\s*(?:B|kB|KB|MB|GB|KiB|MiB|GiB|bytes?)\b/,
  /^[=─━-]{6,}$/,
  /^\s*(?:All files|\S+)\s*\|\s*[\d.]+\s*\|/,
  // Pipeline/container build prefixes.
  /^#\d+\s/,
  /^\[\d+\/\d+\]\s/,
  /^\[(?:\+|-)\]\s/,
  /^##\[(?:group|endgroup|error|warning|debug|command|notice)\]/,
  // Go tool and pytest collection output.
  /^go:\s/,
  /^(?:ok|FAIL|\?)\s+\S+\s+(?:\[no test files\]|[\d.]+s|\[build failed\])/,
  /^collected \d+ items?\b/,
  /^\s*\d+\)\s+\S/,
]

const IMPORTANT_LINE_PATTERNS: readonly RegExp[] = [
  /^(?:\[?(?:ERROR|FATAL|CRITICAL|PANIC|WARN|WARNING)\]?\b)/,
  /^(?:\S+\s+){1,3}(?:ERROR|FATAL|CRITICAL|PANIC|WARN|WARNING)\b/,
  /\[(?:ERROR|FATAL|CRITICAL|PANIC|WARN|WARNING)\]/,
  /\b(?:FAILED|FAILURE|FAIL|PANICKED)\b/,
  /^not ok\s+\d+\b/i,
  /^(?:error|warning|fatal|panic)\b(?:\s*\[[A-Z]?\d+\])?\s*[:：]/i,
  /\berror\s+TS\d+\b/,
  /\berror(?:\[[A-Z]?\d+\])?\s*[:：]/,
  /\bwarning(?:\[[A-Z]?\d+\])?\s*[:：]/,
  /\b(?:[A-Z][A-Za-z0-9_]*)?(?:Error|Exception)\b\s*[:：]/,
  /^(?:Uncaught|Unhandled|Traceback \(most recent call last\)|Caused by:|Segmentation fault|core dumped)/i,
  /\b(?:AssertionError|panicked at|panicked:)\b/,
  /^(?:npm ERR!|ERR!)/,
  /^(?:✗|✕|✖|×|✘|❌|●|⚠)\s*/,
  /^\d+\)\s+\S/,
  /^#\s*(?:fail|not ok)\b/i,
  /^--- FAIL\b/,
  /^FAIL\b/,
  /^Failed\b/,
]

const TEMPLATE_SHAPES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:--- (?:PASS|FAIL|SKIP)|=== (?:RUN|PAUSE|CONT|NAME))\b/, '<test-marker>'],
  [/^(?:ok|not ok)\s+\d+\b/, '<test-result>'],
  [/^(?:PASS|FAIL|SKIP|XFAIL|XPASS|PASSED|FAILED|SKIPPED)\b/, '<test-result>'],
  [/^\S+::\S+\s+(?:PASSED|FAILED|SKIPPED|ERROR|XFAIL|XPASS)\b/, '<test-row>'],
  [/^[✔✓✗✕✖×✘❌●○▪▸▶›»⚠ℹ]\s*/, '<test-row>'],
  [/^\[\d+\/\d+\]\s/, '<progress-row>'],
  [/^#\d+\s/, '<step-row>'],
  [
    /^(?:Compiling|Checking|Downloading|Downloaded|Building|Bundled?|Bundling|Generated?|Generating|Collecting|Collected|Installing|Installed|Resolving|Resolved|Fetching|Fetched|Linking|Linked|Running|Executing|Transforming|Rendered|Rendering|Computing|Caching|Cached|Updating|Locking|Extracting|Verifying|Copying|Creating|Staging|Pushing|Pulling)\b/,
    '<build-step>',
  ],
  [/^\S+\s+[\d.,]+\s*(?:B|kB|KB|MB|GB|KiB|MiB|GiB|bytes?)\b/, '<size-row>'],
  [/^[=─━-]{6,}$/, '<separator>'],
]

function isStructuredLogLine(clean: string): boolean {
  return STRUCTURED_LINE_PATTERNS.some((pattern) => pattern.test(clean))
}

function isImportantLine(clean: string): boolean {
  return IMPORTANT_LINE_PATTERNS.some((pattern) => pattern.test(clean))
}

function isStackOrContinuation(line: string): boolean {
  const stripped = stripAnsi(line)
  const trimmed = stripped.trim()
  if (!trimmed) return false
  return (
    /^(?:at\s+\S|Caused by:|File ".+", line \d+|goroutine \d+|Traceback \(most recent call last\))/.test(trimmed) ||
    /^(?:note|help|info):\s/.test(trimmed) ||
    /^-->/.test(trimmed) ||
    /^\d+\s*\|/.test(trimmed) ||
    /^\|/.test(trimmed) ||
    /^[~^]+$/.test(trimmed) ||
    /^\.\.\. \d+ (?:more|lines?)\b/.test(trimmed) ||
    /^\s{2,}\S/.test(stripped)
  )
}

function templateOf(raw: string): string {
  const clean = stripAnsi(raw).trim()
  for (const [pattern, shape] of TEMPLATE_SHAPES) {
    if (pattern.test(clean)) return shape
  }
  return clean
    .replace(/\b\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, '<ts>')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\b/g, '<ts>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<hex>')
    .replace(/(?<![A-Za-z0-9_])\d+(?:\.\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
}

export function logExcerpt(text: string): string | undefined {
  if (text.length < MIN_INPUT_CHARS || text.length > 2_000_000) return undefined

  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r\n|\n|\r/)
  let trailingEol = false
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
    trailingEol = true
  }
  // Skip minified assets and pathological records before running line classifiers.
  if (lines.length < MIN_NON_EMPTY_LINES || lines.length > 50_000 || lines.some(line => line.length > 4096)) return undefined

  let nonEmptyCount = 0
  let structuredCount = 0
  const templateCounts = new Map<string, number>()
  const importantIndices: number[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const clean = stripAnsi(line).trim()
    if (!clean) continue
    nonEmptyCount++
    if (isStructuredLogLine(clean)) structuredCount++
    const template = templateOf(line)
    templateCounts.set(template, (templateCounts.get(template) ?? 0) + 1)
    if (isImportantLine(clean)) importantIndices.push(i)
  }

  if (nonEmptyCount < MIN_NON_EMPTY_LINES) return undefined
  if (structuredCount / nonEmptyCount < MIN_STRUCTURED_RATIO) return undefined

  let repeatedCount = 0
  for (const count of templateCounts.values()) {
    if (count >= 2) repeatedCount += count
  }
  if (repeatedCount / nonEmptyCount < MIN_REPEATED_RATIO) return undefined

  const selected = new Set<number>()
  const select = (index: number): void => {
    if (index >= 0 && index < lines.length) selected.add(index)
  }

  const headEnd = Math.min(HEAD_LINES, lines.length)
  for (let i = 0; i < headEnd; i++) select(i)
  const tailStart = Math.max(0, lines.length - TAIL_LINES)
  for (let i = tailStart; i < lines.length; i++) select(i)

  for (const index of importantIndices) {
    const beforeStart = Math.max(0, index - CONTEXT_BEFORE)
    const afterEnd = Math.min(lines.length - 1, index + CONTEXT_AFTER)
    for (let i = beforeStart; i <= afterEnd; i++) select(i)
    let cursor = afterEnd + 1
    const hardEnd = Math.min(lines.length - 1, index + MAX_STACK_AFTER)
    while (cursor <= hardEnd && isStackOrContinuation(lines[cursor] ?? '')) {
      select(cursor)
      cursor++
    }
  }

  if (selected.size >= lines.length) return undefined
  if (selected.size / lines.length > MAX_KEPT_LINE_RATIO) return undefined

  const out: string[] = []
  let omittedLines = 0
  let i = 0
  while (i < lines.length) {
    if (selected.has(i)) {
      out.push(lines[i] ?? '')
      i++
      continue
    }
    let j = i
    let omittedChars = 0
    while (j < lines.length && !selected.has(j)) {
      omittedChars += (lines[j] ?? '').length
      if (j < lines.length - 1) omittedChars += eol.length
      j++
    }
    omittedLines += j - i
    out.push(`[... ${j - i} lines (${omittedChars} chars) omitted ...]`)
    i = j
  }

  if (omittedLines === 0) return undefined
  const output = out.join(eol) + (trailingEol ? eol : '')
  if (output.length >= text.length) return undefined
  if (output.length > MAX_OUTPUT_CHARS) return undefined
  if (output.length > text.length * MAX_OUTPUT_RATIO) return undefined
  if (text.length - output.length < MIN_SAVED_CHARS) return undefined
  return output
}
