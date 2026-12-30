import type { Session } from '@deepseek-ai/dsh-session';
import { sessionEventsOf } from './session-events.ts';
/** The host supplies this policy to both the reminder and the registered model tool. */
export interface ModelBatchPolicy {
    readonly minNetTokens: number;
    readonly cooldownRequests: number;
    onDeferred(sessionId: string): void;
}
export declare function inBatchCooldown(session: Session, policy: ModelBatchPolicy, phase: 'pre-step' | 'tool'): boolean;
export declare function isLandedModelCompression(events: ReturnType<typeof sessionEventsOf>, i: number): boolean;
