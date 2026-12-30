# ACP 输入预算和原生压缩线

## 先算可用输入，再应用手动上限

模型窗口要同时容纳输入和输出。窗口为 96,000 个 Token，适配器默认预留 16,384 个 Token 时，输入最多可用 79,616 个 Token。用户设置的 `modelContextLimit` 如果是 80,000，ACP 使用 79,616；如果是 70,000，ACP 使用 70,000，不会再扣一次输出。

`src/index.ts` 的 `windowFor()` 按以下顺序计算预算：

1. 默认优先读 `contextPressure.contextWindow`，其次读最近的 `request/context`。如果 `agent/pre-step` 的 `modelSelection` 指向新模型，跳过旧窗口，直接查询新模型。旧版宿主不提供这个字段时，切换后的第一步可能仍用旧窗口。
2. `src/window.ts` 的 `probeModelWindow()` 调用一次 `resolveModelInfo`，读取缺失的窗口和输出上限 `defaultMaxTokens`。按提供商和模型缓存结果。`applyReservation()` 只扣除小于窗口的正整数上限。
3. 如果有手动上限，取手动上限和可用输入预算中较小的值。探测失败或关闭 `autoModelContextLimit` 时，使用手动值，未设置时用 128,000 个 Token。关闭自动探测不会查询模型，但已记录的窗口仍可用于计算原生线。

`/acp-prune status` 显示预算来源、手动上限和输出预留。压缩工具和手动命令使用 `routeFor()` 取得当前请求的提供商和模型，不把切换前的 `agent.options` 当作已记录的路由。

## 给模型留出压缩时间

`src/native-policy.ts` 优先读取智能体预设的压缩服务，再查看全局服务。只有 `auto: false` 表示明确关闭。无法读取策略时，如果已知窗口，就按默认策略估算。策略随智能体和模型变化，不放进路由缓存。

DSH 的原生线按原始窗口计算：`floor(min(window × thresholdRatio, window − headroomTokens))`。默认比例为 90%，默认留出 32,768 个 Token。窗口为 258,400 时，原生线为 225,632。

`src/config.ts` 将 ACP 紧急线限制在原生线的 90% 以内，向下取整，本例为 203,068。若因此提前，强提醒线最多取新紧急线的 90%，起步线最多取新强提醒线的 90%。更早的设置不变。这个间隔给模型响应提醒的机会，无法阻止宿主在用量突增或切换到小窗口时先执行压缩。

原生检查点成功替换后，ACP 不再把它覆盖的块及原文当成可压内容。完整日志仍用于保留消息编号、搜索和解压。

## 验证

- `tests/window.test.ts`：窗口来源、预留、手动上限、无效值和探测失败。
- `tests/force-compress.test.ts` 和 `tests/nudge-rearm.test.ts`：模型切换首步、紧急豁免、同轮增长和提醒上限。
- `tests/dashboard.test.ts` 和 `tests/ptc-history.test.ts`：预设策略、离线估算和嵌套调用统计。
- `tests/native-sync.test.ts`：检查点匹配、重启编号、历史检索和解压。
