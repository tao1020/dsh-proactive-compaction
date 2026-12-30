import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COMPRESS_PHILOSOPHY, HOW_TO_COMPRESS_RULES, TIER2_DISTILL_RULES, TIER3_CONDENSE_RULES } from 'acp-kernel'
import { renderSystemPrompt, resolvePrompts } from '../src/prompts.ts'
import { ACP_SYSTEM_PROMPT as system } from '../src/system-prompt.ts'

test('default resident copy stays bounded in UTF-16 units, excluding reminders and schemas', () => {
  const copy = { system, ...resolvePrompts().tools }
  const limits = { system: 4800, compress: 1050, decompress: 210, searchContext: 260, acpStatus: 320 }
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    assert.ok(copy[key].length > 0 && copy[key].length <= limits[key], `${key}: ${copy[key].length}`)
  }
})

test('ordinary maintenance needs no polling, standalone small batches or finishing step', () => {
  const { nudge, rangeTable, tools } = resolvePrompts()
  assert.match(system, /wait for a nudge.*No proactive small batches or acp_status polling.*next task step.*skip routine compression when finishing/i)
  assert.match(system, /explicit user requests.*critical pressure.*immediately/)
  assert.match(nudge.normal, /refs directly alongside.*Skip routine compression if finishing.*explicit user requests/)
  assert.match(nudge.emergency, /STOP.*IMMEDIATELY/)
  assert.match(rangeTable.footer, /refs directly.*missing or stale.*never poll/)
  assert.match(tools.acpStatus, /Do not poll.*Use nudge refs directly/)
  assert.match(tools.compress, /ONE call.*disjoint.*10,000 net tokens.*5 model requests.*instead of retrying/)
})

test('resident safety rules also apply without a full reminder', () => {
  for (const rule of [
    'TASK AS OF THIS BLOCK', 'Unsent replies are PENDING', 'only with verified mN refs',
    'label paraphrases', 'Omit transient [ACP-STATE] frames entirely', 'account IDs require placeholders only',
    'Open objectives:', 'original mN ref from every source', 'unless later completed or superseded',
    'media URLs/file IDs and MEDIA REFS unchanged in order', 'full directory paths with line numbers',
    'critical code', 'literal errors/stack traces', 'decisions with refs and rationale',
    'never calculate or reuse historical seqs', 'active bN checkpoints', 'OBSOLETE/SUPERSEDED',
  ]) assert.ok(system.includes(rule), rule)
})

test('custom system placeholders and full reminder retain unabridged kernel rules', () => {
  const prompts = resolvePrompts({
    systemPrompt: '{philosophy}|{howToCompressRules}|{tier2DistillRules}|{tier3CondenseRules}',
    tools: { acpStatus: '自定义状态', compress: '', searchContext: null },
  })
  assert.equal(renderSystemPrompt(prompts), [COMPRESS_PHILOSOPHY, HOW_TO_COMPRESS_RULES, TIER2_DISTILL_RULES, TIER3_CONDENSE_RULES].join('|'))
  assert.equal(prompts.nudge.guidance, HOW_TO_COMPRESS_RULES)
  assert.equal(prompts.tools.acpStatus, '自定义状态')
  assert.equal(prompts.tools.compress, '')
  assert.equal(prompts.tools.searchContext, resolvePrompts().tools.searchContext)
})
