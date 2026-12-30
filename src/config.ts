/**
 * Kernel configuration assembly — the DSH counterpart of billion-context-pi's
 * `resolveConfig`: build acp-kernel's `Config` from adapter-level knobs.
 *
 * DSH uses the kernel's growth cadence rather than a standing-mass trigger:
 * protected host instructions can keep the meter high even after a good fold.
 *
 * NOTE: `AcpCompactionEngine` (src/index.ts) ships its own engine-level
 * defaults 0.70/0.85 for the two nudge thresholds on top of this layer, so an
 * engine with no explicit config lands on 0.70/0.85, not 0.75/0.95.
 * @module dsh-proactive-compaction/config
 */

import { defaultConfig, type Config } from 'acp-kernel'

/**
 * Host-state frame (`[ACP-STATE]`) knobs. Deliberately separate from
 * `KernelConfigInput`: nothing here reaches acp-kernel — the kernel never sees
 * these rows, which is the whole point (a frame is re-projected every turn, so
 * it must never be distilled into a summary the kernel owns).
 *
 * `provider` is a FUNCTION and therefore deliberately absent: the settings layer
 * is a schemastery schema of scalars (src/settings.ts excludes every
 * object/function knob — coreOverrides, countTokens, prompts), so a provider can
 * only arrive from the composition layer or be built by the engine from a live
 * host service. Putting it here would make it silently unreachable through the
 * documented config path.
 */
export interface AmbientConfig {
  /** Inject the host-state frame each turn. Default true. */
  readonly enabled?: boolean
  /**
   * Hard cap on the frame body, in characters. A frame is a tail injection that
   * invalidates the cached prefix every turn, so its cost is paid per turn —
   * a cap keeps that cost bounded instead of letting a long job list grow it
   * without limit. Truncation is marked, never silent.
   */
  readonly maxChars?: number
}

/** Default cap: ~150 tokens at the host's 4-chars-per-token estimate. */
export const DEFAULT_AMBIENT_MAX_CHARS = 600

/** The kernel-facing knobs shared by the nudge path and the compress tool. */
export interface KernelConfigInput {
  readonly modelContextLimit: number
  /** DSH automatic compaction line, in raw input tokens (not an ACP percentage). */
  readonly nativeThreshold?: number
  /** Lower bound for first-sight and backlog bypasses, not ordinary growth. */
  readonly nudgeMinContextLimitPct?: number
  /** Nudge window upper bound — over-limit guarantee line. Kernel default: 0.75. */
  readonly nudgeMaxContextLimitPct?: number
  /** Emergency nudge threshold (bypasses per-turn dedup; capped at 3 injections per user turn — issue #108). Kernel default: 0.95. */
  readonly nudgeEmergencyThresholdPct?: number
  /** Follow the native threshold exactly when available; otherwise use the configured percentage. */
  readonly alignEmergencyToNative?: boolean
  /** Any other acp-kernel Config override (the billion-context-pi escape hatch). */
  readonly coreOverrides?: Partial<Config>
}

/**
 * Assemble the kernel config: `defaultConfig(limit)` merged with the optional
 * nudge thresholds (merged into the defaults, never replacing them wholesale)
 * and any additional `coreOverrides`.
 */
export function kernelConfigFor(input: KernelConfigInput): Config {
  const nudgePatch: Partial<Config['nudge']> = {}
  if (input.nudgeMinContextLimitPct !== undefined) nudgePatch.minContextLimitPct = input.nudgeMinContextLimitPct
  if (input.nudgeMaxContextLimitPct !== undefined) nudgePatch.maxContextLimitPct = input.nudgeMaxContextLimitPct
  if (input.nudgeEmergencyThresholdPct !== undefined) nudgePatch.emergencyThresholdPct = input.nudgeEmergencyThresholdPct

  const config = defaultConfig(input.modelContextLimit, {
    ...input.coreOverrides,
    nudge: {
      ...defaultConfig(input.modelContextLimit).nudge,
      // Scale the ready backlog, not the pressure or emergency safety lines.
      // Let the kernel pace repeats by growth instead of reissuing the full
      // prompt each turn above 100K. Explicit composition always wins.
      growthRatio: 0.2,
      growthFloor: 50_000,
      growthCap: 100_000,
      absoluteFloor: { ratio: 0, minTokens: 0, stallRatio: 0.1 },
      ...nudgePatch,
      ...input.coreOverrides?.nudge,
    },
  })
  // By default keep the last reminder 10% ahead of the native fallback. Use
  // the same denominator as the kernel, even with custom band overrides.
  const base = config.bandBaseLimit ?? config.modelContextLimit
  if (input.nativeThreshold && base > 0) {
    const nudge = config.nudge
    if (input.alignEmergencyToNative === true && input.nativeThreshold <= base) {
      // Keep explicit lower bands unless they would cross the native line.
      nudge.emergencyThresholdPct = input.nativeThreshold / base
      if (nudge.maxContextLimitPct >= nudge.emergencyThresholdPct) {
        nudge.maxContextLimitPct = nudge.emergencyThresholdPct * 0.9
        nudge.minContextLimitPct = Math.min(nudge.minContextLimitPct, nudge.maxContextLimitPct * 0.9)
      }
      return config
    }
    const ceiling = Math.floor(input.nativeThreshold * 0.9) / base
    if (ceiling < nudge.emergencyThresholdPct) {
      nudge.emergencyThresholdPct = ceiling
      nudge.maxContextLimitPct = Math.min(nudge.maxContextLimitPct, ceiling * 0.9)
      nudge.minContextLimitPct = Math.min(nudge.minContextLimitPct, nudge.maxContextLimitPct * 0.9)
    }
  }
  return config
}
