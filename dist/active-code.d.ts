/**
 * Protect the code the model is actively working on from ordinary
 * compaction nudge ranges.
 *
 * Only a finite tail of the visible surface is inspected: a recently edited
 * file, or a file read repeatedly in that tail, stays relevant for as long
 * as its calls remain in the window. Reads age out with the window; nothing
 * here protects every read forever.
 */
import type { SessionEvent } from '@deepseek-ai/dsh-session';
/**
 * Surface seqs of read/edit/write/apply_patch calls (and their results) that
 * concern an actively worked-on file within the finite tail window.
 *
 * Input must be the visible events in surface order; output is keyed by the
 * events' own `seq` values (surface seqs are not necessarily contiguous).
 */
export declare function activeCodeSeqs(events: readonly SessionEvent[]): Set<number>;
