/**
 * Local-only Context Insights data for the web Dashboard.
 *
 * The Dashboard is a read-only view: it never calls a model and never appends
 * to a session. Everything it shows is derived from data the host already
 * owns — the Session log (per-request provider `usage`, compaction events,
 * `session/title` records), the Session projection/token meter, and the same
 * kernel status pipeline `acp_status` uses.
 *
 * Transport: Host registers one owner-only RPC endpoint through the DSH
 * connection service (`connection.rpc.handle`); the Client bundle calls it via
 * `ctx.connection.rpc.call('/dsh-proactive-compaction', 'api', …)`. That is the
 * same pattern `dsh-duet` uses, with the same owner/remote-authority guard and
 * a small payload cap.
 *
 * @module dsh-proactive-compaction/dashboard
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { defaultCountTokens, type CompressionBlock } from 'acp-kernel'
import { acpLedgerEvidence } from './block-ledger.ts'
import { kernelConfigFor } from './config.ts'
import { readTokenUsage } from './cost.ts'
import { hostPriceEvent } from './host-tokens.ts'
import {
  allLogMessages, buildToolCallIndex, checkpointCompactionIdOf, extractEventText, isCheckpointNode, isEngineWrittenSummary,
  surfaceCoreMessages, surfaceEventsOf, toolCallIdOfResultEvent,
} from './messages.ts'
import { computeSurfaceBreakdown, resolveTokenCount } from './nudge.ts'
import { resolveEffectiveWindow, type ToolEnvironment } from './tools.ts'
import { projectedContextWindow, routeFor } from './window.ts'

export const DASHBOARD_RPC_PATH = '/dsh-proactive-compaction'
const MAX_TIMELINE_POINTS = 120
const MAX_SESSIONS = 30

interface DashboardLimits {
  provider?: string
  model?: string
  modelWindow: number | null
  nativeThreshold: number | null
  nativeStatus: 'current' | 'estimated' | 'disabled' | 'unknown'
}

export interface DashboardTimelinePoint extends DashboardLimits {
  seq: number
  time: number
  /** Request input tokens (uncached + cacheRead + cacheWrite). */
  tokens: number
  input: number
  /** A cache-only measurement is useful for the chart, but cannot be priced. */
  inputMissing?: true
  cacheRead: number
  cacheWrite: number
  output: number
  /** cacheRead / tokens * 100, or null when the provider reported no cache fields. */
  hitPct: number | null
}

type CompactionSource = 'acp' | 'acp-tool' | 'acp-command' | 'acp-overflow' | 'dsh' | 'dsh-command' | 'unknown'

interface DashboardCompaction {
  seq: number
  /** Shared by all summaries in a proven operation. Omitted for ambiguous histories. */
  operationSeq?: number
  time: number
  source: CompactionSource
  /** Count of metered requests before this summary, not a tool call count. */
  afterRequest: number
  beforeTokens: number | null
  afterTokens: number | null
  /** Estimate for this summary only. Never derive it from adjacent requests. */
  savedTokens: number | null
}

export interface DashboardCompactionMark {
  seq: number
  time: number
  /** Index into the returned (sliced) timeline where this fold becomes visible. */
  atPoint: number
  shadowed: number
  source: 'acp' | 'dsh' | 'unknown'
  count: number
}

interface DashboardContextSavings {
  /** Signed change in context size due to summary replacements, not billed usage. */
  netTokens: number
  /** Summaries without a usable original price or a reliable replacement. */
  missing: number
  /** Legacy entries priced from summary text alone. */
  estimated: number
}

interface DashboardUsage {
  /** Calls with both input and output counters. */
  requests: number
  missingRequests: number
  /** Uncached input only. A cache bucket stays null until reported. */
  input: number
  cacheRead: number | null
  cacheWrite: number | null
  output: number
  total: number
}

export interface DashboardTimeline {
  points: DashboardTimelinePoint[]
  compactions: DashboardCompactionMark[]
  history: DashboardCompaction[]
  limits: DashboardLimits
  /** Number of usage points before slicing (the chart shows the latest slice). */
  totalPoints: number
  peakTokens: number
  contextSavings: DashboardContextSavings
  /** Non-negative legacy display value. Use contextSavings to distinguish growth from missing data. */
  totalSavedTokens: number
  foldCount: number
  usageTotals: { main: DashboardUsage; summary: DashboardUsage }
}

export interface DashboardSessionSummary {
  id: string
  title: string
  updatedAt: number
  cwd: string | null
}

export interface DashboardBlock {
  blockId: string
  tier: number
  originalTokens: number
  summaryTokens: number
  savedTokens: number
  msgs: number
  topic: string
  createdAt: number
  retired: boolean
}

export interface DashboardWindow {
  limit: number
  rawLimit: number
  outputReserved: number
  source: string
  provider: string | null
  model: string | null
  probeFailed: boolean
}

export interface DashboardBreakdown {
  system: number
  tool: number
  text: number
  code: number
  summaries: number
  /** Estimated visible text only. DSH's projected request size is in pressure.tokens. */
  total: number
  growth: number
}

export interface DashboardSession {
  id: string
  title: string
  cwd: string | null
  /** False when the session has no live Agent handle or pressure is unavailable. */
  available: boolean
  reason: string | null
  pressure: {
    tokens: number
    usagePct: number | null
    window: DashboardWindow
    thresholds: { minPct: number; maxPct: number; emergencyPct: number }
    nudgeActive: boolean | null
  } | null
  /** Only an explicit budget can be shown without resolving a live model's output reservation. */
  manualGuides?: {
    window: { limit: number; source: 'explicit' }
    thresholds: NonNullable<DashboardSession['pressure']>['thresholds']
  }
  breakdown: DashboardBreakdown | null
  blocks: DashboardBlock[]
  stats: {
    activeBlocks: number
    savedTokens: number
    latestHitPct: number | null
    avgHitPct: number | null
    peakTokens: number
    totalPoints: number
    contextSavings: DashboardContextSavings
    totalSavedTokens: number
    foldCount: number
    usageTotals: DashboardTimeline['usageTotals']
  }
  timeline: DashboardTimelinePoint[]
  compactions: DashboardCompactionMark[]
  history: DashboardCompaction[]
  limits: DashboardLimits
  totalPoints: number
}

export interface DashboardSnapshot {
  generatedAt: number
  sessions: DashboardSessionSummary[]
  selectedId: string | null
  session: DashboardSession | null
}

export interface DashboardEngine {
  /** Read-only snapshot for the given session (or the most recently active one). */
  dashboardSnapshot(sessionId?: string): Promise<DashboardSnapshot>
}

function positiveInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

/** Plain text inside a compaction summary's ContentBlock[] (or a legacy string). */
function summaryTextOf(summary: unknown): string {
  if (typeof summary === 'string') return summary
  if (!Array.isArray(summary)) return ''
  let text = ''
  for (const block of summary) {
    if (typeof block === 'string') {
      text += block
    } else if (block !== null && typeof block === 'object') {
      const candidate = (block as { text?: unknown }).text
      if (typeof candidate === 'string') text += candidate
    }
  }
  return text
}

function emptyUsage(): DashboardUsage {
  return { requests: 0, missingRequests: 0, input: 0, cacheRead: null, cacheWrite: null, output: 0, total: 0 }
}

function addUsage(group: DashboardUsage, report: unknown) {
  const usage = readTokenUsage(report)
  if (usage.total === null) {
    group.missingRequests++
  } else {
    group.requests++
    group.input += usage.input
    group.output += usage.output
    group.total += usage.total
    if (usage.cacheRead !== null) group.cacheRead = (group.cacheRead ?? 0) + usage.cacheRead
    if (usage.cacheWrite !== null) group.cacheWrite = (group.cacheWrite ?? 0) + usage.cacheWrite
  }
  return usage
}

interface NativePolicy {
  thresholdRatio?: number
  headroomTokens?: number
  retainTail?: boolean
  retainTokens?: number
  retainRatio?: number
  summarizationProvider?: string
  maxTokens?: number
  minSummaryTokens?: number
}

interface NativeConfig extends NativePolicy {
  auto: boolean
  modelPolicies?: readonly (NativePolicy & { provider: string; model: string })[]
}

type RequestRoute = { provider?: string; model?: string; contextWindow?: number }

function readNativePolicy(policy: NativePolicy): NativePolicy {
  const { thresholdRatio, headroomTokens, retainTail, retainTokens, retainRatio, summarizationProvider, maxTokens, minSummaryTokens } = policy
  return { thresholdRatio, headroomTokens, retainTail, retainTokens, retainRatio, summarizationProvider, maxTokens, minSummaryTokens }
}

// DSH basic exposes its resolved config on the *agent's* compaction service, not
// on the global ACP engine. Do not call the service's mutating pressure check.
function nativeConfigFor(agent: Agent | undefined, env: ToolEnvironment): NativeConfig | undefined {
  if (!agent) return undefined
  try {
    const engine = hostService<{ env?: ToolEnvironment; config?: NativeConfig }>(agent.ctx, 'compaction')
    if (engine?.env === env) return { auto: false }
    const config = engine?.config
    const auto = config?.auto
    if (!config || typeof auto !== 'boolean') return undefined
    if (!auto) return { auto }
    const modelPolicies = config.modelPolicies?.map(policy => ({
      provider: policy.provider, model: policy.model, ...readNativePolicy(policy),
    }))
    return { auto, modelPolicies, ...readNativePolicy(config) }
  } catch {
    // A foreign or disposing service may throw even on property access. Keep the timeline.
    return undefined
  }
}

/** Re-evaluate today's DSH policy against each recorded window, before ACP's output reservation. */
function limitsFor(route: RequestRoute, config: NativeConfig | undefined): DashboardLimits {
  const window = route.contextWindow
  const modelWindow = typeof window === 'number' && Number.isSafeInteger(window) && window > 0 ? window : null
  const unavailable: DashboardLimits = { modelWindow, nativeThreshold: null, nativeStatus: 'unknown' }
  if (typeof route.provider === 'string' && route.provider) unavailable.provider = route.provider
  if (typeof route.model === 'string' && route.model) unavailable.model = route.model
  if (config?.auto === false) return { ...unavailable, nativeStatus: 'disabled' }
  if (modelWindow === null) return unavailable
  const policies = config?.modelPolicies ?? []
  if (policies.length && (!route.provider || !route.model)) return unavailable
  const override = policies.find(item => item?.provider === route.provider && item?.model === route.model)
  // With no live config the default line is only an estimate, not evidence that auto is enabled.
  const ratio = config ? override?.thresholdRatio ?? config.thresholdRatio : 0.9
  const headroom = config ? override?.headroomTokens ?? config.headroomTokens : 32_768
  if (typeof ratio !== 'number' || !(ratio > 0 && ratio <= 1)
    || typeof headroom !== 'number' || !Number.isSafeInteger(headroom) || headroom < 0) return unavailable
  const nativeThreshold = Math.floor(Math.min(modelWindow * ratio, modelWindow - headroom))
  if (nativeThreshold <= 0) return unavailable
  // Suppress known impossible budgets. The session doesn't record historical
  // completion caps, so this reference cannot predict runtime eligibility.
  const retainTokens = override?.retainRatio === undefined ? override?.retainTokens ?? config?.retainTokens : undefined
  if ((override?.retainTail ?? config?.retainTail) && retainTokens !== undefined && retainTokens >= nativeThreshold) return unavailable
  const minSummary = override?.minSummaryTokens ?? config?.minSummaryTokens
  if ((override?.summarizationProvider ?? config?.summarizationProvider) === '' && minSummary !== undefined) {
    // DSH basic's fittedOutputCap keeps a quarter of the remaining room (at most 32K) for error.
    const room = modelWindow - nativeThreshold
    const maxTokens = override?.maxTokens ?? config?.maxTokens ?? Infinity
    if (minSummary > Math.min(maxTokens, Math.floor(room - Math.min(32_768, room / 4)))) return unavailable
  }
  return { ...unavailable, nativeThreshold, nativeStatus: config ? 'current' : 'estimated' }
}

// An explicit ACP budget bypasses windowFor's projection lookup. Read that
// projection independently for the current card, never for historical points.
// Never transfer a cached probe from another route, or use the ACP fallback.
function currentLimits(
  recorded: DashboardLimits, config: NativeConfig | undefined, agent: Agent | undefined, win?: DashboardWindow,
): DashboardLimits {
  if (!agent || recorded.modelWindow !== null) return recorded
  try {
    const route = recorded.provider || recorded.model ? recorded : routeFor(agent)
    const matches = win?.provider === route.provider && win?.model === route.model
    if (win?.provider && win.model && !matches) return recorded
    const contextWindow = matches && (win?.source === 'auto' || win?.source === 'projection')
      ? win.rawLimit
      : projectedContextWindow(agent) ?? undefined
    return limitsFor({ ...route, contextWindow }, config)
  } catch {
    return recorded
  }
}

// Both backends write compact-checkpoint messages. Only the native summarizer
// wraps its summary in this preamble. Don't classify by graph height or by the
// absence of ACP fields: other compaction providers can write checkpoints too.
const NATIVE_PREAMBLE = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context.'

function compactionSource(
  events: readonly SessionEvent[], index: number, summary: string,
): CompactionSource {
  const data = events[index]!.data as {
    rawOutput?: unknown; tier?: unknown; kernelBlockId?: unknown; topic?: unknown; compactionId?: string; sourceCommandId?: string
  } | undefined
  if (!data) return 'unknown'
  const ledger = acpLedgerEvidence(data)
  if (ledger) {
    // Older logs store the topic on the event. Overflow recovery also creates
    // a kernel block, so check its marker before attributing one to the model.
    if ((ledger.topic ?? data.topic) === 'context-overflow recovery' && isEngineWrittenSummary(summary)) return 'acp-overflow'
    // The model tool records the kernel block it created. /acp-prune compress
    // writes directly, without a kernel id; require a matching command as well.
    if (ledger.kernelBlockId) return 'acp-tool'
    const start = events[index - 1]
    const command = events[index - 2] as { type: string; data?: { name?: string; args?: unknown } } | undefined
    if (data.compactionId && start?.type === 'compaction/start' && start.data?.compactionId === data.compactionId
      && command?.type === 'command/run' && command.data?.name === 'acp-prune'
      && typeof command.data.args === 'string' && /^compress(?:\s|$)/.test(command.data.args.trim())) return 'acp-command'
    return 'acp'
  }
  const checkpoint = events[index + 1]
  if (!data.compactionId || checkpoint?.type !== 'user/message' || !checkpoint.data
    || checkpointCompactionIdOf(checkpoint) !== data.compactionId) return 'unknown'
  const first = checkpoint.data.content?.[0]
  if (first?.type !== 'text' || typeof first.text !== 'string' || !first.text.startsWith(NATIVE_PREAMBLE)) return 'unknown'
  const source = checkpoint.data.source as { sourceCommandId?: string } | undefined
  return data.sourceCommandId || source?.sourceCommandId ? 'dsh-command' : 'dsh'
}

// DSH prices the *next* replacement against the summary's shadow claim.
// The host logs no separate replacement price. Reprice that message once in
// the same fixed heuristic, including native quotes and framing. The model's
// output usage measures generation and is unrelated to checkpoint occupancy.
function replacementPrice(
  data: { compactionId?: string; shadowedRange?: { start: number; end: number } },
  next: SessionEvent | undefined,
  summary: string,
): { tokens: number; estimated: boolean } | null {
  const op = next?.surfaceOp
  if (next?.type === 'user/message' && next.data && isCheckpointNode(next)) {
    if (!data.compactionId || checkpointCompactionIdOf(next) !== data.compactionId
      || !op || op === 'append' || op.op !== 'replace'
      || (data.shadowedRange && (op.startSeq !== data.shadowedRange.start || op.endSeq !== data.shadowedRange.end))
      || !Array.isArray(next.data.content) || !next.data.content.length) return null
    try {
      const tokens = hostPriceEvent(next)
      return Number.isSafeInteger(tokens) && tokens > 0 ? { tokens, estimated: false } : null
    } catch {
      return null
    }
  }
  // A partial or mismatched modern pair is not a legacy summary. In
  // particular a crash after the log-only claim may have saved nothing.
  if (data.shadowedRange || (op && op !== 'append') || !summary) return null
  return { tokens: defaultCountTokens(summary), estimated: true }
}

/**
 * Rebuild the per-request context trajectory from durable session events.
 * `assistant/message` carries the provider-reported TokenUsage; input counts
 * are disjoint, so total request input = inputTokens + cacheRead + cacheWrite.
 */
export function buildSessionTimeline(events: readonly SessionEvent[], config?: NativeConfig): DashboardTimeline {
  const allPoints: DashboardTimelinePoint[] = []
  const usageTotals = { main: emptyUsage(), summary: emptyUsage() }
  const history: DashboardCompaction[] = []
  const marks = new Map<string, DashboardCompactionMark>()
  // One compress call writes one summary per accepted range. A durable
  // tool/call and its matching result bracket the batch, including when
  // several independent operations share the same metered-request gap.
  const pending = new Map<string, { seq: number; rows: DashboardCompaction[] } | null>()
  let limits = limitsFor({}, config)
  const contextSavings: DashboardContextSavings = { netTokens: 0, missing: 0, estimated: 0 }

  for (const [index, event] of events.entries()) {
    if (event.type === 'tool/call' && event.data?.name === 'compress') {
      const id = event.data.callId
      if (typeof id === 'string' && id) pending.set(id, pending.has(id) ? null : { seq: event.seq, rows: [] })
    } else if (event.type === 'tool/result' && pending.size && event.data) {
      const id = toolCallIdOfResultEvent(event)
      if (!id) continue
      const call = pending.get(id)
      if (call) for (const row of call.rows) row.operationSeq = call.seq
      pending.delete(id)
    } else if (event.type === 'step/end' || event.type === 'turn/end' || event.type === 'step/start' || event.type === 'turn/start') {
      pending.clear()
    } else if (event.type === 'request/context') {
      // A switch to a model with no disclosed window ends the previous segment too.
      limits = limitsFor(event.data ?? {}, config)
    } else if (event.type === 'assistant/message') {
      const usage = addUsage(usageTotals.main, event.data?.usage)
      const input = usage.input ?? 0
      const cacheRead = usage.cacheRead ?? 0
      const cacheWrite = usage.cacheWrite ?? 0
      const output = usage.output ?? 0
      const tokens = input + cacheRead + cacheWrite
      if (tokens <= 0) continue
      const hasCacheData = usage.cacheRead !== null || usage.cacheWrite !== null
      const hitPct = hasCacheData && tokens > 0 ? (cacheRead / tokens) * 100 : null
      allPoints.push({
        ...limits,
        seq: event.seq,
        time: typeof event.time === 'number' ? event.time : 0,
        tokens,
        input,
        ...(usage.input === null ? { inputMissing: true } : {}),
        cacheRead,
        cacheWrite,
        output,
        hitPct,
      })
    } else if (event.type === 'compaction/summary') {
      // ACP writes one or more summaries using the original assistant call.
      // The host marks a separate summarization request with llmStreamCall.
      if (event.data?.llmStreamCall === true) addUsage(usageTotals.summary, event.data.usage)
      const data = event.data as {
        shadowedTokenCount?: number
        summary?: unknown
      } | undefined
      const shadowed = positiveInt(data?.shadowedTokenCount)
      const summary = summaryTextOf(data?.summary)
      const price = shadowed > 0 && Number.isSafeInteger(event.data?.shadowedTokenCount)
        ? replacementPrice(event.data, events[index + 1], summary)
        : null
      const savedTokens = price === null ? null : shadowed - price.tokens
      if (savedTokens === null) contextSavings.missing++
      else {
        contextSavings.netTokens += savedTokens
        if (price?.estimated) contextSavings.estimated++
      }
      const afterRequest = allPoints.length
      const source = compactionSource(events, index, summary)
      const time = typeof event.time === 'number' ? event.time : 0
      const row: DashboardCompaction = {
        seq: event.seq, time, source, afterRequest,
        beforeTokens: allPoints.at(-1)?.tokens ?? null, afterTokens: null,
        savedTokens,
      }
      if (source === 'acp-tool' && pending.size === 1) {
        // There is no per-summary call ID. Overlapping compress calls
        // cannot be attributed reliably, even if adjacent to a checkpoint.
        pending.values().next().value?.rows.push(row)
      } else if (source === 'acp-command' || source === 'acp-overflow' || source === 'dsh' || source === 'dsh-command') {
        row.operationSeq = event.seq
      }
      history.push(row)
      const family = source.startsWith('acp') ? 'acp' : source.startsWith('dsh') ? 'dsh' : 'unknown'
      const key = `${afterRequest}:${family}`
      const mark = marks.get(key)
      if (mark) {
        mark.count += 1
        mark.shadowed += shadowed
      } else {
        marks.set(key, { seq: event.seq, time, source: family, atPoint: afterRequest, shadowed, count: 1 })
      }
    }
  }

  const totalPoints = allPoints.length
  const peakTokens = allPoints.reduce((max, point) => Math.max(max, point.tokens), 0)
  const start = Math.max(0, totalPoints - MAX_TIMELINE_POINTS)
  const points = allPoints.slice(start)
  const compactions: DashboardCompactionMark[] = []
  for (const row of history) row.afterTokens = allPoints[row.afterRequest]?.tokens ?? null
  for (const mark of marks.values()) {
    // A pending summary is listed immediately, but cannot explain an earlier data point.
    if (mark.atPoint < start || mark.atPoint >= totalPoints) continue
    compactions.push({ ...mark, atPoint: mark.atPoint - start })
  }
  return {
    points,
    compactions,
    history,
    limits,
    totalPoints,
    peakTokens,
    contextSavings,
    totalSavedTokens: Math.max(0, contextSavings.netTokens),
    foldCount: history.length,
    usageTotals,
  }
}

function latestTitle(events: readonly SessionEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    // DSH's pinned title/format plugins append `session/title` records that
    // are not part of the base SessionEventMap; read them structurally.
    const raw = event as { type?: unknown; data?: { title?: unknown } }
    if (raw.type !== 'session/title') continue
    const title = raw.data?.title
    if (typeof title === 'string' && title.trim() !== '') return title.trim().slice(0, 160)
  }
  return undefined
}

function titleOf(session: Pick<Session, 'id' | 'header'>, events: readonly SessionEvent[]): string {
  const recorded = latestTitle(events)
  if (recorded !== undefined) return recorded
  const cwd = session.header?.cwd
  if (typeof cwd === 'string' && cwd !== '') {
    const leaf = cwd.split(/[\\/]/).filter((segment) => segment !== '').pop()
    if (leaf !== undefined) return leaf
  }
  return String(session.id).slice(0, 8)
}

function summaryOf(session: Session): { summary: DashboardSessionSummary; events: readonly SessionEvent[] } {
  const events = session.snapshotEvents()
  let updatedAt = session.header?.createdAt ?? 0
  const last = events[events.length - 1]
  if (last !== undefined && typeof last.time === 'number') updatedAt = last.time
  return {
    events,
    summary: {
      id: String(session.id),
      title: titleOf(session, events),
      updatedAt,
      cwd: typeof session.header?.cwd === 'string' ? session.header.cwd : null,
    },
  }
}

function viewBlock(block: CompressionBlock): DashboardBlock {
  const originalTokens = positiveInt(block.compressedTokens)
  const summaryTokens = positiveInt(defaultCountTokens(block.summary ?? ''))
  return {
    blockId: block.blockId,
    tier: block.tier,
    originalTokens,
    summaryTokens,
    savedTokens: Math.max(0, originalTokens - summaryTokens),
    msgs: Array.isArray(block.effectiveMessageIds) ? block.effectiveMessageIds.length : 0,
    topic: typeof block.topic === 'string' ? block.topic : '',
    createdAt: positiveInt(block.createdAt),
    retired: block.retired === true,
  }
}

function viewBlocks(blocks: readonly CompressionBlock[]): DashboardBlock[] {
  return blocks
    .filter((block) => block.active)
    .map(viewBlock)
    .sort((a, b) => a.createdAt - b.createdAt || a.blockId.localeCompare(b.blockId))
}

function averageHitPct(points: readonly DashboardTimelinePoint[]): number | null {
  let sum = 0
  let count = 0
  for (const point of points) {
    if (point.hitPct === null) continue
    sum += point.hitPct
    count += 1
  }
  return count === 0 ? null : sum / count
}

function hostService<T>(ctx: Context, name: string): T | undefined {
  try {
    const get = (ctx as unknown as { get?: (key: string) => unknown }).get
    return typeof get === 'function' ? (get.call(ctx, name) as T | undefined) : undefined
  } catch {
    return undefined
  }
}

// An owner can select a tab after its Agent and Session have been evicted.
// Use the host's read-only data API exclusively. Opening in write mode would
// repair interrupted turns and publish a new live Session on some hosts.
async function storedHistory(ctx: Context, id: string) {
  if (!/^[\w-][\w.-]{0,159}$/.test(id)) return undefined
  const service = hostService<{
    open(id: string, options: { mode: 'read' }): Promise<{
      header: Session['header']
      readEvents(): Promise<readonly SessionEvent[]>
    }>
  }>(ctx, 'sessionData')
  try {
    const data = await service?.open(id, { mode: 'read' })
    if (!data || String(data.header.id) !== id) return undefined
    return { id: data.header.id, header: data.header, events: await data.readEvents() }
  } catch {
    return undefined
  }
}

/**
 * Compute the Dashboard payload. Read-only: never calls the model and never
 * appends events. The snapshot intentionally includes all live Sessions (not
 * just the selected one) so the sidebar page can switch between open chats.
 */
export async function collectDashboardSnapshot(
  ctx: Context,
  env: ToolEnvironment,
  requestedSessionId?: string,
): Promise<DashboardSnapshot> {
  const sessionsService = hostService<{
    list?: () => Session[]
    get?: (id: string) => Session | undefined
  }>(ctx, 'sessions')
  const agentsService = hostService<{ list?: () => Agent[] }>(ctx, 'agents')

  let live: Session[] = []
  try {
    live = typeof sessionsService?.list === 'function' ? sessionsService.list() : []
  } catch {
    live = []
  }
  let agents: Agent[] = []
  try {
    agents = typeof agentsService?.list === 'function' ? agentsService.list() : []
  } catch {
    agents = []
  }

  const withSummary = live.map(summaryOf).sort((a, b) => b.summary.updatedAt - a.summary.updatedAt)
  const sessions = withSummary.slice(0, MAX_SESSIONS).map((entry) => entry.summary)
  const target = requestedSessionId ?? withSummary[0]?.summary.id
  let liveSession = live.find((session) => String(session.id) === target)
  if (!liveSession && requestedSessionId !== undefined) {
    try {
      liveSession = sessionsService?.get?.(requestedSessionId)
    } catch {
      // The tab can outlive a closed session. Never substitute another chat's history.
      liveSession = undefined
    }
  }
  const stored = !liveSession && requestedSessionId !== undefined ? await storedHistory(ctx, requestedSessionId) : undefined
  const selected = liveSession ?? stored
  if (!selected || String(selected.id) !== target) {
    return { generatedAt: Date.now(), sessions, selectedId: null, session: null }
  }

  const selectedSummary = withSummary.find((entry) => entry.summary.id === String(selected.id))
  const events = selectedSummary?.events ?? stored?.events ?? liveSession?.snapshotEvents() ?? []
  const title = titleOf(selected, events)
  const agent = liveSession && agents.find((candidate) => {
    try {
      return String(candidate.id) === String(selected.id) || String(candidate.session?.id) === String(selected.id)
    } catch {
      return false
    }
  })

  const nativeConfig = nativeConfigFor(agent, env)
  const timeline = buildSessionTimeline(events, nativeConfig)
  const latestHitPct = timeline.points.at(-1)?.hitPct ?? null
  const avgHitPct = averageHitPct(timeline.points)
  const state = liveSession && env.store.stateFor(liveSession)
  let pressure: DashboardSession['pressure'] = null
  let breakdown: DashboardBreakdown | null = null
  let blocks = state ? viewBlocks(state.blocks) : []

  if (agent && liveSession && state) {
    try {
      const surface = surfaceEventsOf(liveSession)
      const toolNames = buildToolCallIndex(surface)
      const coreMessages = allLogMessages(liveSession)
      const surfaceMessages = surfaceCoreMessages(surface, toolNames)
      const tokenCount = resolveTokenCount(agent, surfaceMessages)
      const window = await resolveEffectiveWindow(env, agent)
      const config = kernelConfigFor({ ...env, modelContextLimit: window.limit })
      const turn = env.kernel.processTurn({ messages: coreMessages, state, config, tokenCount })
      blocks = viewBlocks(turn.state.blocks)
      // The kernel needs the full log for block references. Count only visible
      // messages here. DSH can replace an ACP checkpoint while its ledger entry
      // stays active, so read both kinds of summary directly from the surface.
      const checkpoints = surface.filter(isCheckpointNode)
      const checkpointIds = new Set(checkpoints.map(event => String(event.seq)))
      const summaries = checkpoints.reduce((sum, event) => sum + defaultCountTokens(extractEventText(event)), 0)
      const growth = turn.nudge?.contextBreakdown?.growth ?? 0
      const raw = computeSurfaceBreakdown(
        { ...turn.state, blocks: [] }, surfaceMessages.filter(message => !checkpointIds.has(message.id)),
        tokenCount, Math.round(Number.isFinite(growth) ? growth : 0),
      )
      breakdown = {
        ...raw, summaries,
        total: raw.system + raw.tool + raw.text + raw.code + summaries,
      }
      pressure = {
        tokens: tokenCount,
        usagePct: window.limit > 0 ? (tokenCount / window.limit) * 100 : null,
        window: {
          limit: window.limit,
          rawLimit: window.rawLimit ?? window.limit,
          outputReserved: window.outputReserved ?? 0,
          source: window.source,
          provider: window.provider ?? null,
          model: window.model ?? null,
          probeFailed: window.probeFailed === true,
        },
        thresholds: {
          minPct: config.nudge.minContextLimitPct,
          maxPct: config.nudge.maxContextLimitPct,
          emergencyPct: config.nudge.emergencyThresholdPct,
        },
        nudgeActive: turn.nudge === undefined ? null : turn.nudge.shouldInject === true,
      }
    } catch {
      // Keep the history/blocks view available even if the live status
      // pipeline fails for one session; the Dashboard must stay read-only and
      // non-fatal.
      pressure = null
    }
  }

  const limits = currentLimits(timeline.limits, nativeConfig, agent, pressure?.window)
  let manualGuides: DashboardSession['manualGuides']
  if (!pressure) {
    try {
      const limit = env.explicitModelContextLimit
      if (limit !== undefined && limit > 0) {
        const { nudge } = kernelConfigFor({ ...env, modelContextLimit: limit })
        manualGuides = {
          window: { limit, source: 'explicit' },
          thresholds: {
            minPct: nudge.minContextLimitPct,
            maxPct: nudge.maxContextLimitPct,
            emergencyPct: nudge.emergencyThresholdPct,
          },
        }
      }
    } catch {
      // Reading a disposed settings source must not hide the session history.
    }
  }
  const sessionView: DashboardSession = {
    id: String(selected.id),
    title,
    cwd: typeof selected.header?.cwd === 'string' ? selected.header.cwd : null,
    available: agent !== undefined && pressure !== null,
    reason: agent === undefined ? 'no-live-agent' : pressure === null ? 'status-unavailable' : null,
    pressure,
    ...(manualGuides ? { manualGuides } : {}),
    breakdown,
    blocks,
    stats: {
      activeBlocks: blocks.filter((block) => !block.retired).length,
      savedTokens: blocks.filter((block) => !block.retired).reduce((sum, block) => sum + block.savedTokens, 0),
      latestHitPct,
      avgHitPct,
      peakTokens: timeline.peakTokens,
      totalPoints: timeline.totalPoints,
      contextSavings: timeline.contextSavings,
      totalSavedTokens: timeline.totalSavedTokens,
      foldCount: timeline.foldCount,
      usageTotals: timeline.usageTotals,
    },
    timeline: timeline.points,
    compactions: timeline.compactions,
    history: timeline.history,
    limits,
    totalPoints: timeline.totalPoints,
  }

  return {
    generatedAt: Date.now(),
    sessions,
    selectedId: String(selected.id),
    session: sessionView,
  }
}

interface RpcConnection {
  allowsRemoteAuthorities?: boolean
  rpc: {
    handle(
      path: string,
      handler: (
        endpoint: string,
        payload: unknown,
        signal: AbortSignal,
        peer?: { principal?: { kind?: string } },
      ) => Promise<unknown>,
    ): unknown
  }
}

/**
 * Register the owner-only Dashboard RPC endpoint when the host exposes the
 * connection service. Following dsh-duet, remote-authority connections are
 * refused and the request payload is bounded.
 */
export function registerDashboardRpc(ctx: Context, engine: DashboardEngine): void {
  const inject = (ctx as unknown as {
    inject?: (names: string[], callback: (scope: unknown) => unknown) => unknown
  }).inject
  if (typeof inject !== 'function') return
  inject.call(ctx, ['connection', 'webServer'], (scope) => {
    const connection = (scope as { connection?: RpcConnection }).connection
    if (connection === undefined || typeof connection.rpc?.handle !== 'function') return undefined
    connection.rpc.handle(
      DASHBOARD_RPC_PATH,
      async (endpoint, payload, signal, peer) => {
        const failure = (code: string) => ({ ok: false, error: { code, message: code, details: {} } })
        try {
          if (peer?.principal?.kind !== 'owner' || connection.allowsRemoteAuthorities) {
            return failure('forbidden')
          }
          if (endpoint !== 'api' || signal.aborted) return failure('invalid')
          const body = payload === undefined || payload === null ? {} : payload
          const encoded = JSON.stringify(body)
          if (encoded === undefined || Buffer.byteLength(encoded) > 4096) return failure('invalid')
          const request = body as { action?: unknown; sessionId?: unknown }
          if (request.action !== undefined && request.action !== 'dashboard') return failure('invalid')
          if (
            request.sessionId !== undefined
            && (typeof request.sessionId !== 'string'
              || request.sessionId.length === 0
              || request.sessionId.length > 160)
          ) {
            return failure('invalid')
          }
          const value = await engine.dashboardSnapshot(
            typeof request.sessionId === 'string' ? request.sessionId : undefined,
          )
          return { ok: true, value }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const logger = (ctx as unknown as { logger?: { warn?: (message: string) => void } }).logger
          logger?.warn?.(`dsh-proactive-compaction dashboard RPC failed: ${message}`)
          return failure('internal')
        }
      },
    )
    return undefined
  })
}
