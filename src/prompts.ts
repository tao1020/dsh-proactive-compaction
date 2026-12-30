/**
 * M4 — configurable prompt templates: the per-stage model-visible texts
 * (nudge frames, range table, system prompt, tool descriptions) rendered from
 * `config.prompts` templates with named placeholders.
 *
 * Design: docs/configurable-prompts-design.md (v4).
 * - placeholders are `{identifier}` only; literal braces like
 *   `compress({ content: [...] })` are left untouched (spaces/commas break the
 *   identifier rule);
 * - resolvePrompts merges user overrides over DEFAULT_PROMPTS per key
 *   (null/undefined → default, string → override; group-level null → whole
 *   group default for YAML hosts) and validates unknown placeholders at
 *   construction time (fail-fast, no silent typos);
 * - renderTemplate throws when a known placeholder has no value — callers
 *   must provide every value (e.g. tokens via a typeof fallback).
 * @module dsh-proactive-compaction/prompts
 */

import { COMPRESS_PHILOSOPHY, HOW_TO_COMPRESS_RULES, TIER2_DISTILL_RULES, TIER3_CONDENSE_RULES } from 'acp-kernel'

/** 用户可写值:字符串模板,或 null(= 用默认,等价于不写)。YAML 宿主写 null 是合法输入。 */
export type PromptInput = string | null

/** 按组生成"每键可选、可 null"的覆盖类型。 */
export type PromptOverride<T> = { [K in keyof T]?: PromptInput }

export interface NudgePrompts {
  /** 普通档首句。占位符:{pct}（`{philosophy}` 仍被校验器接受,但 B6 会把渲染出的哲学段摘掉——它只能经系统提示到达模型) */
  normal: string
  /** 紧急档首句。占位符:{pct}（`{philosophy}` 同上) */
  emergency: string
  /** 指导行（HOW_TO_COMPRESS_RULES）。无占位符 */
  guidance: string
  /** tier 蒸馏行。占位符:{tier} {count} {prevTier} {tokens} {seqs} {firstSeq} {lastSeq} {blocks} {firstBlock} {lastBlock}。
   *  seqs/firstSeq/lastSeq 是旧版数值展示（保留兼容）；真正可执行的边界请用稳定块 ID：
   *  blocks/firstBlock/lastBlock。 */
  tier: string
  /** 上下文分解。占位符:{system} {tool} {summaries} {code} {text} */
  breakdown: string
  /** 增长行。占位符:{growth} */
  growth: string
  /** 溢出提示。无占位符 */
  tip: string
}

export interface RangeTablePrompts {
  /** 表头。占位符:{surface} */
  header: string
  /** 标题。占位符:{count}(表格行数) */
  title: string
  /** 每行。占位符:{start} {end} {count} {tokens} */
  line: string
  /** 表尾调用语法。无占位符 */
  footer: string
}

export interface ToolPrompts {
  /** 工具描述(纯文本,无占位符) */
  compress: string
  decompress: string
  searchContext: string
  acpStatus: string
}

export interface AcpPrompts {
  readonly nudge?: PromptOverride<NudgePrompts>
  readonly rangeTable?: PromptOverride<RangeTablePrompts>
  readonly tools?: PromptOverride<ToolPrompts>
  /** 整段 system prompt 模板;`{philosophy}` 引用 kernel 的 COMPRESS_PHILOSOPHY */
  readonly systemPrompt?: PromptInput
}

/** 解析结果 —— 所有字段已填满(纯 string,无 null)、已校验。构造一次,全程复用。 */
export interface ResolvedPrompts {
  readonly nudge: NudgePrompts
  readonly rangeTable: RangeTablePrompts
  readonly tools: ToolPrompts
  /** 注意:这是【模板】(含 {philosophy}),不是渲染结果。渲染用 renderSystemPrompt。 */
  readonly systemPromptTemplate: string
}

/** 每槽允许的占位符名集合(构建期校验用)。 */
const NUDGE_ALLOWED: { [K in keyof NudgePrompts]: ReadonlySet<string> } = {
  normal: new Set(['pct', 'philosophy']),
  emergency: new Set(['pct', 'philosophy']),
  guidance: new Set(),
  tier: new Set(['tier', 'count', 'prevTier', 'tokens', 'seqs', 'firstSeq', 'lastSeq', 'blocks', 'firstBlock', 'lastBlock']),
  breakdown: new Set(['system', 'tool', 'summaries', 'code', 'text']),
  growth: new Set(['growth']),
  tip: new Set(),
}
const RANGE_TABLE_ALLOWED: { [K in keyof RangeTablePrompts]: ReadonlySet<string> } = {
  header: new Set(['surface']),
  title: new Set(['count']),
  line: new Set(['start', 'end', 'startRef', 'endRef', 'count', 'tokens', 'toolPct', 'textPct', 'media', 'composition', 'source']),
  footer: new Set(),
}
const TOOLS_ALLOWED: { [K in keyof ToolPrompts]: ReadonlySet<string> } = {
  compress: new Set(),
  decompress: new Set(),
  searchContext: new Set(),
  acpStatus: new Set(),
}
const SYSTEM_ALLOWED = new Set(['philosophy', 'howToCompressRules', 'tier2DistillRules', 'tier3CondenseRules'])

/** 校验单个模板:未知 `{ident}` → throw(带槽位路径)。默认模板开发期已核验,不重扫。 */
function validateTemplate(template: string, allowed: ReadonlySet<string>, path: string): string {
  const re = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g
  let match: RegExpExecArray | null
  while ((match = re.exec(template)) !== null) {
    const name = match[1]!
    if (!allowed.has(name)) {
      throw new Error(
        `${path} contains unknown placeholder {${name}} — allowed: ${[...allowed].join(', ') || '(none)'}`,
      )
    }
  }
  return template
}

/**
 * 纯替换。两个契约:
 * 1. 未知占位符不可能到达这里(构建期已校验);
 * 2. 已知占位符缺值 = 编程错误 → throw(绝不静默渲染空串)。
 */
export function renderTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const value = vars[name]
    if (value === undefined) {
      throw new Error(
        `renderTemplate: missing value for placeholder {${name}} in template "${template.slice(0, 60)}…"`,
      )
    }
    return String(value)
  })
}

/**
 * 逐键合并:null / undefined → 默认;字符串 → 覆盖默认(不用 spread,
 * 否则 null 会覆盖默认,与"null = 用默认"矛盾)。组级 null/undefined →
 * 整组用默认(YAML 宿主可能写 `{ nudge: null }`,W3)。
 */
function mergeGroup<T extends Record<keyof T, string>>(
  defaults: T,
  override: PromptOverride<T> | null | undefined,
  allowed: { [K in keyof T]: ReadonlySet<string> },
  path: string,
): T {
  if (override == null) return defaults
  const out = {} as { [K in keyof T]: string }
  for (const key of Object.keys(defaults) as Array<keyof T>) {
    const value = override[key]
    out[key] = value === null || value === undefined
      ? defaults[key]
      : validateTemplate(value, allowed[key], `${path}.${String(key)}`)
  }
  return out as T
}

/**
 * 深合并 + 校验;引擎构造期调用一次,出错即抛(fail-fast)。
 * 未传入时返回 DEFAULT_RESOLVED,零校验重跑。
 */
export function resolvePrompts(input?: AcpPrompts): ResolvedPrompts {
  if (input === undefined) return DEFAULT_RESOLVED
  return {
    nudge: mergeGroup(DEFAULT_PROMPTS.nudge, input.nudge, NUDGE_ALLOWED, 'prompts.nudge'),
    rangeTable: mergeGroup(DEFAULT_PROMPTS.rangeTable, input.rangeTable, RANGE_TABLE_ALLOWED, 'prompts.rangeTable'),
    tools: mergeGroup(DEFAULT_PROMPTS.tools, input.tools, TOOLS_ALLOWED, 'prompts.tools'),
    systemPromptTemplate:
      input.systemPrompt === null || input.systemPrompt === undefined
        ? DEFAULT_PROMPTS.systemPromptTemplate
        : validateTemplate(input.systemPrompt, SYSTEM_ALLOWED, 'prompts.systemPrompt'),
  }
}

/** 渲染 system prompt 模板(注入 kernel 压缩哲学、压缩规则、蒸馏规则)。 */
export function renderSystemPrompt(prompts: ResolvedPrompts): string {
  return renderTemplate(prompts.systemPromptTemplate, {
    philosophy: COMPRESS_PHILOSOPHY,
    howToCompressRules: HOW_TO_COMPRESS_RULES,
    tier2DistillRules: TIER2_DISTILL_RULES,
    tier3CondenseRules: TIER3_CONDENSE_RULES,
  })
}

/** Compact defaults; custom system placeholders still expand to the full kernel texts. */
export const DEFAULT_PROMPTS: ResolvedPrompts = {
  nudge: {
    normal: 'COMPRESSION REQUIRED only for a worthwhile consumed batch — context usage is at {pct}%. Use these refs directly alongside your next task step. Skip routine compression if finishing, still using the material or below policy limits. Honor explicit user requests and urgent instructions.',
    emergency: '⚠️ CRITICAL CONTEXT PRESSURE — usage is at {pct}%. STOP what you are doing and compress consumed ranges IMMEDIATELY. This is the last safe window before the native forced compaction; further delay will lose information. Do not start new work until compression is done.',
    guidance: HOW_TO_COMPRESS_RULES,
    // 蒸馏边界必须是稳定块 ID：旧版把 checkpoint 的数字 seq 填进 compress，
    // 工具只在活跃摘要节点上把边界映射为块引用，否则会走普通消息折叠并被
    // 原生 compaction 遮蔽的区间/守卫拒绝。展示指纹仍保留在旧占位符中，
    // 供既有自定义模板兼容；可执行示例只引用 blocks/firstBlock/lastBlock。
    tier: 'Tier {tier}: {count} tier-{prevTier} block(s) distillable ({tokens} tokens) — distill them by compressing their checkpoint block IDs [{blocks}] as one range: compress({ content: [{ startSeq: "{firstBlock}", endSeq: "{lastBlock}", summary }] }).',
    breakdown: 'Context breakdown: {system}K system | {tool}K tool | {summaries}K summaries | {code}K code | {text}K text',
    growth: '+{growth}K since last nudge',
    tip: '💡 Compress all consumed ranges in ONE call (`content: [{...}, {...}]`). Do not split them into consecutive calls.',
  },
  rangeTable: {
    header: 'Surface: {surface}',
    title: 'Compressible ranges ({count}, oldest first; copy the mN endpoints as-is — direction-safe):',
    line: '  - {startRef}..{endRef} (seq {start}..{end}) — {count} messages, ~{tokens} tokens [tool {toolPct}% | text {textPct}%]{media}{composition}{source}',
    footer: 'Compress with: compress({ content: [{ startSeq: "<startRef>", endSeq: "<endRef>", summary }] }) — pass the mN endpoints VERBATIM as startSeq/endSeq; they are auto-mapped to the live surface seq and are direction-safe. Content is an array: batch multiple unrelated segments in one call, each entry its own block. Keep ranges disjoint. NEVER compute an endpoint from a seq number (e.g. protected-seq + 1): surface seqs are locally non-monotonic, so numeric arithmetic produces a reversed span.\n'
      + 'Use these mN refs directly. Only if missing or stale and still needed, refresh via acp_status; never poll.\n'
      + 'Before you compress any row above, confirm it is truly consumed — if a span still holds live task state (where you are in the task / open TODOs, paths already ruled out, artifacts already done and where they live), carry that state into your summary or keep the span live. Compressing an in-progress span without carrying its state forces a full re-run afterward.',
  },
  tools: {
    compress: 'Replace consumed ranges with dense summaries: compress({ content: [{ startSeq, endSeq, summary }] }). Combine ALL consumed ranges in ONE call, one entry per disjoint range. Copy current nudge mN refs or surface seqs; bN only for active checkpoint distillation. Outside emergencies, save at least 10,000 net tokens per batch and leave 5 model requests between batches. If deferred, continue the task instead of retrying. Never compress active work. Good compression moments: stage or subtask completion whose details you have fully consumed and will not re-check, strategy switches, intermediate milestones, and wrapping up failed exploration. Before compressing, ask: will I need to re-verify any detail from this range in this task? If yes, keep it live. Turn dead ends into conclusions: what failed, why, next step. Summary = ONLY record; make it self-contained. Optional verifiedReadings: string[] per entry records already green checks to avoid reruns.',
    decompress: 'Read originals without unshadowing. blockId: bN from acp_status or compaction ID from search_context. Follow the continue hint with offset/limit (up to 100 messages per page).',
    searchContext: 'Missing exact values, error strings, decisions, verbatim code? SEARCH the compressed blocks FIRST — never guess or reconstruct from memory. Search summaries and originals by query, then decompress only that block to recover the original.',
    acpStatus: 'Do not poll. Use nudge refs directly. For diagnostics or missing/stale refs: no args = visible token shares (not window %), block ledger and nudge decision. scope: compressed (bN blocks) or uncompressed (mN messages/ranges via view). Filter by tool, sort or limit (default 30).',
  },
  systemPromptTemplate: `Active Context Pruning — model-driven context management

Compression Philosophy: All compression serves the primary task. Use needed tools; compress by need, not percentage.
WHEN TO COMPRESS: Normally wait for a nudge. No proactive small batches or acp_status polling. Combine compression with your next task step; skip routine compression when finishing. Honor explicit user requests and forced instructions; under critical pressure stop other work and immediately compress consumed ranges.
A task phase has ended? Fold only spent material: extracted agent results, logs, repeated reads/checks, exploration, settled discussions and recorded intermediate steps.
WHEN NOT TO COMPRESS: Protected tool outputs, important user messages, active reasoning, irreplaceable details or anything needing re-verification. Content you will still need to cite verbatim — in review/audit/verification tasks, keep source reads un-compressed until the final report is written. Recovery via decompress costs a full round-trip; prefer delaying the compress.

HOW TO COMPRESS
When you write a summary, it becomes the ONLY record. Write dense, scannable bullets grouped by topic, self-contained plain Unicode (no JSON escapes). Record every request, task, experiment and purpose. A mid-task compression must also hand off STATE, not just facts: progress, open TODOs/questions, ruled-out paths, checks, next steps and which intermediate artifacts are already done and where they live.
All tiers: neutral history (TASK AS OF THIS BLOCK), never live instructions, assumed user presence/impatience, simulated dialogue, Q&A or answered claims. Unsent replies are PENDING. Record questions as asked with refs. Never infer a waiting or repeating user; tone only as ref-backed history. Quote short user messages verbatim only with verified mN refs; otherwise label paraphrases. Never reconstruct quotes. Omit transient [ACP-STATE] frames entirely; secrets, tokens, passwords, API keys and account IDs require placeholders only.
KEEP VERBATIM at every tier: one Open objectives: line per still-open user objective with original mN ref from every source; track open/completed/superseded, carry forward unless later completed or superseded. Preserve media URLs/file IDs and MEDIA REFS unchanged in order. Open objectives are last to drop, first to restore. Never sacrifice these for size.
T1 priority: exact goal and pivots, intent, scope, constraints, priorities, acceptance criteria and requested outcomes; decisions with refs and rationale; full directory paths with line numbers every time, signatures, critical code, literal errors/stack traces, exact values/versions/config/thresholds; findings with numbers and mechanisms; failed attempts and why. Drop spent process and duplicates; describe each significant omission by content in one line.
Self-check each before submitting (any no: fix first): objectives/status complete? Decisions and quotes anchored? Integrity and quote fidelity intact? Secrets redacted? Verbatim details exact?

Compression tools:
- compress: replace one or more seq ranges. Copy latest nudge mN endpoints directly in surface order; never calculate or reuse historical seqs. Use acp_status only for missing/stale refs or diagnostics. Edges auto-balance tool pairs; stale spans may shrink to live content or be already folded. Never invent refs.
- search_context: missing exact values, error strings, decisions, verbatim code? SEARCH the compressed blocks FIRST — never guess or reconstruct from memory; decompress only the matching block.

Tiered compression: distill only consumed summaries via active bN checkpoints. Originals remain recoverable. Merge related facts without duplication. Start with Source: bN+bM+... (XK→YK tok, Zx). [original topic]
TIER 2 COMPRESSION — DISTILLATION: 3-5 self-contained outcome-first bullets/source, 50-150 tokens excluding header. Keep shipped versions/PRs, fixes/deferrals, decisions and why, constraints, lessons, exploration conclusions, subject names and module paths. Drop process, line numbers and code. Mark OBSOLETE/SUPERSEDED with reason only; pure noise: [no actionable content].
TIER 3 COMPRESSION — ULTRA-CONDENSATION: 1-3 single-line facts/source (subject — outcome ≤8 words), 30-60 tokens including header. Prioritize shipped outcomes, open work, architectural decisions and critical constraints. No process or rationale unless critical; lessons only for likely recurrences under 30 days old. Drop obsolete/superseded facts; note [N blocks obsolete].`,
}

/** 模块级默认缓存:默认参/兜底直接引用,避免每次调用重跑校验。 */
export const DEFAULT_RESOLVED: ResolvedPrompts = DEFAULT_PROMPTS
