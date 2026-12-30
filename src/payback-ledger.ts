import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { isLandedModelCompression } from './batch-policy.ts'
import { acpLedgerEvidence } from './block-ledger.ts'
import { hostPriceEvent } from './host-tokens.ts'
import { rates, requestUsd, sameRoute, sampleOf, type PaybackStamp, type Route } from './payback.ts'

const maintenance = new Set(['compress', 'acp_status', 'decompress', 'search_context'])

function operation(e: SessionEvent) {
  if (e.type === 'tool/call') return e.data.name === 'run_code' ? undefined : e.data.name
  const row = e as { type: string; data?: { name?: unknown } }
  if (row.type === 'tool/ptc-dispatch-start' && typeof row.data?.name === 'string') return row.data.name
}

function batch(seq: number, route: Route, plan: PaybackStamp | undefined) {
  return { seq, ...route, plan, blocks: 0, reclaimed: 0, recoveryCalls: 0, observed: 0,
    before: null as ReturnType<typeof sampleOf>, after: null as ReturnType<typeof sampleOf>,
    dedicated: null as boolean | null, requestUsd: null as number | null,
    directUsd: null as number | null, rebuildTokens: null as number | null,
    rebuildUsd: null as number | null, readBenefitUsd: 0, netUsd: null as number | null,
    end: 'open' as 'open' | 'cut' | 'route' | 'missing' | 'limit' | 'ambiguous' }
}
type Batch = ReturnType<typeof batch>

// Non-overlapping windows: one model response, one cost allocation, even if
// it made multiple calls. Only committed replacements enter the ledger.
export function paybackLedger(events: readonly SessionEvent[]) {
  const rows: Batch[] = []
  let active: Batch | undefined
  let response = -1
  let calls: string[] = []
  function close(reason: Batch['end']) {
    if (active) active.end = reason
    active = undefined
  }
  for (const [i, event] of events.entries()) {
    const name = operation(event)
    if (name) {
      calls.push(name)
      if (active && (name === 'search_context' || name === 'decompress')) active.recoveryCalls++
    }
    if (event.type === 'compaction/summary') {
      if (!isLandedModelCompression(events, i)) { close('cut'); continue }
      const { provider, model, shadowedTokenCount } = event.data
      const plan = acpLedgerEvidence(event.data)?.payback
      const prior = events[response]
      if (!active || active.seq !== prior?.seq) {
        close('cut')
        active = batch(prior?.seq ?? event.seq, { provider, model }, plan)
        if (prior?.type === 'assistant/message' && sameRoute(active, prior.data.message?.source)) {
          active.before = sampleOf(prior.data.usage)
        }
        rows.push(active)
      } else if (plan) {
        // More than one independently planned call in the same response.
        active.plan = undefined
      }
      active.blocks++
      const replaced = hostPriceEvent(events[i + 1]!)
      if (!Number.isSafeInteger(shadowedTokenCount) || shadowedTokenCount <= 0 || !replaced) {
        close('ambiguous'); continue
      }
      active.reclaimed += shadowedTokenCount - replaced
      continue
    }
    if (event.type !== 'assistant/message') continue
    response = i
    const dispatched = calls
    calls = []
    if (!active) continue
    const row = active
    const plan = row.plan
    const before = row.before
    const after = sampleOf(event.data.usage)
    if (!sameRoute(row, event.data.message?.source)) { close('route'); continue }
    if (!row.observed) {
      row.after = after
      row.dedicated = dispatched.length ? dispatched.every(call => maintenance.has(call)) : null
      if (before?.read != null) row.requestUsd = requestUsd(row, before)
    }
    if (!plan?.card || !before || before.read == null || !after || after.read == null || row.dedicated == null) {
      close('missing'); continue
    }
    if (row.reclaimed !== plan.net) { close('ambiguous'); continue }
    const priorRates = rates(row, before.tokens)
    const r = rates(row, after.tokens)
    if (!r || !priorRates) { close('missing'); continue }
    const net = row.reclaimed - plan.reminder
    if (!row.observed) {
      // Mixed steps pay for estimated summary output, capped by actual output.
      const generated = row.dedicated ? before.output : Math.min(plan.summary, before.output)
      const overhead = row.dedicated ? Math.max(0, before.tokens - plan.reminder) * priorRates.read : 0
      row.directUsd = (generated * priorRates.output + overhead + plan.reminder * priorRates.input) / 1e6
      const fresh = Math.max(0, after.tokens - before.tokens + row.reclaimed)
      row.rebuildTokens = Math.max(0, Math.min(after.cold - fresh, plan.suffix - row.reclaimed))
      row.rebuildUsd = row.rebuildTokens * (r.input - r.read) / 1e6
      row.netUsd = -row.directUsd - row.rebuildUsd
    }
    // Do not guess the counterfactual after a possible native reset.
    if (after.tokens + net >= Math.min(plan.limit, plan.native ?? plan.limit)) {
      close('limit'); continue
    }
    row.observed++
    row.readBenefitUsd += net * r.read / 1e6
    row.netUsd = row.readBenefitUsd - row.directUsd! - row.rebuildUsd!
  }
  return rows
}

export function paybackStats(rows: readonly Batch[]) {
  const known = rows.filter(r => r.netUsd !== null)
  return { batches: rows.length, measured: known.length, recovered: known.filter(r => r.netUsd! >= 0).length,
    localUsd: known.length ? known.reduce((sum, r) => sum + r.netUsd!, 0) : null,
    lastBreakEven: rows.at(-1)?.plan?.estimate?.breakEven ?? null }
}

export function paybackLine(events: readonly SessionEvent[]) {
  const s = paybackStats(paybackLedger(events))
  if (!s.batches) return []
  const value = s.localUsd === null ? 'unknown' : `USD ${s.localUsd.toFixed(4)}`
  return [`  ACP local payback estimate (not a bill): ${value}; ${s.recovered}/${s.measured} recovered; `
    + `${s.batches - s.measured} unknown; last forecast ${s.lastBreakEven ?? 'unknown'} requests`]
}
