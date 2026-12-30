import type { Agent } from '@deepseek-ai/dsh-agent';
export interface DashboardLimits {
    provider?: string;
    model?: string;
    modelWindow: number | null;
    nativeThreshold: number | null;
    nativeStatus: 'current' | 'estimated' | 'disabled' | 'unknown';
}
interface NativePolicy {
    thresholdRatio?: number;
    headroomTokens?: number;
    retainTail?: boolean;
    retainTokens?: number;
    retainRatio?: number;
    summarizationProvider?: string;
    maxTokens?: number;
    minSummaryTokens?: number;
}
export interface NativeConfig extends NativePolicy {
    auto: boolean;
    modelPolicies?: readonly (NativePolicy & {
        provider: string;
        model: string;
    })[];
}
type RequestRoute = {
    provider?: string;
    model?: string;
    contextWindow?: number;
};
export declare function nativeConfigFor(agent?: Agent): NativeConfig | undefined;
/** Re-evaluate today's DSH policy against each recorded window, before ACP's output reservation. */
export declare function limitsFor(route: RequestRoute, config: NativeConfig | undefined): DashboardLimits;
export {};
