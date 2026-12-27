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
import type { Context } from '@deepseek-ai/cordis';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { type ToolEnvironment } from './tools.ts';
export declare const DASHBOARD_RPC_PATH = "/dsh-proactive-compaction";
interface DashboardLimits {
    provider?: string;
    model?: string;
    modelWindow: number | null;
    nativeThreshold: number | null;
    nativeStatus: 'current' | 'estimated' | 'disabled' | 'unknown';
}
export interface DashboardTimelinePoint extends DashboardLimits {
    seq: number;
    time: number;
    /** Request input tokens (uncached + cacheRead + cacheWrite). */
    tokens: number;
    input: number;
    /** A cache-only measurement is useful for the chart, but cannot be priced. */
    inputMissing?: true;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    /** cacheRead / tokens * 100, or null when the provider reported no cache fields. */
    hitPct: number | null;
}
type CompactionSource = 'acp' | 'acp-tool' | 'acp-command' | 'acp-overflow' | 'dsh' | 'dsh-command' | 'unknown';
interface DashboardCompaction {
    seq: number;
    /** Shared by all summaries in a proven operation. Omitted for ambiguous histories. */
    operationSeq?: number;
    time: number;
    source: CompactionSource;
    /** Count of metered requests before this summary, not a tool call count. */
    afterRequest: number;
    beforeTokens: number | null;
    afterTokens: number | null;
    /** Estimate for this summary only. Never derive it from adjacent requests. */
    savedTokens: number | null;
}
export interface DashboardCompactionMark {
    seq: number;
    time: number;
    /** Index into the returned (sliced) timeline where this fold becomes visible. */
    atPoint: number;
    shadowed: number;
    source: 'acp' | 'dsh' | 'unknown';
    count: number;
}
interface DashboardContextSavings {
    /** Signed change in context size due to summary replacements, not billed usage. */
    netTokens: number;
    /** Summaries without a usable original price or a reliable replacement. */
    missing: number;
    /** Legacy entries priced from summary text alone. */
    estimated: number;
}
interface DashboardUsage {
    /** Calls with both input and output counters. */
    requests: number;
    missingRequests: number;
    /** Uncached input only. A cache bucket stays null until reported. */
    input: number;
    cacheRead: number | null;
    cacheWrite: number | null;
    output: number;
    total: number;
}
export interface DashboardTimeline {
    points: DashboardTimelinePoint[];
    compactions: DashboardCompactionMark[];
    history: DashboardCompaction[];
    limits: DashboardLimits;
    /** Number of usage points before slicing (the chart shows the latest slice). */
    totalPoints: number;
    peakTokens: number;
    contextSavings: DashboardContextSavings;
    /** Non-negative legacy display value. Use contextSavings to distinguish growth from missing data. */
    totalSavedTokens: number;
    foldCount: number;
    usageTotals: {
        main: DashboardUsage;
        summary: DashboardUsage;
    };
}
export interface DashboardSessionSummary {
    id: string;
    title: string;
    updatedAt: number;
    cwd: string | null;
}
export interface DashboardBlock {
    blockId: string;
    tier: number;
    originalTokens: number;
    summaryTokens: number;
    savedTokens: number;
    msgs: number;
    topic: string;
    createdAt: number;
    retired: boolean;
}
export interface DashboardWindow {
    limit: number;
    rawLimit: number;
    outputReserved: number;
    source: string;
    provider: string | null;
    model: string | null;
    probeFailed: boolean;
}
export interface DashboardBreakdown {
    system: number;
    tool: number;
    text: number;
    code: number;
    summaries: number;
    /** Estimated visible text only. DSH's projected request size is in pressure.tokens. */
    total: number;
    growth: number;
}
export interface DashboardSession {
    id: string;
    title: string;
    cwd: string | null;
    /** False when the session has no live Agent handle or pressure is unavailable. */
    available: boolean;
    reason: string | null;
    pressure: {
        tokens: number;
        usagePct: number | null;
        window: DashboardWindow;
        thresholds: {
            minPct: number;
            maxPct: number;
            emergencyPct: number;
        };
        nudgeActive: boolean | null;
    } | null;
    /** Only an explicit budget can be shown without resolving a live model's output reservation. */
    manualGuides?: {
        window: {
            limit: number;
            source: 'explicit';
        };
        thresholds: NonNullable<DashboardSession['pressure']>['thresholds'];
    };
    breakdown: DashboardBreakdown | null;
    blocks: DashboardBlock[];
    stats: {
        activeBlocks: number;
        savedTokens: number;
        latestHitPct: number | null;
        avgHitPct: number | null;
        peakTokens: number;
        totalPoints: number;
        contextSavings: DashboardContextSavings;
        totalSavedTokens: number;
        foldCount: number;
        usageTotals: DashboardTimeline['usageTotals'];
    };
    timeline: DashboardTimelinePoint[];
    compactions: DashboardCompactionMark[];
    history: DashboardCompaction[];
    limits: DashboardLimits;
    totalPoints: number;
}
export interface DashboardSnapshot {
    generatedAt: number;
    sessions: DashboardSessionSummary[];
    selectedId: string | null;
    session: DashboardSession | null;
}
export interface DashboardEngine {
    /** Read-only snapshot for the given session (or the most recently active one). */
    dashboardSnapshot(sessionId?: string): Promise<DashboardSnapshot>;
}
interface NativePolicy {
    thresholdRatio?: number;
    headroomTokens?: number;
    retainTail?: boolean;
    retainTokens?: number;
    retainRatio?: number;
    summarizationProvider?: string;
    maxTokens?: number;
    minSummaryTokens?: number;
}
interface NativeConfig extends NativePolicy {
    auto: boolean;
    modelPolicies?: readonly (NativePolicy & {
        provider: string;
        model: string;
    })[];
}
/**
 * Rebuild the per-request context trajectory from durable session events.
 * `assistant/message` carries the provider-reported TokenUsage; input counts
 * are disjoint, so total request input = inputTokens + cacheRead + cacheWrite.
 */
export declare function buildSessionTimeline(events: readonly SessionEvent[], config?: NativeConfig): DashboardTimeline;
/**
 * Compute the Dashboard payload. Read-only: never calls the model and never
 * appends events. The snapshot intentionally includes all live Sessions (not
 * just the selected one) so the sidebar page can switch between open chats.
 */
export declare function collectDashboardSnapshot(ctx: Context, env: ToolEnvironment, requestedSessionId?: string): Promise<DashboardSnapshot>;
/**
 * Register the owner-only Dashboard RPC endpoint when the host exposes the
 * connection service. Following dsh-duet, remote-authority connections are
 * refused and the request payload is bounded.
 */
export declare function registerDashboardRpc(ctx: Context, engine: DashboardEngine): void;
export {};
