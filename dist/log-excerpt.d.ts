/**
 * Pure excerpting for oversized, repetitive, structured build/test logs.
 *
 * The caller owns the original text (and any recovery path); this function
 * only decides whether a bounded excerpt is worth returning. It performs no
 * IO and returns `undefined` when the input is not a log, when too much of the
 * signal would be lost, or when the saving would be too small.
 */
export declare function logExcerpt(text: string): string | undefined;
