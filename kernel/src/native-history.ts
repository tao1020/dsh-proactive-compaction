import { nativeCore, nativeFailure, type HistoryPlan } from "./native.js";
import type { CompressionBlock, CoreMessage } from "./types.js";

// Exact decimal ids only. Do not coerce sub-ids, zero-padded ids, re-stamped
// ledger rows, or rendered summaries into the append-only sequence dialect.
function seq(id: string): number {
  const n = Number(id);
  return Number.isInteger(n) && n >= 0 && n <= 0xffffffff && String(n) === id ? n : -1;
}

export function planHistory(messages: CoreMessage[], active: CompressionBlock[], pairs?: Uint32Array): HistoryPlan | undefined {
  const n = messages.length;
  if (n < 256 || active.length === 0) return;
  const api = nativeCore();
  if (!api) return;
  const ids = new Uint32Array(n);
  const links = new Uint32Array(n);
  const results = new Map<string, number>();
  let previous = -1;
  for (let i = 0; i < n; i++) {
    const m = messages[i]!;
    const id = seq(m.id);
    if (id <= previous || id > 4 * n || m.ledgerSeq !== undefined) return;
    ids[i] = previous = id;
    if (m.role === "assistant") links[i] = 1;
    if (!pairs && m.contentType === "tool-result" && typeof m.toolCallId === "string" && !results.has(m.toolCallId)) {
      results.set(m.toolCallId, i);
    }
  }
  // 0 = not assistant; 1 = assistant; result position + 2 = paired call.
  if (pairs) {
    for (let i = 0; i < pairs.length; i += 2) links[pairs[i]!] = pairs[i + 1]! + 2;
  } else {
    for (let i = 0; i < n; i++) {
      const m = messages[i]!;
      if (m.role !== "assistant" || m.contentType !== "tool-call" || typeof m.toolCallId !== "string") continue;
      const end = results.get(m.toolCallId);
      if (end !== undefined) links[i] = end + 2;
    }
  }
  let size = 2 * active.length;
  for (const b of active) size += b.effectiveMessageIds.length + (b.directMessageIds?.length ?? 0);
  if (size > 8 * n) return;
  const blocks = new Uint32Array(size);
  let k = 0;
  for (const b of active) {
    blocks[k++] = b.effectiveMessageIds.length;
    blocks[k++] = b.directMessageIds?.length ?? 0;
    for (const list of [b.effectiveMessageIds, b.directMessageIds ?? []]) {
      for (const raw of list) {
        const id = seq(raw);
        if (id < 0) return;
        blocks[k++] = id;
      }
    }
  }
  try {
    return api.planHistory(ids, blocks, links);
  } catch (error) {
    nativeFailure(error);
    return;
  }
}
