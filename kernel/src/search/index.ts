/**
 * searchBlocks — public search entry point.
 *
 * Scores a unified document set (block summaries + historical messages)
 * and returns ranked results. The model uses search to cheaply locate
 * detail that compression folded into summaries, then decompresses the
 * owning block for the full content.
 *
 * Two entry points:
 *  - searchBlocks()      — sync. Works for all lexical algorithms.
 *  - searchBlocksAsync() — async. Also supports embedding-based semantic
 *                          algorithms whose score() returns a Promise.
 */

import type { CompressionState, CompressionBlock } from "../types.js";
import { getSearchAlgorithm } from "./registry.js";
import type { SearchDoc, ScoredBlock, MessageInput } from "./types.js";
import type { SearchResult, SearchOptions, RoleWeights } from "./types.js";
import { clampPrefix, clampWindow } from "../truncate.js";
import { DEFAULT_ALGORITHM, DEFAULT_ROLE_WEIGHTS } from "./types.js";
import { nativeCore, nativeFailure } from "../native.js";
import { canIndex, indexedDoc } from "./doc-cache.js";
import { tokenize } from "./tokenizer.js";
import { bm25Algorithm } from "./algorithms/bm25.js";
import { fuzzyAlgorithm, queryGrams } from "./algorithms/fuzzy.js";
import { hybridAlgorithm } from "./algorithms/hybrid.js";

/** Build SearchDoc[] from all blocks (active AND inactive) of the state. */
export function blockDocs(state: CompressionState): SearchDoc[] {
  return state.blocks.map((b: CompressionBlock): SearchDoc => ({
    kind: "block",
    ref: b.blockId,
    text: `${b.topic ?? ""} ${b.summary ?? ""}`,
    title: b.topic ?? b.blockId,
    blockId: b.blockId,
    tier: b.tier ?? 1,
    tokens: b.compressedTokens,
  }));
}

/**
 * Build SearchDoc[] from historical messages supplied by the host. The host
 * (pai-acp) reads these from the append-only session log — they include the
 * original text of messages that compression later folded into block summaries.
 *
 * `ownerOf(ref)` maps a message ref to the block id that compressed it, so a
 * message hit tells the model exactly which block to decompress for detail.
 */
export function messageDocs(msgs: MessageInput[]): SearchDoc[] {
  return msgs.map((m): SearchDoc => ({
    kind: "message",
    ref: m.ref,
    text: m.text,
    title: `${m.role}: ${clampPrefix(m.text, 60)}`,
    role: m.role,
    blockId: m.blockId,
    tier: m.tier,
    tokens: m.tokens,
  }));
}

function roleWeight(doc: SearchDoc, rw: Required<RoleWeights>): number {
  if (doc.kind !== "message") return rw.block;
  return doc.role === "user" ? rw.user : doc.role === "assistant" ? rw.assistant : rw.tool;
}

// UTF-8 cannot round-trip a lone JS surrogate. Use the reference scorer for
// that corpus, and for duplicate refs (whose last document wins by design).
const loneSurrogate = /[\ud800-\udfff]/u;
function rankNative(docs: SearchDoc[], query: string, mode: number, rw: Required<RoleWeights>,
                    minimum: number, limit: number): number[] | undefined {
  if (mode < 0 || !Number.isSafeInteger(limit) || limit < 0 || !Number.isFinite(minimum)) return;
  const api = nativeCore();
  if (!api || loneSurrogate.test(query)) return;
  const n = docs.length;
  const refs = new Set<string>();
  const weights = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const doc = docs[i]!;
    if (refs.has(doc.ref) || !canIndex(doc.text)) return;
    refs.add(doc.ref);
    weights[i] = roleWeight(doc, rw);
    if (!Number.isFinite(weights[i])) return;
  }
  const terms = mode === 2 ? [] : tokenize(query, { stem: true });
  const grams = mode === 1 ? new Uint32Array() : Uint32Array.from(queryGrams(query),
    (g) => (g.charCodeAt(0) << 16) | g.charCodeAt(1));
  const idf = new Float64Array(n + 1);
  if (terms.length) {
    for (let df = 1; df <= n; df++) idf[df] = Math.log(1 + (n - df + 0.5) / (df + 0.5));
  }
  try {
    // Do not pin an unbounded set of evicted indexes until the end of a
    // search. Close each batch at 16 MiB (plus at most one document). Count
    // repeated handles conservatively. Normal searches need only one batch.
    const scores = new Float64Array(2 * n);
    const df = new Uint32Array(terms.length);
    const ends: number[] = [];
    let total = 0, bytes = 0;
    let handles: object[] = [];
    for (let i = 0; i < n; i++) {
      const item = indexedDoc(docs[i]!.text, api);
      handles.push(item.handle);
      bytes += item.bytes;
      if (bytes < 16 * 1024 * 1024 && i + 1 < n) continue;
      // Only BM25 needs corpus statistics. Fuzzy-only batches can be
      // scored immediately, even when their indexes will not fit the LRU.
      if (!terms.length || (i + 1 === n && !ends.length)) {
        api.scoreBatch(handles, terms, grams, idf, scores, i + 1 - handles.length);
      } else {
        total += api.queryStats(handles, terms, df);
        ends.push(i + 1);
        if (i + 1 === n) break; // Score this batch without revisiting the LRU.
      }
      handles = [];
      bytes = 0;
    }
    // Only earlier batches require a second lookup. Use global document
    // frequencies, average length and a single final top K.
    for (let b = ends.length - 1; b >= 0; b--) {
      const start = ends[b - 1] ?? 0;
      if (ends[b] !== n) {
        for (let i = start; i < ends[b]!; i++) handles.push(indexedDoc(docs[i]!.text, api).handle);
      }
      api.scoreBatch(handles, terms, grams, idf, scores, start, { df, average: total / n });
      handles = [];
    }
    return api.rank(scores, weights, { mode, minimum, limit: Math.min(limit, n) });
  } catch (error) {
    nativeFailure(error);
    return;
  }
}

function runSearch(
  docs: SearchDoc[],
  query: string,
  options: SearchOptions,
): SearchResult[] | Promise<SearchResult[]> {
  const limit = options.limit ?? 10;
  const previewLength = options.previewLength ?? 200;
  const minScore = options.minScore ?? 0.01;
  const algoName = options.algorithm ?? DEFAULT_ALGORITHM;
  const rw = { ...DEFAULT_ROLE_WEIGHTS, ...options.roleWeights };

  const algo = getSearchAlgorithm(algoName);
  if (!algo) return [];
  if (docs.length === 0) return [];

  const result = (doc: SearchDoc, score: number): SearchResult => ({
    kind: doc.kind, ref: doc.ref, blockId: doc.blockId, tier: doc.tier ?? 1,
    score, title: doc.title, preview: makePreview(doc.text, query, previewLength),
    role: doc.role, tokens: doc.tokens,
  });
  // Identity matters: a host may replace a built-in by registering its name.
  const mode = algo === hybridAlgorithm ? 0 : algo === bm25Algorithm ? 1 : algo === fuzzyAlgorithm ? 2 : -1;
  const ranked = rankNative(docs, query, mode, rw, minScore, limit);
  if (ranked) {
    const hits: SearchResult[] = [];
    for (let i = 0; i < ranked.length; i += 2) hits.push(result(docs[ranked[i]!]!, ranked[i + 1]!));
    return hits;
  }

  const buildResults = (raw: ScoredBlock[]): SearchResult[] => {
    const byRef = new Map(docs.map((d) => [d.ref, d]));
    const hits: { doc: SearchDoc; score: number }[] = [];
    for (const s of raw) {
      const doc = byRef.get(s.ref);
      if (!doc) continue;
      const score = s.score * roleWeight(doc, rw);
      if (score >= minScore) hits.push({ doc, score });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => result(s.doc, s.score));
  };
  const scored = algo.score(docs, query);
  return scored instanceof Promise ? scored.then(buildResults) : buildResults(scored);
}

/** Sync entry — throws for async algorithms. Pass docs from blockDocs() + messageDocs(). */
export function searchBlocks(
  docs: SearchDoc[],
  query: string,
  options: SearchOptions = {},
): SearchResult[] {
  const result = runSearch(docs, query, options);
  if (result instanceof Promise) {
    throw new Error(
      `searchBlocks: algorithm "${options.algorithm ?? DEFAULT_ALGORITHM}" is async (e.g. semantic). Use searchBlocksAsync() instead.`,
    );
  }
  return result;
}

export {
  clearDocFeatures,
  docCacheInfo,
  docFeatures,
  setDocCacheCap,
} from "./doc-cache.js";
export type { DocFeatures } from "./doc-cache.js";

export async function searchBlocksAsync(
  docs: SearchDoc[],
  query: string,
  options: SearchOptions = {},
): Promise<SearchResult[]> {
  return await runSearch(docs, query, options);
}

/**
 * Preview centered on the first query-term hit (case-insensitive).
 * Falls back to the head when no term hits.
 */
function makePreview(text: string, query: string, len: number): string {
  if (!text) return "";
  const words = query.toLowerCase().trim().split(/\s+/);
  // Prefer longer terms in query order. A single character may be the only literal hit.
  const terms = words
    .filter((t) => t.length > 1)
    .concat(words.filter((t) => t.length === 1));
  if (terms.length === 0) return clampPrefix(text, len);

  const lower = text.toLowerCase();
  let hitIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx >= 0) {
      hitIdx = idx;
      break;
    }
  }

  if (hitIdx < 0) return clampPrefix(text, len);

  const half = Math.max(0, Math.floor(len / 2) - 10);
  const start = Math.max(0, hitIdx - half);
  const end = Math.min(text.length, start + len);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return prefix + clampWindow(text, start, end).trim() + suffix;
}
