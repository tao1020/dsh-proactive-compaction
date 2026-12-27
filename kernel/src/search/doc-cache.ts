/**
 * Per-doc derived features, memoized across search calls.
 *
 * A search over the compressed history re-scores the SAME immutable docs on
 * every call — compressed block summaries and folded message text never
 * change. Without this cache, every search_context call re-tokenized the
 * entire corpus (segmenter pass ≈ 0.1–0.6s/MB cold, content-dependent) plus
 * re-lowercased it and rebuilt the bigram set for each channel: a 5MB session
 * cost seconds PER CALL, growing linearly with session length. With the cache
 * a corpus that fits is indexed once; later searches reuse the features.
 *
 * A text has one LRU slot: JS features OR an immutable native index. Both
 * count against the source-character cap (8 Mi by default). The native
 * entries also share a 256 MiB payload budget. An active native search
 * batches handles at 16 MiB plus at most one document. Neither cap bounds
 * RSS: GC may lag and TS features are billed only by source length. A full
 * scan larger than either cap can evict every entry before its next use.
 *
 * The cap is MODULE-GLOBAL — setDocCacheCap() sets process-wide state shared
 * by every acp-kernel consumer in the process. Fine while one consumer runs
 * per process; a per-scope cache (keyed by doc ref) would let a host scope a
 * cap to one session instead (see #227).
 *
 * Hosts can drop the cache's references with clearDocFeatures().
 */

import { indexCjkTokens, charBigrams, tfMap } from "./tokenizer.js";
import type { IndexedDoc, NativeCore } from "../native.js";

export interface DocFeatures {
  /** Stemmed term frequencies (BM25 channel). */
  tf: Map<string, number>;
  /** Total term count (BM25 length normalization). */
  len: number;
  /** Lower-cased text (substring + fuzzy channels). */
  lower: string;
  /** Unique char bigrams of `lower` (fuzzy channel). */
  grams: Set<string>;
}

const DEFAULT_CAP_CHARS = 8 * 1024 * 1024;
let capChars = DEFAULT_CAP_CHARS;
const MAX_INDEX_BYTES = 256 * 1024 * 1024;
const cache = new Map<string, DocFeatures | IndexedDoc>();
let cachedChars = 0;
let cachedBytes = 0;

export function nativeIndexBytes(): number {
  return cachedBytes;
}

function build(text: string): DocFeatures {
  const tf = tfMap(text, true);
  let len = 0;
  for (const v of tf.values()) len += v;
  const lower = text.toLowerCase();
  return { tf, len, lower, grams: new Set(charBigrams(lower)) };
}

function trim(): void {
  while ((cachedChars > capChars || cachedBytes > MAX_INDEX_BYTES) && cache.size) {
    const key = cache.keys().next().value!;
    const item = cache.get(key)!;
    if ("bytes" in item) cachedBytes -= item.bytes;
    cachedChars -= key.length;
    cache.delete(key);
  }
}

function remember<T extends DocFeatures | IndexedDoc>(text: string, item: T): T {
  const bytes = "bytes" in item ? item.bytes : 0;
  if (!text || text.length > capChars || bytes > MAX_INDEX_BYTES) return item;
  const old = cache.get(text);
  if (old) {
    cache.delete(text);
    if ("bytes" in old) cachedBytes -= old.bytes;
  } else cachedChars += text.length;
  cache.set(text, item);
  cachedBytes += bytes;
  trim();
  return item;
}

export function docFeatures(text: string): DocFeatures {
  const hit = cache.get(text);
  return remember(text, hit && "tf" in hit ? hit : build(text));
}

// Check the whole corpus before replacing any cached TS entries. A clipped
// emoji near the end must not force two index rebuilds on every search.
export function canIndex(text: string): boolean {
  const hit = cache.get(text);
  return !!(hit && "handle" in hit) || !/[\ud800-\udfff]/u.test(text);
}

export function indexedDoc(text: string, api: NativeCore): IndexedDoc {
  const hit = cache.get(text);
  if (hit && "handle" in hit) return remember(text, hit);
  const lower = text.toLowerCase();
  return remember(text, api.indexText(lower, indexCjkTokens(lower)));
}

/** Drop all cached features (e.g. on session shutdown/switch). */
export function clearDocFeatures(): void {
  cache.clear();
  cachedChars = 0;
  cachedBytes = 0;
}

/**
 * Set the cache cap in source chars. Docs larger than the cap are never
 * cached. Infinity removes only the character cap, not the payload cap.
 * Also used by tests to exercise eviction.
 */
export function setDocCacheCap(chars: number): void {
  capChars = Math.max(1, chars);
  trim();
}

/** Cache occupancy — for diagnostics. */
export function docCacheInfo(): { entries: number; chars: number } {
  return { entries: cache.size, chars: cachedChars };
}
