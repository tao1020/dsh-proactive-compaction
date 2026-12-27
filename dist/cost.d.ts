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
import type { SessionEvent } from '@deepseek-ai/dsh-session';
/** Provider-reported usage totals (see module note for the bucket contract). */
export interface SessionUsageStats {
    /** assistant/message events in the log. */
    assistantCalls: number;
    /** assistant/message events carrying a usable usage record. */
    calls: number;
    /** assistant/message events with absent or unusable usage. */
    missingCalls: number;
    uncachedInputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    /** Calls with a reported cache-read bucket. */
    cacheCalls: number;
    totalTokens: number;
    derivedCalls: number;
    /** Prompt minus cache hits on calls with cache-read data. */
    cacheMissTokens: number;
    /** Cache hit rate over complete-cache calls; null when no cache data. */
    hitPct: number | null;
}
export interface EstimatedTokens {
    count: number;
    tokens: number;
}
export interface SessionCostStats {
    usage: SessionUsageStats;
    nudges: EstimatedTokens;
    summaries: EstimatedTokens;
    repeatReads: EstimatedTokens;
}
/** Read one provider report for status and the dashboard. A partial input
 * reading can still be plotted, but cannot establish a complete call total. */
export declare function readTokenUsage(value: unknown): {
    input: number | null;
    output: number | null;
    cacheRead: number | null;
    cacheWrite: number | null;
    total: null;
    derived: boolean;
} | {
    input: number;
    output: number;
    cacheRead: number | null;
    cacheWrite: number | null;
    total: number;
    derived: boolean;
};
/** Aggregate provider usage, nudge echoes, summaries and post-compaction repeat reads. */
export declare function sessionCostStats(events: readonly SessionEvent[]): SessionCostStats;
/** Render the two status lines (actual provider usage + estimated overhead). */
export declare function formatCostLines(stats: SessionCostStats): string[];
