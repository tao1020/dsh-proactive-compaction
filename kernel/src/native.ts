import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lstatSync } from "node:fs";

export interface IndexedDoc {
  handle: object;
  bytes: number;
}

export interface HistoryPlan {
  covered: Uint8Array;
  anchors: Uint32Array;
  safe: Uint32Array;
}

export interface NativeCore {
  apiVersion(): number;
  countTokens(text: string): number;
  indexText(lower: string, cjk: string[]): IndexedDoc;
  planHistory(ids: Uint32Array, blocks: Uint32Array, links: Uint32Array): HistoryPlan;
  splitPairs(pairs: Uint32Array, folded: Uint8Array): Uint32Array;
  queryStats(docs: object[], terms: string[], df: Uint32Array): number;
  scoreBatch(docs: object[], terms: string[], grams: Uint32Array, idf: Float64Array,
             scores: Float64Array, start: number, stats?: { df: Uint32Array; average: number }): void;
  rank(scores: Float64Array, weights: Float64Array, options: { mode: number; minimum: number; limit: number }): number[];
}

const mode = process.env.ACP_NATIVE ?? "auto";
let binding: NativeCore | null | undefined;
let reason: "disabled" | "unavailable" | "incompatible" | "runtime" | undefined;

// Resolve relative to the ESM file, never the host's cwd, PATH, or NODE_PATH.
// In a checkout the kernel is a separate package; the plugin inlines it.
function load(): NativeCore {
  const loadFile = createRequire(import.meta.url);
  let root = dirname(dirname(fileURLToPath(import.meta.url)));
  if (loadFile(join(root, "package.json")).name === "acp-kernel") root = dirname(root);
  if (loadFile(join(root, "package.json")).name !== "dsh-proactive-compaction") {
    throw new Error("Not an ACP plugin package");
  }
  const dir = join(root, "native");
  const file = join(dir, `acp-${process.platform}-${process.arch}.node`);
  if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) throw new Error("Invalid ACP binary path");
  const api: NativeCore = loadFile(file);
  if (api.apiVersion?.() !== 2 || typeof api.rank !== "function" ||
      typeof api.queryStats !== "function" || typeof api.scoreBatch !== "function" ||
      typeof api.planHistory !== "function" || typeof api.splitPairs !== "function" ||
      typeof api.indexText !== "function" || api.countTokens?.("A中😺") !== 2) {
    reason = "incompatible";
    throw new Error("Incompatible ACP native module");
  }
  return api;
}

export function nativeCore(): NativeCore | null {
  if (binding !== undefined) return binding;
  if (mode === "off") {
    reason = "disabled";
    return (binding = null);
  }
  try {
    return (binding = load());
  } catch (error) {
    if (mode === "required") throw error;
    reason ??= "unavailable";
    return (binding = null);
  }
}

// No session text in diagnostics. Disable a faulty binding for this process;
// all callers can replay the pure operation from the original JS inputs.
export function nativeFailure(error: unknown): void {
  if (mode === "required") throw error;
  binding = null;
  reason = "runtime";
}

export function nativeStatus() {
  return { engine: nativeCore() ? "rust" : "typescript", reason } as const;
}
