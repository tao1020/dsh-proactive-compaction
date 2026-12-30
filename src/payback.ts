import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { defaultCountTokens, type Config } from 'acp-kernel'
import { extractEventText, sourcePluginOf } from './messages.ts'
import { readTokenUsage } from './cost.ts'
import { hostPriceEvent } from './host-tokens.ts'
import { eventAtOf } from './session-events.ts'
import { RATE_CARD } from './block-ledger.ts'

export type Route = { provider: string; model: string }
const LONG = 272_000

// Standard API equivalent, USD per million tokens. Not subscription debits.
// https://developers.openai.com/api/docs/models/gpt-6.3-astra
// https://developers.openai.com/api/docs/models/gpt-6.1-terra
export function rates(route: Route, tokens: number) {
  if (route.provider !== 'openai-codex' && route.provider !== 'openai') return null
  const base = route.model === 'gpt-6.3-astra' ? 8 : route.model === 'gpt-6.1-terra' ? 1 : 0
  if (!base) return null
  const input = base * (tokens > LONG ? 2 : 1)
  return { input, read: input / 20, write: input * 1.25, output: base * 5 * (tokens > LONG ? 1.5 : 1) }
}

export function sampleOf(value: unknown) {
  if (typeof value !== 'object' || !value) return null
  const raw = value as Record<string, unknown>
  for (const key of ['totalTokens', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
    const n = raw[key]
    if (n != null && (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)) return null
  }
  const u = readTokenUsage(value)
  if (u.derived && raw.totalTokens != null) return null
  if (u.total === null || u.output === null || u.input === null) return null
  const tokens = u.total - u.output
  const write = u.cacheWrite ?? 0
  const cold = tokens - (u.cacheRead ?? 0) - write
  if (tokens <= 0 || cold < 0 || (u.input !== cold && u.input !== tokens)) return null
  return { tokens, cold, write, read: u.cacheRead, output: u.output }
}

export type Sample = NonNullable<ReturnType<typeof sampleOf>>
export function requestUsd(route: Route, s: Sample) {
  const r = rates(route, s.tokens)
  return r && (s.cold * r.input + (s.read ?? 0) * r.read + s.write * r.write + s.output * r.output) / 1e6
}

export function sameRoute(route: Route, source?: { provider?: unknown; model?: unknown }) {
  return !!source && !!route.model && !!route.provider && route.model === source.model && route.provider === source.provider
}

// Positions, not log seq order: a replacement checkpoint may have a larger
// seq than every following row. Include protected gaps and the live tail.
export function surfaceCosts(session: Session, media?: (seq: number) => number) {
  const suffix = new Map<number, number>()
  let total = 0
  const nodes = session.surface.nodes
  for (let i = nodes.length - 1; i >= 0; i--) {
    const seq = nodes[i]!
    const event = eventAtOf(session, seq)
    if (event) total += hostPriceEvent(event) + (media?.(seq) ?? 0)
    suffix.set(seq, total)
  }
  return suffix
}

export interface Market {
  route: Route
  tokens: number
  limit: number
  native: number | null
  hit: number | null
  horizon: number
  growth: number
  nativeUsd: number | null
}

// Bound lookback and forward exposure. A long-running agent earns a longer
// horizon; a fresh turn, switch or cut cannot borrow another route’s history.
export function marketFor(events: readonly SessionEvent[], route: Route, tokens: number, limit: number, native?: number): Market {
  let count = 0, cached = 0, reported = 0, growth = 0, newer = 0
  let nativeUsd: number | null = null
  let collecting = true
  for (let i = events.length - 1; i >= Math.max(0, events.length - 1024); i--) {
    const e = events[i]!
    if (e.type === 'compaction/summary') {
      if (e.data.usage) {
        if (!sameRoute(route, e.data)) break
        const sample = sampleOf(e.data.usage)
        if (sample?.read != null) nativeUsd = requestUsd(route, sample)
        break
      }
      newer = 0
    }
    if (e.type === 'turn/start') collecting = false
    if (e.type !== 'assistant/message' || !collecting || count >= 32) continue
    if (!sameRoute(route, e.data.message?.source)) break
    const s = sampleOf(e.data.usage)
    if (!s || s.read == null) break
    cached += s.read
    reported += s.tokens
    if (newer) growth += Math.max(0, newer - s.tokens)
    newer = s.tokens
    count++
  }
  growth = Math.max(1024, Math.ceil(growth / Math.max(1, count - 1)))
  const room = Math.min(limit, native ?? limit) - tokens
  const horizon = Math.min(count, Math.max(0, Math.floor(room / growth)))
  return { route, tokens, limit, native: native ?? null, hit: reported ? cached / reported : null, horizon, growth, nativeUsd }
}

export interface Offer { net: number; summary: number; suffix: number; reminder: number }

export function forecast(m: Market, offer: Offer) {
  const { tokens, limit, native, horizon, growth, hit } = m
  const { net, summary, suffix, reminder } = offer
  const r = rates(m.route, tokens)
  const line = Math.min(limit, native ?? limit)
  const safety = line - tokens <= Math.min(line * 0.04, Math.max(2048, growth * 2))
  const retained = Math.max(0, net - reminder)
  if (!r || hit === null || retained <= 0) {
    return { safety, accept: safety, estimate: null }
  }
  // Charge the surviving changed suffix once, not the removed text. Reserve
  // one cached management request plus full-price first injection.
  const rebuildTokens = Math.round(Math.max(0, Math.min(tokens, suffix) - net) * hit)
  const rebuild = rebuildTokens * (r.input - r.read) / 1e6
  const generation = summary * r.output / 1e6
  const management = (tokens * r.read + reminder * r.input) / 1e6
  const cost = generation + management + rebuild
  const perRequest = retained * rates(m.route, Math.max(0, tokens - retained))!.read / 1e6
  // Count at most ONE price cliff before a native cut. Do not extrapolate
  // the higher rate over the whole horizon or assume a native reset cost.
  const next = tokens + growth
  const premium = horizon && next > LONG && next - retained <= LONG && next < line
    ? next * (rates(m.route, next)!.read - rates(m.route, next - retained)!.read) / 1e6 : 0
  const nativeCredit = native && native <= limit && next < native && tokens + horizon * growth >= native - growth
    ? (m.nativeUsd ?? 0) * Math.min(0.5, retained / native) : 0
  const benefit = horizon * perRequest + premium + nativeCredit
  const margin = benefit - cost * 1.25 // uncertainty and recovery reserve, not a measured fee
  const estimate = { generation, management, rebuild, rebuildTokens, perRequest, premium, nativeCredit,
    margin, breakEven: Math.ceil(cost / perRequest) }
  return { safety, accept: safety || margin > 0, estimate }
}

export function stampFor(m: Market, offer: Offer, config: Config, emergency: boolean) {
  const { minContextLimitPct: min, maxContextLimitPct: strong, emergencyThresholdPct: urgent } = config.nudge
  const { route, ...observations } = m
  const result = forecast(m, offer)
  return { strategy: 'payback-v1' as const, card: rates(route, m.tokens) ? RATE_CARD : null,
    ...observations, ...offer, min, strong, urgent, emergency, ...result }
}
export type PaybackStamp = ReturnType<typeof stampFor>

// Only count the reminder injected for this response. Never attribute old
// user rows or prior-turn instructions to an independent compression.
export function lastReminderTokens(events: readonly SessionEvent[]) {
  let responses = 0
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!
    if (e.type === 'turn/start' || (e.type === 'assistant/message' && ++responses > 1)) break
    if (responses === 1 && e.type === 'user/message' && sourcePluginOf(e.data.source) === 'acp-nudge') {
      return defaultCountTokens(extractEventText(e))
    }
  }
  return 0
}

// Score every disjoint window of up to six kernel rows, including short
// windows. A huge stale prefix should not drown out a profitable late row.
export function paybackBatch<T extends { net: number; summary: number; suffix: number; from: number; to: number }>(
  rows: readonly T[], market: Market, minimum: number, reminder: number,
): T[] {
  let best: T[] = []
  let score = -Infinity
  for (let i = 0; i < rows.length; i++) {
    let net = 0, summary = 0
    const suffix = rows[i]!.suffix
    for (let j = i; j < Math.min(rows.length, i + 6); j++) {
      const row = rows[j]!
      if (j > i && rows[j - 1]!.to >= row.from) break
      net += row.net
      summary += row.summary
      if (net < minimum) continue
      const { safety, accept, estimate } = forecast(market, { net, summary, suffix, reminder })
      if (!accept) continue
      // At the safety line prefer headroom, with a bias against long rewrites.
      const rank = safety ? net - Math.max(0, suffix - net) * 0.1 : estimate!.margin
      if (rank >= score) { best = rows.slice(i, j + 1); score = rank }
    }
  }
  return best
}
