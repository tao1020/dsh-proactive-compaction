import type { Session } from '@deepseek-ai/dsh-session';
/** Keep the first copy live; a second consecutive retry deliberately returns full text. */
export declare function duplicateRead(session: Session, args: unknown, text: string): string | undefined;
/** Only the latest stand-alone pair, before the next model request. No stale rewrites. */
export declare function trimLatestLog(session: Session, canRecover: () => boolean): void;
/** Only a plugin-authored replacement with matching provenance unlocks a log. */
export declare function logPage(session: Session, id: string, offset?: number): string;
