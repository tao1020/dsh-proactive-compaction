import type { Agent } from '@deepseek-ai/dsh-agent'

export interface DashboardLimits {
  provider?: string
  model?: string
  modelWindow: number | null
  nativeThreshold: number | null
  nativeStatus: 'current' | 'estimated' | 'disabled' | 'unknown'
}

interface NativePolicy {
  thresholdRatio?: number
  headroomTokens?: number
  retainTail?: boolean
  retainTokens?: number
  retainRatio?: number
  summarizationProvider?: string
  maxTokens?: number
  minSummaryTokens?: number
}

export interface NativeConfig extends NativePolicy {
  auto: boolean
  modelPolicies?: readonly (NativePolicy & { provider: string; model: string })[]
}

type RequestRoute = { provider?: string; model?: string; contextWindow?: number }

function readNativePolicy(policy: NativePolicy): NativePolicy {
  const { thresholdRatio, headroomTokens, retainTail, retainTokens, retainRatio, summarizationProvider, maxTokens, minSummaryTokens } = policy
  return { thresholdRatio, headroomTokens, retainTail, retainTokens, retainRatio, summarizationProvider, maxTokens, minSummaryTokens }
}

type Engine = { config?: NativeConfig }
interface PresetRegistry {
  serviceFor?(agent: Agent, name: 'compaction'): Engine | undefined
}

// The root can be ACP while the bound preset runs an isolated basic engine.
// A missing/throwing service is not evidence that auto-compaction is off.
export function nativeConfigFor(agent?: Agent): NativeConfig | undefined {
  if (!agent) return undefined
  try {
    const presets = agent.ctx.get('agentPresets' as never) as PresetRegistry | undefined
    const local = presets?.serviceFor?.(agent, 'compaction')
    const engine = local ?? agent.ctx.get('compaction' as never) as Engine | undefined
    const config = engine?.config
    const auto = config?.auto
    if (!config || typeof auto !== 'boolean') return undefined
    if (!auto) return { auto }
    const modelPolicies = config.modelPolicies?.map(policy => ({
      provider: policy.provider, model: policy.model, ...readNativePolicy(policy),
    }))
    return { auto, modelPolicies, ...readNativePolicy(config) }
  } catch {
    // A foreign or disposing service may throw even on property access. Keep the timeline.
    return undefined
  }
}

/** Re-evaluate today's DSH policy against each recorded window, before ACP's output reservation. */
export function limitsFor(route: RequestRoute, config: NativeConfig | undefined): DashboardLimits {
  const window = route.contextWindow
  const modelWindow = typeof window === 'number' && Number.isSafeInteger(window) && window > 0 ? window : null
  const unavailable: DashboardLimits = { modelWindow, nativeThreshold: null, nativeStatus: 'unknown' }
  if (typeof route.provider === 'string' && route.provider) unavailable.provider = route.provider
  if (typeof route.model === 'string' && route.model) unavailable.model = route.model
  if (config?.auto === false) return { ...unavailable, nativeStatus: 'disabled' }
  if (modelWindow === null) return unavailable
  const policies = config?.modelPolicies ?? []
  if (policies.length && (!route.provider || !route.model)) return unavailable
  const override = policies.find(item => item?.provider === route.provider && item?.model === route.model)
  // With no live config the default line is only an estimate, not evidence that auto is enabled.
  const ratio = config ? override?.thresholdRatio ?? config.thresholdRatio : 0.9
  const headroom = config ? override?.headroomTokens ?? config.headroomTokens : 32_768
  if (typeof ratio !== 'number' || !(ratio > 0 && ratio <= 1)
    || typeof headroom !== 'number' || !Number.isSafeInteger(headroom) || headroom < 0) return unavailable
  const nativeThreshold = Math.floor(Math.min(modelWindow * ratio, modelWindow - headroom))
  if (nativeThreshold <= 0) return unavailable
  // Suppress known impossible budgets. The session doesn't record historical
  // completion caps, so this reference cannot predict runtime eligibility.
  const retainTokens = override?.retainRatio === undefined ? override?.retainTokens ?? config?.retainTokens : undefined
  if ((override?.retainTail ?? config?.retainTail) && retainTokens !== undefined && retainTokens >= nativeThreshold) return unavailable
  const minSummary = override?.minSummaryTokens ?? config?.minSummaryTokens
  if ((override?.summarizationProvider ?? config?.summarizationProvider) === '' && minSummary !== undefined) {
    // DSH basic's fittedOutputCap keeps a quarter of the remaining room (at most 32K) for error.
    const room = modelWindow - nativeThreshold
    const maxTokens = override?.maxTokens ?? config?.maxTokens ?? Infinity
    if (minSummary > Math.min(maxTokens, Math.floor(room - Math.min(32_768, room / 4)))) return unavailable
  }
  return { ...unavailable, nativeThreshold, nativeStatus: config ? 'current' : 'estimated' }
}
