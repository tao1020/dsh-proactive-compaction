# dsh-proactive-compaction

A context-compaction backend for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). When a conversation grows long, it nudges the model to compact. Which span to compress and what the summary says are decided by the model, not by the plugin.

Forked early on from [ranxianglei/billion-context](https://github.com/ranxianglei/billion-context) and maintained independently here since. The code in `kernel/` is based on [acp-kernel](https://github.com/ranxianglei/acp-kernel). The DeepSeek Harness adapter layer (`src/`) is original work in this repo.

> Version 0.15.0, still under development; DeepSeek Harness itself is also in public beta. Not for production use — later versions may introduce breaking changes.

[中文](./README.md)

DSH `0.4.1-alpha.1` defaults to programmatic tool calls (PTC). When `run_code` calls `compress`, the plugin keeps the program result and no longer waits for a separate compression result. Direct calls on `0.4.0-rc.1` are unchanged.

## How this differs from the host's built-in compaction

DeepSeek Harness's built-in `compaction-basic` generates a summary and replaces a span once usage crosses a threshold. This plugin takes a different path:

- As context pressure rises, the kernel inserts a hint just before the model request (called a nudge in the code) stating current usage and the ranges that may be compacted. Whether to compact, and which span, is the model's call.
- When the model calls `compress`, it writes the summary itself; the plugin makes no second summarization request.
- The summary is written into the session as a node, while the original messages remain in the append-only session log. `decompress` reads them back and `search_context` searches them.
- Real user messages, the current policy-file injection lines, and the skill directory are excluded. Covering them in a manual compaction fails with an error that names the editable span.

The one exception: when the provider explicitly reports that the context window is exceeded, the engine picks a valid span, performs one emergency compaction, and lets the request retry. The budget is 1 by default; set it to 0 to disable. This is the only automatic compaction that does not go through the model.

## Install

Requires Node.js 20 or later. Tested locally with DSH 0.4.0-alpha.1 (peer range `>=0.4.0-alpha.1 <0.5.0-0`).

From `v0.15.0`, this fork stores source and tags only. In a separate checkout, run `npm ci --legacy-peer-deps`, optionally `npm run build:native`, then `npm run build`. Use the DSH plugin manager to link the absolute path of the project root. Keep the directory in place. See the [installation guide](docs/INSTALL.md).

This adds the package and [cordis.patch.yml](cordis.patch.yml) to the profile's composition layer. The patch does two things: it disables `compaction-basic` (a realm can host only one `ctx.compaction` backend), and it mounts this engine on the host plane, so the four tools below, the `/acp-prune` command, nudges, and the prompt section apply to every mode in that profile.

Restart `dsh`, then open a new session and run `/acp-prune status` or have the model call `acp_status`. A block ledger in the output means the engine is mounted.

The npm package of the same name is published by upstream; a plain `npm install dsh-proactive-compaction` installs that package without touching the profile, so you need to write the composition lines yourself:

```yaml
- id: compaction-basic
  disabled: true

- insert:
    - id: compaction-acp
      name: 'dsh-proactive-compaction'
```

Install prerequisites, custom composition lines, and verification steps are in [docs/INSTALL.md](docs/INSTALL.md).

### Optional Rust acceleration

**Without a locally built addon, ACP uses TypeScript.** Rust can accelerate search, selected long-session checks and CJK token estimates. Build the plugin and addon from the same commit. Do not mix in older binaries.

The default `ACP_NATIVE=auto` falls back to TypeScript if the addon is missing or a call throws. To disable it, set `ACP_NATIVE=off` before restarting the DSH process. See [setup and verification](docs/INSTALL.md) and [measurements and limitations](docs/native-core-design.md).

## What you get

Four model tools:

| Tool | What it does |
| --- | --- |
| `compress` | Replaces a seq range with a model-written summary, aligning boundaries to tool-call/result pairs. Summarizing a block's summary again yields a shorter one (tier 2 / tier 3). |
| `decompress` | Reads the original text back from the session log, read-only; large blocks are paginated. |
| `search_context` | Searches summaries and original text by keyword, with links back to the owning block. |
| `acp_status` | Shows the context breakdown, block ledger, nudge decisions, and each block's seq range. Read-only views by block, message, or range preserve all tool calls and results from the same step. |

The model should submit all consumed, disjoint ranges in one `compress` call. ACP counts only validated ranges, subtracting the size of each framed summary from the content it replaces. If the batch would save fewer than 10,000 tokens, ACP defers it without writing summaries or queuing a retry. For example, two ranges saving 6,841 and 5,237 tokens each fall short separately but save 12,078 together.

Since `v0.15.0`, ordinary reminders weigh the cost of rewriting the cached suffix, prompting and generating summaries. Expected benefit must exceed 1.25 times that cost unless headroom is critical. Combine routine compression with the next task step and skip it when finishing. See [payback estimates](docs/payback-design.md).

After a successful model batch, ACP skips ordinary reminders and defers ordinary compression for five model requests. The sixth request is eligible again. Multiple summaries from one call count as one batch. The cooldown survives turns and restarts. In the same user turn, another normal reminder requires a successful model batch since the last reminder, substantial new growth and the usual cooldown and savings checks.

Emergency reminders bypass the cooldown and savings floor, not content protections. They are capped at three per user turn. Manual commands and overflow recovery are exempt from both batch limits.

The slash command `/acp-prune` has four subcommands: `status`, `compress`, `decompress`, and `config`. `status` also shows the window source and output reserve that `acp_status` omits; `config` changes settings at runtime.

The web settings page gains a "Context Compression (ACP)" tab with a force-compression allowlist and a "Compression Analysis" view (pick a session .jsonl and count the compressibility of injected frames locally in the browser — nothing is uploaded and no model is called).

In the web client, open **Context insights** next to **Chat** at the top of a session to see context usage, cache hit rate, context composition, active compressed blocks, and estimated total tokens saved.

- Below the compaction count, the dashboard estimates the tokens and percentage saved compared with an uncompressed context. Net savings sum the size of the replaced content minus retained summaries and quotes. The percentage is net savings divided by (current usage + net savings). Some older records only support summary-text estimates. The dashboard withholds the percentage when required data is missing.
- Expand “Cost details” for session-wide usage by chat and extra summary requests, plus input and cache changes around the latest compaction. For two requests on the same model and provider with cache data, enter rates per million tokens to compare those two input costs. Rates stay in the open panel. The log contains no bill, so this percentage cannot establish monetary savings for the session.
- Context insights and `/acp-prune status` also show local net estimates, paid-back batches and unknown batches. Older logs are not retroactively priced. These are not session-wide savings or subscription charges.
- The header separates the model window, native DSH threshold and ACP input budget. A manual ceiling changes only the ACP budget, never the model window or the native threshold.
- The current window comes from request records, with the same route's local projection or resolved window as a fallback. The chart uses the window recorded for each request and follows model changes.
- DSH checks projected usage for the next request. The chart checks the active agent preset before the global policy: a preset may run native compaction even when ACP owns the global service. Default estimates are labeled. No line appears if native compaction is explicitly disabled or the threshold is unavailable.
- Session totals count successful operations across the entire session. The chart counts only operations with a subsequent metered request in the selected range. Several summaries from one matched ACP tool invocation count once. Attempts without summaries are excluded. Summaries without sufficient evidence remain visible as unconfirmed.
- The trend covers up to 120 recent metered requests. The right margin shows effective ACP percentages and token values. Select “Fit all limits” to see guides above the chart. Without a live agent, estimates use current manual settings and the recorded window, not a historical output reservation.
- Green circles and vertical lines indicate ACP. Orange diamonds and vertical lines indicate DSH. Each line marks the first metered request after compaction. Multiple operations between requests share a line. Select the number, line or marker to inspect the corresponding records. Operation numbers stay fixed across filters and ranges.
- History distinguishes ACP tool calls, manual commands, overflow recovery and native DSH compaction. Multiple summaries from one `compress` call inside `run_code` count as one operation. When DSH replaces an ACP summary, ACP stops offering that block for compression. It remains available through `search_context` and `decompress`.
- The visible text estimate excludes folded originals, media and request overhead. If no agent is live, the dashboard can read the selected session's history through the host's read-only interface.

This read-only tab works locally. It makes no model calls, uses no tokens, writes nothing to the conversation, and leaves compaction policy unchanged.

## Configuration

Automatic detection is on by default. ACP uses the session window or looks up the model, then subtracts the known output reservation. `modelContextLimit` caps that input budget. ACP uses the smaller value without subtracting output from the manual ceiling again. With `autoModelContextLimit` off or no window available, ACP uses the manual value or 128,000 tokens if unset.

The initial, strong and emergency reminder levels default to 45%, 70% and 85%. When the native threshold is available, ACP caps the emergency level at 90% of it and lowers the other levels if needed. For a 258,400-token window the default native threshold is 225,632, so the ACP emergency level is at most 203,068. Reminders do not write summaries. DSH may still act first if usage jumps or the model ignores a reminder.

Set `alignEmergencyToNative: true` in the composition row to match the native line within the ACP budget. DSH may run first. Without a known native line ACP uses the configured percentage.

Use `preset` to choose a starting set of ratios:

| `preset` | min / max / emergency | Effect |
| --- | --- | --- |
| `preserve` | 0.55 / 0.78 / 0.93 | Keep as much context as possible; nudge only near the limit |
| `relaxed` | 0.50 / 0.75 / 0.90 | Nudge a little earlier than preserve |
| `balanced` | 0.45 / 0.70 / 0.85 | Same as the defaults; choosing it changes nothing |
| `efficient` | 0.40 / 0.60 / 0.78 | Trim more often |
| `aggressive` | 0.30 / 0.50 / 0.70 | Nudge earlier and more frequently |

A preset fills in only the thresholds you have not set explicitly; explicit values win. A misspelled preset name or thresholds out of order fail at engine startup.

Nine keys can be changed at runtime, by editing `~/.dsh/settings.yaml` or using `/acp-prune config`:

```bash
/acp-prune config set nudgeMaxContextLimitPct 0.72
/acp-prune config reset nudgeMaxContextLimitPct
```

The keys are `modelContextLimit`, `autoModelContextLimit`, `nudgeMinContextLimitPct`, `nudgeMaxContextLimitPct`, `nudgeEmergencyThresholdPct`, `autoNudge`, `forceCompressPlugins`, `acpStatusProtectFlags`, and `acpStatusCompressibleOnly`.

| Key | Default | Effect |
| --- | --- | --- |
| `acpStatusProtectFlags` | `true` | Screens the `acp_status` range rows with the same rules compress applies, flagging rows that would be rejected wholesale (user turns, injected frames, tool call/result pairs) as ⚠ not foldable. Off restores the legacy unflagged listing. |
| `acpStatusCompressibleOnly` | `true` | On by default: `acp_status` lists only ranges you can fold as-is — protected user turns and injected frames disappear from the list entirely (not flagged, but invisible), so you can never pick an un-foldable range. **When to turn it off**: if you need to see how much of your context is protected and how much space it takes, turn it off to get the full listing back. Affects only the `acp_status` range list — not nudges, not compression itself, not the per-message view. |

Other settings go in the `config:` field of the composition line; override the bundle's default line with a `compaction-acp` entry carrying the same id:

| Key | Default | Effect |
| --- | --- | --- |
| `autoTools` / `autoCommand` / `autoNudge` | `true` | Whether to register tools, the command, and nudges |
| `forceCompress` | `off` | `tools-only` adds a firm instruction without changing the tool list. It stops after success, deferral, an already-compressed batch or the last allowed emergency reminder. |
| `maxOverflowRetries` | `1` | Number of automatic retries after a context-window overflow |
| `settingsEnabled` | `true` | Whether to hook into runtime settings |
| `prompts` | — | Override the text templates for nudges, the range table, the system prompt section, and tool descriptions; placeholders are validated at construction |
| `coreOverrides` | — | Override the kernel `Config` directly; last same-named key wins |
| `ambient` | On, 600-char body limit | Inject one host-status frame per turn (currently the background job list), protected for the current turn only |
| `ambientProvider` | Reads `ctx.jobs` | Supply custom status-frame text; returning null skips injection for that turn |

Design background and full details are in [docs/](docs/).

## Development

```bash
npm ci --legacy-peer-deps
```

Build the kernel before running checks. The full test suite needs Node 22.15 or newer.

```bash
npm run build:kernel
```

```bash
npm run typecheck
npm test
```

`npm run build` rebuilds the plugin; `npm run build:native` separately builds the local addon. Run `npm run analyze:compressibility -- <session.jsonl> --pretty` for a session report. `src/` integrates with DSH. `dist/index.js` inlines the TypeScript kernel and uses the host's `@deepseek-ai/*` packages.

## Origin and license

MIT. The compaction kernel [acp-kernel](https://github.com/ranxianglei/acp-kernel) comes from ranxianglei and is maintained in this repository. The default behavior follows the design baseline of [billion-context-pi](https://github.com/ranxianglei/billion-context-pi), and the ACP approach originates from [opencode-acp](https://github.com/ranxianglei/opencode-acp); all three are MIT. The adapter layer is original work in this repo. License texts are in [LICENSE](LICENSE), [LICENSE-acp-kernel](LICENSE-acp-kernel), and [NOTICE](NOTICE).
