/**
 * Read-only session cost statistics for `/acp-prune status`.
 *
 * Actual model usage comes from durable `assistant/message` `usage` records.
 * Host `TokenUsage` buckets are DISJOINT: `inputTokens` is uncached input only,
 * `cacheReadTokens` is cache hits and `cacheWriteTokens` is cache writes, so
 * total prompt input = uncached + cacheRead + cacheWrite and cache misses =
 * uncached + cacheWrite. Missing usage or cache fields stay explicit.
 *
 * Overhead figures are ESTIMATES (kernel `defaultCountTokens`, same estimator
 * the dashboard uses), never provider billing. Reminders are `acp-nudge` echo
 * rows; summaries come from the existing block ledger; repeated reads are tool
 * results whose tool name, arguments and content all match an earlier result
 * that a `compaction/summary` shadowed. Content is only hashed, never exposed.
 *
 * @module dsh-proactive-compaction/cost
 */

import { createHash } from 'node:crypto'
import { defaultCountTokens } from 'acp-kernel'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { extractEventText, sourcePluginOf, toolCallIdOfResultEvent, toolCallsOf } from './messages.ts'
import { rebuildBlockLedger } from './region.ts'

/** Provider-reported usage totals (see module note for the bucket contract). */
export interface SessionUsageStats {
  /** assistant/message events in the log. */
  assistantCalls: number
  /** assistant/message events carrying a usable usage record. */
  calls: number
  /** assistant/message events with absent or unusable usage. */
  missingCalls: number
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** Calls with a reported cache-read bucket. */
  cacheCalls: number
  totalTokens: number
  derivedCalls: number
  /** Prompt minus cache hits on calls with cache-read data. */
  cacheMissTokens: number
  /** Cache hit rate over complete-cache calls; null when no cache data. */
  hitPct: number | null
}

export interface EstimatedTokens {
  count: number
  tokens: number
}

export interface SessionCostStats {
  usage: SessionUsageStats
  nudges: EstimatedTokens
  summaries: EstimatedTokens
  repeatReads: EstimatedTokens
}

interface ToolCallInfo {
  name: string
  args: string
}

interface UsageShape {
  totalTokens?: unknown
  inputTokens?: unknown
  outputTokens?: unknown
  cacheReadTokens?: unknown
  cacheWriteTokens?: unknown
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}

/** Read one provider report for status and the dashboard. A partial input
 * reading can still be plotted, but cannot establish a complete call total. */
export function readTokenUsage(value: unknown) {
  const record = value && typeof value === 'object' ? value as UsageShape : {}
  const input = nonNegativeInt(record.inputTokens)
  const output = nonNegativeInt(record.outputTokens)
  const cacheRead = nonNegativeInt(record.cacheReadTokens)
  const cacheWrite = nonNegativeInt(record.cacheWriteTokens)
  if (input === null || output === null) {
    return { input, output, cacheRead, cacheWrite, total: null, derived: false }
  }
  const total = nonNegativeInt(record.totalTokens)
  const reported = input + output + (cacheRead ?? 0) + (cacheWrite ?? 0)
  const authoritative = total !== null && total >= output + (cacheRead ?? 0)
  return { input, output, cacheRead, cacheWrite, total: authoritative ? total : reported, derived: !authoritative }
}

function eventSeq(event: SessionEvent, fallback: number): number {
  return typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : fallback
}

function paramKeyOf(raw: unknown): string | null {
  if (typeof raw === 'string') return raw.trim().length === 0 ? null : raw
  if (raw === null || raw === undefined) return null
  try {
    const encoded = JSON.stringify(raw)
    return encoded === undefined || encoded === '{}' ? null : encoded
  } catch {
    return null
  }
}

function collectToolCalls(events: readonly SessionEvent[]): Map<string, ToolCallInfo> {
  const calls = new Map<string, ToolCallInfo>()
  for (const event of events) {
    if (event.type !== 'assistant/message') continue
    const content = (event.data as { message?: { content?: unknown } }).message?.content
    for (const call of toolCallsOf(content)) {
      if (typeof call.id !== 'string' || call.id.length === 0) continue
      if (call.name !== 'read' && call.name !== 'read_file') continue
      const args = paramKeyOf(call.arguments)
      if (args === null) continue
      calls.set(call.id, { name: call.name, args })
    }
  }
  return calls
}

function repeatReadStats(events: readonly SessionEvent[]): EstimatedTokens {
  const calls = collectToolCalls(events)
  if (calls.size === 0) return { count: 0, tokens: 0 }
  const compressed = new Set<string>()
  const reads = new Map<number, string>()
  let count = 0
  let tokens = 0
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!
    const seq = eventSeq(event, index)
    if (event.type === 'compaction/summary') {
      const shadowed = (event.data as { shadowedSeqs?: unknown }).shadowedSeqs
      if (Array.isArray(shadowed)) {
        for (const value of shadowed) {
          const key = reads.get(value)
          if (key !== undefined) compressed.add(key)
        }
      }
      continue
    }
    if (event.type !== 'tool/result') continue
    const callId = toolCallIdOfResultEvent(event)
    if (callId === null) continue
    const call = calls.get(callId)
    if (call === undefined) continue
    const text = extractEventText(event)
    if (text.length === 0) continue
    // Same tool + same params + same content: conservative duplicate-read proof.
    const fingerprint = createHash('sha256')
      .update(call.name)
      .update('\0')
      .update(call.args)
      .update('\0')
      .update(text)
      .digest('hex')
    if (compressed.has(fingerprint)) {
      count += 1
      tokens += defaultCountTokens(text)
    }
    reads.set(seq, fingerprint)
  }
  return { count, tokens }
}

/** Aggregate provider usage, nudge echoes, summaries and post-compaction repeat reads. */
export function sessionCostStats(events: readonly SessionEvent[]): SessionCostStats {
  let assistantCalls = 0
  let calls = 0
  let uncachedInputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let cacheCalls = 0
  let cacheMissTokens = 0
  let totalTokens = 0
  let derivedCalls = 0
  const nudges: EstimatedTokens = { count: 0, tokens: 0 }

  for (const event of events) {
    if (event.type === 'assistant/message') {
      assistantCalls += 1
      const { input, output, cacheRead, cacheWrite, total, derived } = readTokenUsage(event.data?.usage)
      if (total === null) continue
      calls += 1
      uncachedInputTokens += input
      outputTokens += output
      totalTokens += total
      if (derived) derivedCalls++
      cacheWriteTokens += cacheWrite ?? 0
      if (cacheRead !== null) {
        cacheCalls += 1
        cacheReadTokens += cacheRead
        cacheMissTokens += total - output - cacheRead
      }
      continue
    }
    if (event.type === 'user/message') {
      const source = (event.data as { source?: { kind?: unknown; plugin?: unknown } }).source
      if (sourcePluginOf(source) !== 'acp-nudge') continue
      nudges.count += 1
      nudges.tokens += defaultCountTokens(extractEventText(event))
    }
  }

  const cachePromptTokens = cacheMissTokens + cacheReadTokens
  const hitPct = cacheCalls > 0 && cachePromptTokens > 0
    ? (cacheReadTokens / cachePromptTokens) * 100
    : null

  const ledger = rebuildBlockLedger(events)
  const summaries: EstimatedTokens = { count: ledger.length, tokens: 0 }
  for (const block of ledger) summaries.tokens += defaultCountTokens(block.summary)

  return {
    usage: {
      assistantCalls,
      calls,
      missingCalls: assistantCalls - calls,
      uncachedInputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      cacheCalls,
      totalTokens,
      derivedCalls,
      cacheMissTokens,
      hitPct,
    },
    nudges,
    summaries,
    repeatReads: repeatReadStats(events),
  }
}

function formatNumber(value: number): string {
  return value.toLocaleString('en-US')
}

function formatPct(value: number | null): string {
  return value === null ? 'n/a' : `${value.toFixed(1)}%`
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`
}

function usageParts(usage: SessionUsageStats): string[] {
  const parts: string[] = []
  const totalInput = usage.totalTokens - usage.outputTokens
  if (usage.cacheCalls === usage.calls && totalInput === usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens) {
    parts.push(
      `input ${formatNumber(totalInput)} = ${formatNumber(usage.uncachedInputTokens)} uncached`
      + ` + ${formatNumber(usage.cacheReadTokens)} cache hit`
      + ` + ${formatNumber(usage.cacheWriteTokens)} cache write`,
    )
    parts.push(`output ${formatNumber(usage.outputTokens)}`)
    parts.push(`cache miss ${formatNumber(usage.uncachedInputTokens + usage.cacheWriteTokens)}`)
    parts.push(`hit ${formatPct(usage.hitPct)}`)
  } else if (usage.cacheCalls === 0) {
    parts.push(`input ${formatNumber(totalInput)}`)
    parts.push(`output ${formatNumber(usage.outputTokens)}`)
    parts.push('cache hit/miss not reported')
  } else {
    parts.push(`input ${formatNumber(totalInput)}`)
    parts.push(`output ${formatNumber(usage.outputTokens)}`)
    parts.push(
      `cache reported on ${usage.cacheCalls}/${usage.calls} calls:`
      + ` hit ${formatNumber(usage.cacheReadTokens)}`
      + ` · miss ${formatNumber(usage.cacheMissTokens)}`
      + ` · hit ${formatPct(usage.hitPct)}` + (usage.cacheCalls < usage.calls ? ' (partial)' : ''),
    )
    if (usage.cacheCalls < usage.calls) parts.push(`cache missing on ${plural(usage.calls - usage.cacheCalls, 'call')}`)
  }
  parts.push(plural(usage.calls, 'call'))
  parts.push(`total ${formatNumber(usage.totalTokens)}` + (usage.derivedCalls ? ` (${usage.derivedCalls} derived from available buckets)` : ''))
  if (usage.missingCalls > 0) {
    parts.push(`usage missing on ${plural(usage.missingCalls, 'assistant call')}`)
  }
  return parts
}

/** Render the two status lines (actual provider usage + estimated overhead). */
export function formatCostLines(stats: SessionCostStats): string[] {
  const usage = stats.usage
  const usageLine = usage.calls === 0
    ? usage.assistantCalls === 0
      ? '  model usage: not reported (no assistant calls yet)'
      : `  model usage: not reported (${plural(usage.assistantCalls, 'assistant call')} without provider usage)`
    : `  model usage (provider-reported): ${usageParts(usage).join(' · ')}`
  const estimatedLine =
    '  estimated overhead (not provider usage, defaultCountTokens):'
    + ` nudges ${stats.nudges.count} ~${formatNumber(stats.nudges.tokens)} tok`
    + ` · summaries ${stats.summaries.count} ~${formatNumber(stats.summaries.tokens)} tok`
    + ` · post-compaction repeat reads ${stats.repeatReads.count} ~${formatNumber(stats.repeatReads.tokens)} tok`
  return [usageLine, estimatedLine]
}
