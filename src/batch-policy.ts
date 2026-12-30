import type { Session } from '@deepseek-ai/dsh-session'
import { acpLedgerEvidence } from './block-ledger.ts'
import { checkpointCompactionIdOf, extractEventText, isEngineWrittenSummary } from './messages.ts'
import { sessionEventsOf } from './session-events.ts'

/** The host supplies this policy to both the reminder and the registered model tool. */
export interface ModelBatchPolicy {
  readonly minNetTokens: number
  readonly cooldownRequests: number
  onDeferred(sessionId: string): void
}

// A request can have many tool calls and a single call can write many blocks.
// Look back only as far as the cooldown, including across turns and restarts.
export function inBatchCooldown(
  session: Session,
  policy: ModelBatchPolicy,
  phase: 'pre-step' | 'tool',
): boolean {
  const events = sessionEventsOf(session)
  // At tool execution the response asking for this compress is already logged.
  let remaining = policy.cooldownRequests + (phase === 'tool' ? 1 : 0)
  for (let i = events.length - 1; i >= 0 && remaining > 0; i--) {
    const event = events[i]!
    if (event.type === 'assistant/message') remaining--
    if (isLandedModelCompression(events, i)) return true
  }
  return false
}

export function isLandedModelCompression(events: ReturnType<typeof sessionEventsOf>, i: number): boolean {
  const event = events[i]
  if (event?.type !== 'compaction/summary') return false
  const checkpoint = events[i + 1]
  // A failed transaction can leave a summary without its matching replacement.
  if (!checkpoint || !checkpoint.surfaceOp || checkpoint.surfaceOp === 'append'
    || checkpoint.surfaceOp.op !== 'replace' || checkpointCompactionIdOf(checkpoint) !== event.data.compactionId) return false
  const ledger = acpLedgerEvidence(event.data)
  if (!ledger?.kernelBlockId) return false
  if (ledger.topic === 'context-overflow recovery' && isEngineWrittenSummary(extractEventText(checkpoint))) return false
  return true
}
