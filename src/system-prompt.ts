/**
 * Stable ACP system section. Nudges reinforce the rules at compression time.
 * Custom system templates can still embed the full kernel guidance.
 * @module dsh-proactive-compaction/system-prompt
 */

import { DEFAULT_PROMPTS, renderSystemPrompt } from './prompts.ts'

export const ACP_SYSTEM_PROMPT = renderSystemPrompt(DEFAULT_PROMPTS)

/** System-prompt section order: tool guidance lives in 100–199. */
export const ACP_SYSTEM_PROMPT_ORDER = 150
