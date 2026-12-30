/**
 * M4 — ACP nudge: the kernel's compression recommendation, rendered as an
 * injected user message with a seq-based compressible-range table (D1:
 * "seq is the ref" — DSH has no in-memory message rewrite hook, so the model
 * targets ranges by surface seq rather than by <acp> tags).
 * @module dsh-proactive-compaction/nudge
 */

import {
  COMPRESS_PHILOSOPHY,
  HOW_TO_COMPRESS_RULES,
  TIER2_DISTILL_RULES,
  TIER3_CONDENSE_RULES,
  defaultCountTokens,
  renderNudgeText,
  type CompressionCore,
  type CompressionState,
  type ContextBreakdown,
  type CoreMessage,
  type NudgeDecision,
} from 'acp-kernel'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AcpStateStore } from './state.ts'
import { forecast, marketFor, paybackBatch, rates, surfaceCosts, type Route } from './payback.ts'
import { routeFor } from './window.ts'
import { activeCodeSeqs } from './active-code.ts'
import { allLogMessages, extractEventText, isCheckpointNode, sourcePluginOf, surfaceCoreMessages, surfaceEventsOf, withSummaryFramePrefix } from './messages.ts'
import {
  buildCompressibleSeqRanges,
  findOpenTurn,
  refOfSeq,
  shadowedSeqsOf,
  summarySeqOfKernelBlock,
  surfaceSummary,
  type KernelRangeView,
  type MediaPriceOf,
  type SeqCompressibleRange,
} from './region.ts'
import { estimateHostMessage, mediaPriceViaMeter, shadowedHostTokens } from './host-tokens.ts'
import { inBatchCooldown, isLandedModelCompression, type ModelBatchPolicy } from './batch-policy.ts'
import { eventAtOf, sessionEventsOf } from './session-events.ts'
import { kernelConfigFor, type KernelConfigInput } from './config.ts'
import { DEFAULT_RESOLVED, renderTemplate, type ResolvedPrompts } from './prompts.ts'

/**
 * Guidance (COMPRESS_PHILOSOPHY / HOW_TO_COMPRESS_RULES / TIER2_DISTILL_RULES /
 * TIER3_CONDENSE_RULES) stays in full nudges. The former B6 "slim nudge"
 * step stripped these four blocks out to save ~6 KB per nudge, on the premise
 * that they already live in the system prompt. Long-session evidence disproved
 * that premise: the system prompt is a fixed prefix injected once, so a flash
 * model stops honoring T2/T3 escalation after a few hundred steps. The nudge is
 * the only channel that fires exactly when a compression decision is needed,
 * so its guidance must be present. Restored in 0.5.2 (see CHANGELOG).
 */

/** Kernel inputs the nudge path shares with the compress tool. */
export interface NudgeEnvironment extends KernelConfigInput {
  readonly route?: Route
  readonly forceNormal?: boolean
  readonly modelBatch?: ModelBatchPolicy
  readonly kernel: CompressionCore
  readonly store: AcpStateStore
  /** Resolved prompt templates (optional: falls back to DEFAULT_RESOLVED). */
  readonly prompts?: ResolvedPrompts
}

export interface NudgeOutcome {
  readonly message: UserMessage
  readonly emergency: boolean
}

/**
 * Resolve the best available token count for ACP pressure decisions.
 *
 * Priority chain:
 * 1. `sessionProjections.contextPressure.projectedTokens` — matches the UI's
 *    context-occupancy display (includes fixed overhead: system prompt, tool
 *    definitions, AGENTS.md, etc.). Provider-anchored; reacts to compaction.
 * 2. `tokenMeter.measure(session).surfaceTokens` — heuristic surface-only
 *    estimate (pure conversation messages, no fixed overhead). Falls back
 *    when sessionProjections is unavailable or has no provider anchor yet.
 * 3. `defaultCountTokens` character heuristic — last resort for tests and
 *    minimal hosts that lack the token-meter service.
 */
export function resolveTokenCount(agent: Agent, coreMessages: CoreMessage[]): number {
  // 1. Prefer sessionProjections.contextPressure.projectedTokens (matches UI).
  const projections = agent.ctx?.get?.('sessionProjections') as
    | { snapshot?: (session: unknown) => { values?: { contextPressure?: { projectedTokens?: number } } } }
    | undefined
  const projected = projections?.snapshot?.(agent.session)?.values?.contextPressure?.projectedTokens
  if (typeof projected === 'number' && projected > 0) return projected

  // 2. Fallback to tokenMeter surfaceTokens (heuristic, no fixed overhead).
  const meter = agent.ctx?.get?.('tokenMeter') as
    | { measure?: (session: unknown) => { surfaceTokens?: number } }
    | undefined
  const surface = meter?.measure?.(agent.session)?.surfaceTokens
  if (typeof surface === 'number' && surface > 0) return surface

  // 3. Last resort: character heuristic.
  return coreMessages.reduce((sum, message) => sum + defaultCountTokens(message.text ?? ''), 0)
}

/**
 * The kernel's decision and live state in the shape the range table needs.
 *
 * The kernel owns the compressible geometry (`nudge.compressibleRanges`); the
 * ref map turns a kernel ref back into a surface seq. Both objects come from
 * the SAME turn — the map must be the one `processTurn` just returned, never a
 * rehydrated store state, or the refs point at ids this surface does not have.
 */
function kernelRangeViewOf(nudge: NudgeDecision, state: CompressionState): KernelRangeView {
  return { ranges: nudge.compressibleRanges ?? [], refs: state.messageRefs }
}

/**
 * Range-row suffix naming the image/file blocks a span carries, so the model
 * does not read "~0 tokens" as "nothing to reclaim" for a picture-heavy span
 * (issue #117). Counts, not prices: the price sits in the token column.
 */
function mediaSuffixOf(range: SeqCompressibleRange): string {
  if (range.images === 0 && range.files === 0) return ''
  const parts: string[] = []
  if (range.images > 0) parts.push(`+${range.images} image${range.images === 1 ? '' : 's'}`)
  if (range.files > 0) parts.push(`+${range.files} file${range.files === 1 ? '' : 's'}`)
  // ` | ` is the separator the same row already uses for the tool/text share
  // column (`[tool X% | text Y%]`) and the one AGENTS.md rule 19 documents; a
  // comma inside the bracket reads as prose.
  return ` [${parts.join(' | ')}]`
}

/**
 * TASK-10 范围行成分标注：这一行里有多少条是**用户本人说的**。
 *
 * 取的是来源标签（user-turn / user-material），不是按 `role === 'user'` 数 ——
 * 后者会把 AGENTS.md、技能目录、运行时上下文快照全数成"用户发言"（全机实测
 * 92.9% 是注入行），标出来反而误导。
 *
 * AC-10.3：**取不到就留空**，不编造。0 条、NaN、字段缺失一律返回空串。
 */
function compositionSuffixOf(range: SeqCompressibleRange): string {
  const turns = range.userTurns
  if (typeof turns !== 'number' || !Number.isFinite(turns) || turns <= 0) return ''
  return ` | user ${turns}`
}

/**
 * 建议 1：范围行的来源身份后缀。让模型区分真人发言 / 宿主帧 / 运行时快照 ——
 * 后者压掉也会在下一轮被重新注入，不该当作"省空间"的目标。取不到就留空。
 */
function sourceSuffixOf(range: SeqCompressibleRange): string {
  const source = range.source
  if (typeof source !== 'string' || source.length === 0) return ''
  return ` | src:${source}`
}

/**
 * Lazy per-seq media price. The FIRST lookup triggers one meter measurement, so
 * the range walk only asks about seqs that really carry an attachment — a
 * media-free session never pays for the measurement (issue #117, issue #110).
 * Exported for the context-overflow recovery path, which ranks ranges with the
 * same vocabulary as the nudge table.
 */
export function meterMediaPriceResolver(
  agent: Agent,
  session: import('@deepseek-ai/dsh-session').Session,
): MediaPriceOf {
  let prices: ReadonlyMap<number, number> | null = null
  return (seq: number) => {
    if (prices === null) prices = mediaPriceViaMeter(session, agent.ctx)
    return prices.get(seq) ?? 0
  }
}

/**
 * Render the compressible-range table as seq refs for the model.
 *
 * The spans are the kernel's own (`compressibleRanges`, translated to surface
 * seqs) with the host guards applied on top — see buildCompressibleSeqRanges.
 * This function used to self-compute them from the surface as a labeled
 * `UPSTREAM:` workaround for kernel ref-map drift; that drift is fixed upstream
 * (acp-kernel #207) and the workaround is gone (rule 11).
 */
export function rangeTable(
  session: import('@deepseek-ai/dsh-session').Session,
  kernelView: KernelRangeView,
  prompts: ResolvedPrompts = DEFAULT_RESOLVED,
  mediaPriceOf?: MediaPriceOf,
): string {
  const ranges = buildCompressibleSeqRanges(
    session,
    kernelView,
    mediaPriceOf === undefined ? {} : { mediaPriceOf },
  ).slice(0, 6)
  return renderRanges(session, kernelView, prompts, ranges)
}

function renderRanges(
  session: Agent['session'], kernelView: KernelRangeView, prompts: ResolvedPrompts,
  ranges: readonly SeqCompressibleRange[],
  budgets?: readonly number[],
): string {
  // 零范围:给出中性陈述(2026-12-06)。旧行为是整块省略 return '',
  // 结果 nudge 只剩 "Compress with:" 没有范围上下文,模型无从判断是否有料可压。
  // 这里只陈述事实、不引导行为(用户选定"中性陈述"语气)。
  if (ranges.length === 0) return '\nNo compressible ranges to recommend on the current surface; no ranges are offered this time.'
  const lines = ranges.map((range, index) =>
    renderTemplate(prompts.rangeTable.line, {
      start: range.start,
      end: range.end,
      // Direction-safe endpoints: kernel mN refs are notational pairs (a
      // reversed pair is auto-swapped), unlike bare seqs which are literal and
      // can read `start > end` on a locally non-monotonic surface. Show them as
      // the PRIMARY boundary; the seq pair stays as a human-readable hint. If a
      // seq has no ref on this turn's map, fall back to the seq itself.
      startRef: refOfSeq(kernelView.refs, range.start) ?? `seq ${range.start}`,
      endRef: refOfSeq(kernelView.refs, range.end) ?? `seq ${range.end}`,
      count: range.count,
      tokens: range.tokens,
      toolPct: range.toolPct,
      textPct: 100 - range.toolPct,
      media: mediaSuffixOf(range),
      composition: compositionSuffixOf(range),
      source: sourceSuffixOf(range),
    }) + (budgets ? ` · summary ~${budgets[index]} tok` : ''),
  )
  return [
    // 前导空串元素产生 nudge 中范围表前的唯一空行(§4:parts 层不再加分隔)。
    '',
    renderTemplate(prompts.rangeTable.header, { surface: surfaceSummary(session) }),
    renderTemplate(prompts.rangeTable.title, { count: ranges.length }),
    ...lines,
    ...(budgets ? ['Soft targets only. Preserve required details even if longer.'] : []),
    prompts.rangeTable.footer,
  ].join('\n')
}

/**
 * The token count driving pressure decisions. Prefer `resolveTokenCount` which
 * uses `sessionProjections.contextPressure.projectedTokens` (matches the UI's
 * context-occupancy display, including fixed overhead). Falls back to
 * `tokenMeter.measure(session).surfaceTokens`, then `defaultCountTokens`
 * character heuristic for tests and minimal hosts.
 */
function measuredTokenCount(agent: Agent, coreMessages: CoreMessage[]): number {
  return resolveTokenCount(agent, coreMessages)
}

/** Sample only the few offered rows. A hint, never a cap on model-written text. */
export function summaryBudget(tokens: number, sample: string, toolPct: number): number {
  const lines = sample.split('\n').map(s => s.trim()).filter(Boolean)
  const dense = /```|\b(?:error|exception|failed|decision|TODO|class|function|interface|const|def)\b|决策|约束|错误|必须|未完成/i.test(sample)
  const repetitive = lines.length >= 8 && new Set(lines.map(s => s.replace(/\d+/g, '#'))).size <= lines.length / 3
  const ratio = dense ? 0.30 : repetitive ? 0.06 : toolPct >= 70 ? 0.12 : 0.20
  const ceiling = dense ? 1800 : repetitive ? 240 : toolPct >= 70 ? 480 : 960
  return Math.min(tokens, ceiling, Math.max(64, Math.round(tokens * ratio)))
}

// Each summary adds a framed text block and a host message, even with no body.
const CHECKPOINT_OVERHEAD = estimateHostMessage({ content: [{ type: 'text', text: withSummaryFramePrefix('') }] })

function rowBudget(session: Agent['session'], row: SeqCompressibleRange, seqs: number[]): number {
  const sample = (seqs.length > 8 ? [...seqs.slice(0, 4), ...seqs.slice(-4)] : seqs).map(seq => {
    const event = eventAtOf(session, seq)
    const text = event ? extractEventText(event) : ''
    return text.length > 2048 ? text.slice(0, 1024) + '\n' + text.slice(-1024) : text
  }).join('\n')
  return summaryBudget(row.tokens, sample, row.toolPct)
}

// Compare contiguous batches in surface order, not numeric seq order. Prefer a
// later first rewrite only when it retains at least 90% of the best offer.
export function cacheFriendlyBatch<T extends { tokens: number }>(rows: readonly T[], minimum: number): T[] {
  let best = 0
  let total = 0
  const totals: number[] = []
  for (let i = rows.length - 1; i >= 0; i--) {
    total += rows[i]!.tokens - (rows[i + 6]?.tokens ?? 0)
    best = Math.max(best, total)
    totals[i] = total
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    if (totals[i]! >= Math.max(minimum, best * 0.9)) return rows.slice(i, i + 6)
  }
  return []
}

// Only reuse guidance that is still visible and recent. A short reminder
// cannot authorize another short one, even across restart or fork.
function recentFullReminder(events: ReturnType<typeof surfaceEventsOf>): boolean {
  for (const event of events.slice(-64).reverse()) {
    if (event.type !== 'user/message' || sourcePluginOf(event.data.source) !== 'acp-nudge') continue
    return extractEventText(event).includes(DEFAULT_RESOLVED.nudge.guidance)
  }
  return false
}

const repeatPrompts: ResolvedPrompts = {
  ...DEFAULT_RESOLVED,
  nudge: {
    ...DEFAULT_RESOLVED.nudge, breakdown: '', growth: '', tip: '',
    guidance: 'HOW TO COMPRESS — follow the full rules above. Only fold consumed material. KEEP VERBATIM: open objectives with mN refs, constraints, decisions, full paths/lines, errors, exact values and media refs. Preserve progress, checks and next steps. Never include secrets or host state. Do not invent user quotes.',
  },
  rangeTable: {
    ...DEFAULT_RESOLVED.rangeTable,
    line: '{startRef}..{endRef} ~{tokens} tokens{media}{composition}{source}',
    footer: 'Batch ALL consumed disjoint rows in ONE call: compress({content:[{startSeq,endSeq,summary}]}). Copy mN endpoints exactly; never calculate them. Use acp_status only for missing/stale refs, never as a preflight.',
  },
}

/**
 * Compute a SURFACE-ONLY context breakdown for display, aligned with
 * `acp_status` (kernel `buildStatusReport`/`renderOverview`).
 *
 * The kernel's own `computeContextBreakdown` (which the nudge text renders)
 * walks the message array it is fed — and `buildNudge` feeds it the FULL log
 * (`allLogMessages`, needed so T2/T3 distillation can anchor every block). So
 * a session with compressed blocks reports HISTORICAL totals there: every
 * original tool/text message already absorbed into a block is counted again,
 * e.g. `85.2K tool` for ~8.5K of live tool context. `acp_status` instead feeds
 * `buildStatusReport` the VISIBLE surface + active-block summaries, so its
 * breakdown reads the true current context. This function reproduces that
 * visible-surface reality for the nudge line so the two tools agree.
 *
 * Classification replicates kernel `computeContextBreakdown` (tool-call/
 * tool-result → tool, `system` role → system, `` code `` fence in text →
 * code, else text) EXCEPT summaries: kernel detects summaries by a
 * `[Compressed conversation section]` text prefix, which never matches a DSH
 * checkpoint node (our summary is the plain summary + `compactCheckpointSource`
 * source marker). We instead count active-block summaries directly from kernel
 * state (same source `buildStatusReport` uses), and the caller must exclude
 * checkpoint summary nodes from `messages` (they are not in any block's
 * `effectiveMessageIds` and would double-count — mirror of `/acp-prune` status's
 * `isCheckpointNode` exclusion).
 */
export function computeSurfaceBreakdown(
  state: CompressionState,
  messages: readonly CoreMessage[],
  total: number,
  growth: number,
): ContextBreakdown {
  let system = 0
  let tool = 0
  let code = 0
  let text = 0
  for (const message of messages) {
    const tokens = defaultCountTokens(message.text ?? '')
    if (message.contentType === 'tool-call' || message.contentType === 'tool-result') {
      tool += tokens
    } else if (message.role === 'system') {
      system += tokens
    } else if ((message.text ?? '').includes('```')) {
      code += tokens
    } else {
      text += tokens
    }
  }
  let summaries = 0
  for (const block of state.blocks) {
    if (block.active) summaries += defaultCountTokens(block.summary)
  }
  return { system, tool, summaries, code, text, total, growth }
}

/**
 * Max emergency nudge injections within a single user turn. Bounds the
 * positive-feedback loop where an unrelieved ≥emergency-threshold pressure
 * re-injects a durable emergency nudge on every pre-step forever (issue #108).
 * Mirrors billion-context-pi commit 414acd1 (cap emergency nudge injections per
 * user turn). The normal reminder budget is independent.
 */
export const EMERGENCY_NUDGE_MAX_PER_TURN = 3

// Index of the first event not already accounted for by a normal reminder.
const normalNudgeCursor = new WeakMap<Agent['session'], number>()

/**
 * Decide and build one nudge message for the agent's next pre-step. Returns
 * null when the kernel recommends no nudge or the per-turn budget is spent:
 * normal reminders repeat only after a landed batch and growth; emergencies
 * are capped at {@link EMERGENCY_NUDGE_MAX_PER_TURN} per user turn so an
 * unrelieved ≥threshold pressure cannot re-inject a durable nudge on every
 * pre-step forever (issue #108). Also advances the in-memory kernel state (ref
 * assignment) so the compress tool can resolve seq → mNNNNN refs.
 *
 * `onEmergencyCapHit` (optional) fires when the kernel still wants an
 * emergency nudge but the per-turn budget is spent — the host uses it to log
 * why the model stops receiving nudges (issue #108 review).
 */
export function buildNudge(
  agent: Agent,
  env: NudgeEnvironment,
  lastNudgeTurn: Map<string, number>,
  emergencyNudges: Map<string, { turn: number; count: number }>,
  onEmergencyCapHit?: () => void,
): NudgeOutcome | null {
  const session = agent.session
  const state = env.store.stateFor(session)
  // Full log for the kernel (so block anchors survive — see handleCompress);
  // the measured token count stays a SURFACE measurement.
  const coreMessages = allLogMessages(session)
  const surfaceEvents = surfaceEventsOf(session)
  const surfaceMessages = surfaceCoreMessages(surfaceEvents)
  const tokenCount = measuredTokenCount(agent, surfaceMessages)
  const config = kernelConfigFor(env)
  const mediaPriceOf = meterMediaPriceResolver(agent, session)
  const events = sessionEventsOf(session)
  const turnNumber = findOpenTurn(events) ?? 0
  const repeat = lastNudgeTurn.get(session.id) === turnNumber
  let rearmed = false
  const defaults = env.prompts ?? DEFAULT_RESOLVED
  function render(decision: NudgeDecision, live: CompressionState, prompts: ResolvedPrompts, table?: string) {
    // The kernel sees the entire log. Only count visible messages here, and
    // exclude checkpoint carriers already priced via the active block ledger.
    const visible = surfaceCoreMessages(surfaceEvents.filter(event => !isCheckpointNode(event)))
    decision.contextBreakdown = computeSurfaceBreakdown(live, visible, tokenCount, decision.contextBreakdown?.growth ?? 0)
    return renderNudgeFromTemplates(decision, decision.breakdown.emergencyOverride === 1,
      session, kernelRangeViewOf(decision, live), prompts, mediaPriceOf, table)
  }
  let prepared: string | undefined
  const turn = env.kernel.processTurn({
    messages: coreMessages, state, config, tokenCount,
    acceptNudge(decision, live) {
      const bd = decision.breakdown
      if (bd.emergencyOverride) return true
      const policy = env.modelBatch
      const route = env.route ?? (agent.options && routeFor(agent))
      const market = policy && !env.forceNormal && route?.model && route.provider
        ? marketFor(events, route, tokenCount, env.modelContextLimit, env.nativeThreshold) : null
      const priced = market && rates(market.route, tokenCount)
      // Unknown tariffs never borrow another provider’s rate. Preserve explicit
      // force mode and strong pressure, otherwise wait for better evidence.
      const pressure = bd.overLimit || bd.escalationBand
      if (market && !priced && !pressure) return false
      if (repeat) {
        // Pressure can stay high even after a fold. Require new growth AND a
        // durable replacement since the last reminder, not just a kernel reset.
        const from = normalNudgeCursor.get(session)
        if (!policy || from === undefined || !(bd.growth > 0 && bd.growth >= bd.growthFloor)) return false
        for (let i = events.length - 2; i >= from; i--) {
          if (isLandedModelCompression(events, i)) {
            rearmed = true
            break
          }
        }
        if (!rearmed) return false
      }
      if (policy && inBatchCooldown(session, policy, 'pre-step')) return false
      if (decision.tier !== 1) {
        if (!policy) return true
        // Distillation replaces visible checkpoints, not the originals they cover.
        const seqs = (decision.tierTargetBlocks ?? []).map(block => summarySeqOfKernelBlock(session, block.blockId))
        const targets = seqs.filter(seq => seq !== null)
        if (!targets.length || targets.length !== seqs.length) return false
        const visible = new Set<number>(session.surface.nodes)
        if (!targets.every(seq => visible.has(seq))) return false
        // One replacement for the whole group. Use the per-source soft targets
        // in TIER2_DISTILL_RULES (50–150) and TIER3_CONDENSE_RULES (~40).
        const budget = targets.length * (decision.tier === 2 ? 100 : 40)
        const net = shadowedHostTokens(session, targets) - budget - CHECKPOINT_OVERHEAD
        if (net < policy.minNetTokens) return false
        if (!priced || !market) return true
        const costs = surfaceCosts(session, mediaPriceOf)
        const suffix = targets.reduce((max, seq) => Math.max(max, costs.get(seq) ?? 0), 0)
        prepared = render(decision, live, defaults)
        return forecast(market, { net, suffix, summary: budget, reminder: defaultCountTokens(prepared) }).accept
      }
      if (pressure && !policy) return true
      const view = kernelRangeViewOf(decision, live)
      const rows = buildCompressibleSeqRanges(session, view, { mediaPriceOf, activeCode: activeCodeSeqs(surfaceEvents) })
        .filter(row => !row.userTurns && row.tokens > 0)
      const standard = defaults.nudge === DEFAULT_RESOLVED.nudge && defaults.rangeTable === DEFAULT_RESOLVED.rangeTable
      const brief = !pressure && standard && recentFullReminder(surfaceEvents)
      const prompts = brief ? repeatPrompts : defaults
      // Gross mass is not savings. Charge the prompt and estimated summaries.
      const floor = pressure ? 0 : bd.minPressureBenefit ?? 0
      const costs = priced ? surfaceCosts(session, mediaPriceOf) : null
      let batch: SeqCompressibleRange[]
      let budgets: number[]
      if (priced && market && policy) {
        const suffix = costs!
        const positions = new Map<number, number>(session.surface.nodes.map((seq, i) => [seq, i]))
        const offers = rows.map(row => {
          const from = positions.get(row.start)!
          const to = positions.get(row.end)!
          const span = session.surface.nodes.slice(from, to + 1)
          const summary = standard ? rowBudget(session, row, span) : Math.ceil(row.tokens / 4)
          return { row, from, to, suffix: suffix.get(row.start)!, summary,
            net: shadowedHostTokens(session, span) - summary - CHECKPOINT_OVERHEAD }
        })
        const overhead = defaultCountTokens(render(decision, live, prompts, '')) + 400
        const chosen = paybackBatch(offers, market, Math.max(policy.minNetTokens, floor), overhead)
        batch = chosen.map(item => item.row)
        budgets = chosen.map(item => item.summary)
      } else {
        batch = cacheFriendlyBatch(rows, floor)
        budgets = batch.map(row => rowBudget(session, row, shadowedSeqsOf(session, row.start, row.end)))
      }
      if (!batch.length) return false
      const budget = budgets.reduce((sum, cost) => sum + cost, 0)
      prepared = render(decision, live, prompts, renderRanges(session, view, prompts, batch, standard ? budgets : undefined))
      if (policy) {
        const spans = batch.flatMap(row => shadowedSeqsOf(session, row.start, row.end))
        const net = shadowedHostTokens(session, spans) - budget - CHECKPOINT_OVERHEAD * batch.length
        if (net < policy.minNetTokens) return false
        if (priced && market) {
          const suffix = costs!.get(batch[0]!.start)!
          if (!forecast(market, { net, suffix, summary: budget, reminder: defaultCountTokens(prepared) }).accept) return false
        }
      }
      const gross = batch.reduce((sum, row) => sum + row.tokens, 0)
      bd.offeredT1 = gross
      const summaries = standard ? budget : gross * 0.25
      return floor === 0 || gross - summaries >= floor + defaultCountTokens(prepared)
    },
  })
  env.store.set(session, turn.state)

  const nudge = turn.nudge
  if (nudge === undefined || !nudge.shouldInject) return null
  const emergency = nudge.breakdown?.emergencyOverride === 1

  if (!emergency) {
    if (repeat && !rearmed) return null
    normalNudgeCursor.set(session, events.length)
    lastNudgeTurn.set(session.id, turnNumber)
  } else {
    // Emergency nudge: bounded per user turn. Without this cap an unrelieved
    // ≥emergencyThreshold pressure re-injects a durable nudge on EVERY pre-step
    // (each appended as a user/message event), and the nudge's own tokens push
    // usage higher → a runaway feedback loop (issue #108; mirrors pi #223/#250
    // and commit 414acd1).
    const record = emergencyNudges.get(session.id)
    if (record !== undefined && record.turn === turnNumber) {
      if (record.count >= EMERGENCY_NUDGE_MAX_PER_TURN) {
        onEmergencyCapHit?.()
        return null
      }
      record.count += 1
    } else {
      emergencyNudges.set(session.id, { turn: turnNumber, count: 1 })
    }
  }

  const text = prepared ?? render(nudge, turn.state, defaults)
  const message = createUserMessage({
    content: [{ type: 'text', text }],
    // V4 producer kind (issue #163): DSH ≥0.1.7's V4 admission rejects the
    // legacy wrapper shape `{ kind: 'plugin', plugin: … }` outright (a wedged
    // batch fails the NEXT turn with "format v4 message requires a
    // producer-owned source kind"). `plugin:<name>` is exactly what the host's
    // own V3→V4 migration emits for unregistered plugins, and DSH 0.1.5
    // sessions accept it too (probe-verified), so no version gate is needed.
    //
    // `form: 'all'` (docs/form-spec.md): a nudge is a one-shot prompt derived
    // from content that is already visible (the range table and the pressure
    // numbers are recomputed on the next nudge), so every copy is disposable —
    // including the newest. Without the tag an unknown-channel reader has to
    // treat this channel as a permanent barrier; `metadata` covers our own
    // classifier, but the declaration is the contract every producer owes.
    source: { kind: 'plugin:acp-nudge', form: 'all' },
  })
  return { message, emergency }
}

/**
 * Render the nudge message text. DEFAULT (no `config.prompts.nudge` override)
 * calls the kernel's own `renderNudgeText` — EFFICIENCY_NOTE/EMERGENCY_HEADER,
 * context breakdown, HOW_TO_COMPRESS_RULES, tier rules, and the batch tip all
 * come from acp-kernel verbatim (the kernel-alignment principle). Only the
 * ref-ID-oriented segments are replaced with our seq-based equivalents,
 * because DSH has no `<acp>` ref tags — see docs/dsh-porting-verification.md:
 * - `rangesStr` (mNNNNN refs) → the surface-seq range table;
 * - the emergency JSON example (startId/endId) → a seq example;
 * - the tier trigger block (block ids bN) → our tier line, keeping stable
 *   block ids as the executable boundaries (their checkpoint seqs are only
 *   display metadata, not a valid distillation range).
 * When a host overrides any `prompts.nudge` slot, the template path is used so
 * `config.prompts` keeps full control (custom copy wins over kernel defaults).
 */
export function buildNudgeText(
  nudge: NudgeDecision,
  emergency: boolean,
  session: import('@deepseek-ai/dsh-session').Session,
  kernelView: KernelRangeView,
  prompts: ResolvedPrompts = DEFAULT_RESOLVED,
  mediaPriceOf?: MediaPriceOf,
): string {
  // v0.2.29：默认与覆盖统一走模板路径。默认文案从 advisory 改为 imperative
  // 后，kernel 的 EFFICIENCY_NOTE / EMERGENCY_HEADER 已不符合本仓默认口径；
  // 模板路径同样携带 seq 范围表、tier 行、数组契约说明与 tip，功能等价。
  // config.prompts 覆盖仍是同路径，custom copy wins 契约不变。
  return renderNudgeFromTemplates(nudge, emergency, session, kernelView, prompts, mediaPriceOf)
}

/**
 * Take the kernel-rendered nudge text and replace its ref-ID-oriented segments
 * with our surface-seq equivalents.
 *
 * Guidance blocks stay kernel-verbatim (they now ride in every nudge). Only
 * the ref-ID-oriented segments are replaced with our seq-based equivalents.
 *
 * Only the ref-ID-oriented segments are replaced with our seq-based
 * equivalents, because DSH has no `<acp>` ref tags — see
 * docs/dsh-porting-verification.md:
 */
function adaptKernelNudgeToSeq(
  text: string,
  nudge: NudgeDecision,
  session: import('@deepseek-ai/dsh-session').Session,
  kernelView: KernelRangeView,
  prompts: ResolvedPrompts,
  mediaPriceOf?: MediaPriceOf,
): string {
  // Guidance blocks are kept verbatim — they now ride in every nudge.
  let out = text
  // Tier nudges: replace the kernel trigger block (block ids bN) with our tier
  // line carrying surface seqs. The kernel's TIER2/3 rule blocks stay intact.
  if ((nudge.tier === 2 || nudge.tier === 3) && (nudge.tierTargetBlocks?.length ?? 0) > 0) {
    out = replaceTierTrigger(out, nudge, session, prompts)
  } else if (out.includes('"startId"')) {
    // Emergency nudges: replace the ref-ID JSON example with a seq example.
    out = replaceEmergencyExample(out)
  }
  // Replace the ref-ID range table (mNNNNN) with the surface-seq table.
  // A zero-range table leaves the kernel's own "[No specific ranges detected]"
  // notice intact — it is a better prompt than an empty table.
  const seqTable = rangeTable(session, kernelView, prompts, mediaPriceOf)
  if (seqTable !== '') out = replaceRangesStr(out, seqTable)
  out = insertContentFormNote(out)
  return out
}

/**
 * The kernel's batch tip (0.0.101) advertises TWO content forms — the array
 * form and a plain string ("most robust through lossy gateways"). This tool's
 * schema takes the array form only: our ref dialect is surface seqs, and
 * `content` must be `[{ startSeq, endSeq, summary }]`. Rather than rewrite the
 * kernel's copy (rule 9: the kernel owns the prompt), the engine states the
 * difference in ONE line, placed BEFORE the tip so the tip stays the last
 * thing the model reads. Without it a model that follows the tip gets a schema
 * rejection it has to re-learn from mid-batch.
 */
const CONTENT_FORM_NOTE =
  'Note: this tool takes the array form only — compress({ content: [{ startSeq, endSeq, summary }] }); feed the mN endpoints from the table above straight into startSeq/endSeq (they are auto-mapped, direction-safe), or the listed seqs verbatim. Never derive an endpoint by numeric arithmetic. A plain-string content is rejected.'

/** Insert the array-form note right before the kernel's closing tip (no tip → text unchanged). */
function insertContentFormNote(text: string): string {
  const tipAt = text.lastIndexOf('\n\n\u{1F4A1} ')
  if (tipAt === -1) return text
  return text.slice(0, tipAt) + '\n\n' + CONTENT_FORM_NOTE + text.slice(tipAt)
}

/** Replace the kernel rangesStr segment (`Compressible ranges (N, oldest first):…`) with our seq table. */
function replaceRangesStr(text: string, seqTable: string): string {
  const match = text.match(/\n\n(?:Compressible ranges \(|\[No specific ranges detected)/)
  if (!match) return text
  const start = match.index!
  const rest = text.slice(start + 2)
  const next = rest.match(/\n\n/)
  const end = next !== null ? start + 2 + next.index! : text.length
  const before = text.slice(0, start)
  const after = text.slice(end)
  // seqTable starts with '\n' (the range table's leading blank line), so
  // `before` + '\n' + seqTable yields one blank line before the table.
  return before + '\n' + seqTable + after
}

/**
 * 蒸馏模板的可执行边界：稳定块 ID，而不是 checkpoint 在表面上的数字 seq。
 * 按内核给出的目标顺序取首尾（与 kernel/src/nudge-text.ts 同源），不按数字
 * seq 重排。旧模板的 seqs/firstSeq/lastSeq 仍由调用方单独填充以保持兼容。
 */
function blockBoundaryValues(
  targets: NonNullable<NudgeDecision['tierTargetBlocks']>,
): { blocks: string; firstBlock: string; lastBlock: string } {
  return {
    blocks: targets.map((block) => block.blockId).join(', '),
    firstBlock: targets[0]?.blockId ?? 'n/a',
    lastBlock: targets[targets.length - 1]?.blockId ?? 'n/a',
  }
}

/** Replace the kernel tier trigger segment (`[TIER n …TRIGGER]…Example: compress(…)`) with our tier line. */
function replaceTierTrigger(
  text: string,
  nudge: NudgeDecision,
  session: import('@deepseek-ai/dsh-session').Session,
  prompts: ResolvedPrompts,
): string {
  const start = text.search(/\n\n(?:\[TIER \d|\[EMERGENCY — TIER \d)/)
  if (start === -1) return text
  const rest = text.slice(start + 2)
  const next = rest.match(/\n\nHOW TO COMPRESS/)
  const end = next !== null ? start + 2 + next.index! : text.length
  const targets = nudge.tierTargetBlocks!
  const summarySeqs = targets
    .map((block) => summarySeqOfKernelBlock(session, block.blockId))
    .filter((seq): seq is number => seq != null)
    .sort((a, b) => a - b)
  const pending = nudge.tier === 2 ? nudge.breakdown?.pendingT2 : nudge.breakdown?.pendingT3
  const tokens = typeof pending === 'number' ? pending : 0
  const tierValue = nudge.tier === null ? 2 : nudge.tier
  const tierLine = renderTemplate(prompts.nudge.tier, {
    tier: tierValue,
    count: targets.length,
    prevTier: tierValue - 1,
    tokens,
    seqs: summarySeqs.join(', '),
    firstSeq: summarySeqs[0] ?? 'n/a',
    lastSeq: summarySeqs[summarySeqs.length - 1] ?? 'n/a',
    ...blockBoundaryValues(targets),
  })
  return text.slice(0, start) + '\n\n' + tierLine + text.slice(end)
}

/** Replace the kernel emergency JSON example (startId/endId) with a seq example. */
function replaceEmergencyExample(text: string): string {
  const start = text.search(/\n\n\{ "topic":/)
  if (start === -1) return text
  const rest = text.slice(start + 2)
  const next = rest.match(/\n\nCompressible ranges |\n\n\[No specific/)
  const end = next !== null ? start + 2 + next.index! : text.length
  return text.slice(0, start)
    + '\n\ncompress({ content: [{ startSeq, endSeq, summary }] }) — use the mN endpoints (or listed seqs verbatim) from the range table above; never compute an endpoint numerically.'
    + text.slice(end)
}

/**
 * Template rendering path (used only when a host overrides a `prompts.nudge`
 * slot). Kept byte-compatible with the pre-refactor assembly: frame → breakdown
 * → growth → guidance → tier(+rules)/range table → tip.
 */
function renderNudgeFromTemplates(
  nudge: NudgeDecision,
  emergency: boolean,
  session: import('@deepseek-ai/dsh-session').Session,
  kernelView: KernelRangeView,
  prompts: ResolvedPrompts,
  mediaPriceOf?: MediaPriceOf,
  table?: string,
): string {
  // Cap the reported percentage at 100: a broken measurement (e.g. response
  // pressure folded in) must never surface as an absurd "230%" to the model.
  const pct = Math.round(Math.min(nudge.contextUsage, 1) * 100)
  const frame = renderTemplate(
    emergency ? prompts.nudge.emergency : prompts.nudge.normal,
    { pct, philosophy: COMPRESS_PHILOSOPHY },
  )
  const parts: string[] = [frame]

  // Context breakdown (kernel style, from NudgeDecision.contextBreakdown).
  if (nudge.contextBreakdown) {
    const bd = nudge.contextBreakdown
    const breakdown = renderTemplate(prompts.nudge.breakdown, {
      system: Math.round(bd.system / 1000),
      tool: Math.round(bd.tool / 1000),
      summaries: Math.round(bd.summaries / 1000),
      code: Math.round(bd.code / 1000),
      text: Math.round(bd.text / 1000),
    })
    if (breakdown !== '') parts.push('', breakdown)
    if (bd.growth > 0) {
      const growth = renderTemplate(prompts.nudge.growth, { growth: Math.round(bd.growth / 1000) })
      if (growth !== '') parts.push(growth)
    }
  }

  // HOW_TO_COMPRESS_RULES as guidance (kernel puts it in every nudge).
  if (prompts.nudge.guidance !== '') parts.push('', prompts.nudge.guidance)

  // Tier line (distillation / condensation suggestion) + tier-specific rules.
  if ((nudge.tier === 2 || nudge.tier === 3) && (nudge.tierTargetBlocks?.length ?? 0) > 0) {
    const targets = nudge.tierTargetBlocks!
    const summarySeqs = targets
      .map((block) => summarySeqOfKernelBlock(session, block.blockId))
      .filter((seq): seq is number => seq != null)
      .sort((a, b) => a - b)
    const pending = nudge.tier === 2 ? nudge.breakdown?.pendingT2 : nudge.breakdown?.pendingT3
    const tokens = typeof pending === 'number' ? pending : 0
    const tierLine = renderTemplate(prompts.nudge.tier, {
      tier: nudge.tier,
      count: targets.length,
      prevTier: nudge.tier - 1,
      tokens,
      seqs: summarySeqs.join(', '),
      firstSeq: summarySeqs[0] ?? 'n/a',
      lastSeq: summarySeqs[summarySeqs.length - 1] ?? 'n/a',
      ...blockBoundaryValues(targets),
    })
    if (tierLine !== '') parts.push(tierLine)
    // Tier-specific rules from kernel (TIER2_DISTILL_RULES / TIER3_CONDENSE_RULES).
    const tierRules = nudge.tier === 2 ? TIER2_DISTILL_RULES : TIER3_CONDENSE_RULES
    parts.push('', tierRules)
  } else {
    // Range table for non-tier nudges (DSH-specific: seq-based, not ref-ID-based).
    parts.push(table ?? rangeTable(session, kernelView, prompts, mediaPriceOf))
  }

  // Batch-compress tip (from kernel's nudge-text.ts style). The array-form
  // note rides with it on this path too — a host that overrides only the tip
  // must not lose the tool-contract line (same hole B6 closed for guidance).
  if (prompts.nudge.tip !== '') parts.push('', CONTENT_FORM_NOTE, '', prompts.nudge.tip)

  // Guidance blocks (added above) now ride in every nudge — no stripping.
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
