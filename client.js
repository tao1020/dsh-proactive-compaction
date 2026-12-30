/**
 * client.js — dsh-proactive-compaction 的设置页标签页（web 客户端）。
 *
 * 单个「主动压缩 (ACP)」标签页承载两块内容：
 *   1. 编辑 `forceCompressPlugins`（运算符白名单，见 docs/form-spec.md
 *      §「关于面板白名单」）；宿主自带表单只渲染标量控件，数组字段用
 *      `@deepseek-ai/dsh-client-ui-settings` 的 configForms 直接读写同一
 *      namespace、UI 自己画。「已安装插件」分组默认折叠。
 *   2. 会话轨迹「压缩分析」（可压缩性检测）：本地读 JSONL，用与引擎一致的
 *      判据统计注入帧族，展示概览并下载 JSON；全程在浏览器内，无 RPC。
 *      压缩分析已并入本标签页，不再单独注册标签。
 *
 * 模块格式遵循 cordis client bundle 契约：
 *   window.__ModuleLoader__.load({ id: <包名>, factory: (require) => module })
 *
 * 依赖（package.json `dsh.client.inject` 已声明）：
 *   @deepseek-ai/cordis, @deepseek-ai/dsh-client-ui-settings,
 *   @deepseek-ai/dsh-client-locale
 *
 * 白名单的匹配口径是「producer 自己写在 source 里的插件名」——不是条目 id，
 * 也不是包目录名。所以复选框列出的是 inventory 的 moduleName（producer 通常
 * 就用自己的包名声明），另配一个手填框兜住两者不一致的插件。
 */
window.__ModuleLoader__.load({
  id: 'dsh-proactive-compaction',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    var React = require('react');
    var NS = 'dshProactiveCompactionSettings';

    /**
     * 宿主把 plugin 条目挂在 profile 的 composition 行 id 上。bundle 自带的
     * 行 id 是 `compaction-acp`；用户自己写的同 id 覆盖行仍是这个 id，但
     * `dsh plugin add` 直接安装时也见过以包名为 id 的形态。两个都试，
     * 谁先被 describe() 收录就绑谁（都不在 = 不注册，不留空标签页）。
     */
    var NAMESPACE_CANDIDATES = ['compaction-acp', 'dsh-proactive-compaction', 'billion-context'];

    var zh = {
      tab: '上下文压缩 (ACP)',
      title: '强制压缩白名单',
      intro: '默认情况下，插件注入的每一帧都受保护——除非它在 source 里声明了 form。这个白名单是运算符的显式覆盖：勾中的插件，其注入帧一律视为可压缩，连它自己声明的 protected 也不算数。',
      warning: '被压掉的帧不会回来。若该插件注入的是累积结论（历史决策、增量结论），勾选等于永久销毁这些信息。不确定就别勾。',
      loading: '正在读取已安装插件…',
      loadFailed: '读取插件清单失败，可手填插件名。',
      retry: '重试',
      groupInstalled: '已安装插件',
      collapseInstalled: '展开已安装插件',
      expandInstalled: '折叠已安装插件',
      detectSection: '压缩分析',
      groupManual: '手动添加',
      manualHint: '填插件的 source 插件名（通常等于包名），回车加入。',
      manualPlaceholder: '例如 dsh-subtodo-trace',
      add: '加入',
      empty: '白名单为空：所有插件帧都按各自声明处理（未声明 = 保护）。',
      selected: '已勾选',
      saving: '保存中…',
      saved: '已保存',
      failed: '保存失败：宿主拒绝了这次写入。',
      disabled: '（未启用）',
      count: '共 {n} 个插件',
      remove: '移除',

      // 可压缩性检测页
      tabDetect: '可压缩性检测',
      detectTitle: '会话轨迹可压缩性分析',
      detectIntro: '选一份 DSH 会话 JSONL：在浏览器本地用与引擎一致的判据统计各注入帧族，不上传、不调用 LLM。结果存成 JSON，可交给 agent 做进一步解读。',
      detectPick: '选择会话文件 (.jsonl)',
      detectRun: '开始分析',
      detectRunning: '分析中…',
      detectNoFile: '请先选择文件',
      detectDone: '分析完成',
      detectDownload: '下载结果 JSON',
      detectEmpty: '该文件没有 user/message 事件，无法分析。',
      detectError: '读取或分析失败：',
      detectSummary: '结果概览',
      detectMsgs: 'user/message',
      detectFamilies: '帧族',
      detectChars: '总字符',
      detectCompressible: '按运行时口径可压',
      detectLegacy: '未审计的旧 form 拼写',
      detectNote: 'runtimeRecognition=unrecognized-legacy-form 指 form 是历史拼写且该 producer 也不在运行时审计表——这类帧引擎按 protected 屏障处理，通常是压缩池塌缩的根因；已审计的宿主 kind 会标成 audited，其可压性由 runtimeClass 决定。',

      // 压缩触发参数页
      paramsSection: '压缩触发参数',
      paramsIntro: '这里控制插件什么时候提醒你压缩。填 0 到 1 的小数，例如 0.45 表示 45%。修改后立即生效，无需重启。“恢复默认”会清掉你改过的值。',
      paramsGrowthNote: '普通提醒还会考虑新增内容和可压缩量。默认增长基准为可用输入窗口的 20%，最低 5 万、最高 10 万 Token。',
      paramAutoNudge: '自动提醒',
      paramAutoNudgeHint: '关掉后插件不再主动提示压缩；你仍然可以随时自己压缩。',
      acpStatusProtectFlags: 'acp_status 标注不可压行',
      acpStatusProtectFlagsHint: '开（默认）：acp_status 的区间表会按压缩时同样的规则检查，凡是会被整批拒绝的行（用户提问、注入帧、成对的工具调用/结果）都标 ⚠ 不可压。关掉：回到旧版不带标注的列表（容易产生“看着能压、一压就失败”的区间）。',
      acpStatusCompressibleOnly: 'acp_status 只列可压区间',
      acpStatusCompressibleOnlyHint: '开（默认）：acp_status 的区间列表只显示“照着压就行”的区间——受保护的用户提问、注入帧直接从列表里消失（不是标 ⚠，是看不见）。好处是不会再选到压不动的区间；代价是你看不到上下文里到底有多少东西被保护、占了多少空间。若你需要观察被保护内容占比，可关掉此开关回到完整列表。注意：此开关只对 acp_status 的区间列表生效，不影响 nudge 提醒、压缩本身或“每页消息”视图。',
      paramMin: '起步提醒线',
      paramMinHint: '达到这个比例且已有大量可压缩内容时，不必等新增内容积累。增长较快时也可能提前提醒。',
      paramMax: '强提醒线',
      paramMaxHint: '用量升到这个比例时，提示会更强烈。',
      paramEmergency: '紧急提醒线',
      paramEmergencyHint: '用量接近这个比例时，会发出最紧急的提示。',
      paramPctHint: '三项要依次变大：起步 < 上限 < 紧急，否则保存不了。',
      paramAutoModel: '自动识别上下文大小',
      paramAutoModelHint: '开启后，ACP 按模型窗口扣除已知的输出预留。关闭后按手动值计算，未填时用 128000。',
      paramModelLimit: '手动输入上限（Token）',
      paramModelLimitHint: '填写正整数，例如 256000，也可留空。开启自动识别时，取手动上限和模型可用输入预算中的较小值。关闭后请自行预留输出空间。',
      paramBase: '默认值：{v}',
      paramUnset: '恢复默认',
      paramOrderError: '没有保存成功：起步线要小于上限线，上限线要小于紧急线，请改好再试。',
      paramNumberError: '请输入 0 到 1 之间的数字。',
      paramIntError: 'Token 数必须是正整数，例如 256000。',

      // Context insights dashboard
      dashNav: '上下文洞察',
      dashTitle: '上下文洞察',
      dashRefresh: '刷新',
      dashLoading: '加载中…',
      dashError: '读取失败：',
      dashRetry: '重试',
      dashNoSessions: '暂无活动会话。发一条消息后再打开这里。',
      dashUnavailable: '暂时无法读取这个会话，请刷新重试。',
      dashNoAgent: '当前没有活动 Agent，显示历史输入。预算和提醒线按当前设置估算，无法还原当时的输出预留。',
      dashSession: '会话',
      dashCardContext: '当前上下文',
      dashTotalSavedHint: '从被替换的原文中扣除摘要和保留引用，估算上下文净变化。',
      dashCardCache: '缓存命中率',
      dashCardWindow: 'ACP 输入预算',
      dashModelWindow: '模型实际窗口',
      dashNativeLine: 'DSH 原生压缩线',
      dashEstimated: '按默认策略估算，启用状态未确认',
      dashDisabled: '已关闭',
      dashUnknown: '未知',
      dashManual: '手动上限',
      dashCapped: '手动上限 {n}',
      dashFallback: '默认预算，非模型窗口',
      dashUsed: '占 ACP 预算的 {pct}',
      dashSavedNote: '活跃块已回收',
      dashPayback: 'ACP 局部净收益估算 {usd} · 已回本 {paid}/{n} 批 · 未知 {unknown} 批 · 最近预计需 {need} 次请求。只统计到下次压缩、换模型或触及上限。这不是账单或整场节省。',
      dashCacheNote: '均值 {avg}',
      dashWindowNote: '原始 {raw} · 预留输出 {reserved}',
      dashChartTitle: '上下文趋势',
      dashChartNote: '共 {n} 次请求',
      dashSubset: '最近 {n} / 共 {total} 次请求',
      dashSessionPeak: '会话峰值 {n}',
      dashBudgetLine: '当前 ACP 预算',
      dashAcpReference: 'ACP 预算和提醒线',
      dashBeforeRequest: '请求前的压缩',
      dashNativeNote: 'DSH 按下一次请求的预计用量判断是否压缩。图中原生线根据各次请求的窗口和当前策略计算，策略不可读时标为估算。',
      dashViewRequests: '查看图中每次请求的数值',
      dashRequestIndex: '请求',
      dashInput: '实际输入',
      dashChartEmpty: '还没有请求用量数据。发送一条消息后再查看。',
      dashChartCacheTitle: '缓存命中率',
      dashChartCacheNote: '每次请求的 cacheRead / 总输入',
      dashThresholdMin: '起步',
      dashThresholdMax: '强提醒',
      dashThresholdEmergency: '紧急',
      dashHistory: '压缩记录',
      dashHistoryCount: '{n} 条摘要',
      dashHistoryNote: '每行对应一次成功压缩，一次可生成多条摘要。输入变化包含两次请求间的新增内容，展开可查看各条摘要的节省量。',
      dashHistoryEmpty: '还没有压缩记录。',
      dashHistoryLegacy: '当前运行的插件后端缺少窗口和来源数据。重新加载新版插件后再刷新。',
      dashTime: '时间',
      dashSource: '触发来源',
      dashRequest: '请求',
      dashInputs: '压缩前后输入',
      dashNewer: '较新记录',
      dashOlder: '较早记录',
      dashAcp: 'ACP',
      dashAcpTool: 'ACP · 模型调用',
      dashAcpCommand: 'ACP · 手动命令',
      dashAcpOverflow: 'ACP · 溢出恢复',
      dashDsh: 'DSH 原生',
      dashDshCommand: 'DSH 原生 · 手动命令',
      dashBreakdownTitle: '可见内容组成',
      dashBreakdownTotal: '文本估算共 {total} Token',
      dashSystem: '规则/系统',
      dashTool: '工具输出',
      dashText: '对话文本',
      dashCode: '代码',
      dashSummaries: '摘要',
      dashBreakdownEmpty: '暂无上下文分解（需要活动的 Agent）。',
      dashBlocksTitle: '活跃压缩块',
      dashBlocksEmpty: '暂无活跃压缩块。',
      dashColBlock: '块',
      dashColTier: '层级',
      dashColSize: '原 → 摘要',
      dashColSaved: '回收',
      dashColMsgs: '消息',
      dashColTopic: '主题',
      dashRetired: '已退休',
      dashLocalNote: '纯本地计算 · 不调用模型 · 不向对话写入任何内容',
      dashCurrentUsage: '占模型窗口 {pct}',
      dashReported: '来自 DSH 请求记录',
      dashMissingWindow: '请求未记录窗口',
      dashSavedEntry: '预计节省 {n} Token',
      dashEarlier: 'DSH 原生线比 ACP 首次提醒低 {n} Token，可能先触发压缩。',
      dashMarkerFilter: '仅显示第 {n} 次请求前的压缩',
      dashRemaining: '距压缩线 {n}',
      dashOver: '已超过 {n}',
      dashPolicy: '按当前策略计算',
      dashEst: '估算',
      dashBudgetUse: '占预算 {pct}',
      dashReservation: '预留输出 {n}',
      dashBudgetOver: '比模型窗口高 {n}',
      dashDetails: '逐次请求与计算说明',
      dashPeak: '区间峰值',
      dashLatest: '最近输入',
      dashRecent: '近 {n} 次',
      dashScaleAll: '展开完整纵轴',
      dashScaleFocus: '聚焦当前窗口',
      dashOffscale: '部分历史参考线超出纵轴',
      dashRange: '请求范围',
      dashFilters: '按触发来源筛选',
      dashAll: '全部',
      dashDiff: '输入变化',
      dashSummaryCount: '摘要数',
      dashMissing: '来源未记录',
      dashBreakdownNote: '按当前可见文本估算，不含图片、文件和请求开销。',
      dashInspect: '查看压缩记录',
      dashModel: '模型',
      dashUpdated: '更新于 {time}',
      dashManualHint: '手动上限只影响 ACP，不改变模型窗口或 DSH 原生线。',
      dashUnknownLimit: '未记录',
      dashHistoryPartial: '缺少调用记录的摘要按请求间隔和来源合并，标为「未确认」，不计入已确认次数。',
      dashTotalOps: '本会话共压缩 {n} 次',
      dashKnownOps: '本会话已确认压缩 {n} 次',
      dashCountAbsent: '暂时无法确认压缩次数',
      dashUnconfirmed: '{n} 条摘要缺少调用记录',
      dashGraphOps: '图中压缩 {n} 次',
      dashGraphConfirmed: '图中已确认 {n} 次',
      dashOpCount: '{n} 次',
      dashOpHeading: '压缩序号',
      dashOpMissing: '未确认',
      dashRecentOp: '最近一次压缩',
      dashRecentLog: '最近记录',
      dashUnmetered: '等待下一次请求',
      dashSuccessHelp: '按成功的压缩操作统计，一次可写入多条摘要。',
      dashMarkHint: '竖线表示压缩后的首次请求，点击编号查看记录。',
      dashModelShort: '模型窗口',
      dashNativeShort: 'DSH 原生',
      dashBudgetShort: 'ACP 预算',
      dashAbove: '超出当前纵轴',
      dashAboveHint: '上方单独列出超出纵轴的阈值，展开可按比例查看。',
      dashActiveCount: '活跃压缩块',
      dashGen: '生成 {n} 条摘要',
      dashDeltaShare: '下降 {pct}',
      dashUpShare: '上升 {pct}',
      dashContextSaved: '相比未压缩，预计节省',
      dashContextAdded: '相比未压缩，预计增加',
      dashContextZero: '未压缩过',
      dashContextUnchanged: '上下文暂无净节省',
      dashNoSavingsData: '节省比例暂无数据',
      dashRecordGap: '有 {n} 条摘要缺少大小记录，暂不计算总比例。',
      dashSavedPlain: '已记录净减少约 {n} Token',
      dashAddedPlain: '已记录净增加约 {n} Token',
      dashBeforeEstimate: '未压缩约',
      dashAfterContext: '当前',
      dashAfterRequest: '最近输入',
      dashBilling: '费用参考',
      dashBillingCaveat: '固定订阅费不会按节省比例下降。按量付费还要看缓存、输出和额外摘要请求。日志没有实际扣费金额。',
      dashSaveBasis: '每次用被替换的内容减去保留的摘要和引用，累计得到净节省量。把它加回当前用量，估算未压缩大小。',
      dashExceedsWindow: '未压缩估算已超过模型窗口，不能当作一次真实请求计费。',
      dashLegacyEstimate: '有 {n} 条旧记录只按摘要正文估算。',
      dashOldSavings: '旧版数据按摘要正文估算，可能高估节省量。',
      dashAllUsage: '本会话已上报用量（Token）',
      dashMainUsage: '对话请求',
      dashSummaryUsage: '额外摘要请求',
      dashUsageCalls: '请求数',
      dashInputMiss: '未缓存输入',
      dashReadCost: '缓存读取',
      dashWriteCost: '缓存写入',
      dashOutputCost: '输出',
      dashRecordedTotal: '合计',
      dashSourceType: '类型',
      dashUnreported: '— 表示未单独上报。ACP 工具生成的摘要已包含在对话请求中。',
      dashUnpriced: '有 {n} 次调用缺少完整用量记录。',
      dashNoRecordedUsage: '暂无可核对的用量明细。',
      dashCostPair: '最近一次压缩前后',
      dashMissWarning: '总输入下降，但未缓存输入增加了 {n} Token，按量计费时可能更贵。',
      dashInputRate: '输入费用试算',
      dashInputRateHint: '填入同一币种的每百万 Token 单价，只比较这两次请求的输入费用。未计输出和额外摘要调用，无法推算全会话节省的金额。',
      dashInputCost: '两次输入费用',
      dashInvalidPrice: '请输入非负单价。',
      dashSavedGrowth: '预计多占 {n} Token',
      dashBreakEven: '按固定单价计算，缓存读取单价约为普通输入的 {pct} 时，两次输入费用相同。低于这个比例，后一次更贵。',
    };

    var en = {
      tab: 'Context pruning (ACP)',
      title: 'Forced-compress whitelist',
      intro: 'By default every injected frame is protected unless its producer declared a form. This whitelist is the operator override: frames from a checked plugin are always compressible, even if that plugin declared protected.',
      warning: 'Compressed frames do not come back. If a plugin injects accumulated conclusions (decisions, incremental findings), checking it destroys that knowledge permanently. When unsure, leave it unchecked.',
      loading: 'Reading installed plugins…',
      loadFailed: 'Could not read the plugin inventory; you can still type a name.',
      retry: 'Retry',
      groupInstalled: 'Installed plugins',
      collapseInstalled: 'Expand installed plugins',
      expandInstalled: 'Collapse installed plugins',
      detectSection: 'Compression analysis',
      groupManual: 'Add manually',
      manualHint: 'Enter the source plugin name (usually the package name) and press Enter.',
      manualPlaceholder: 'e.g. dsh-subtodo-trace',
      add: 'Add',
      empty: 'Whitelist is empty: every frame follows its own declaration (undeclared = protected).',
      selected: 'Checked',
      saving: 'Saving…',
      saved: 'Saved',
      failed: 'Save failed: the host rejected this write.',
      disabled: '(disabled)',
      count: '{n} plugin(s)',
      remove: 'Remove',

      // Compressibility detection tab
      tabDetect: 'Compressibility detection',
      detectTitle: 'Session trace compressibility analysis',
      detectIntro: 'Pick a DSH session JSONL: analyze each injected frame family locally in the browser using the engine\'s own criteria — no upload, no LLM. Save the result as JSON and hand it to an agent for deeper reading.',
      detectPick: 'Choose session file (.jsonl)',
      detectRun: 'Analyze',
      detectRunning: 'Analyzing…',
      detectNoFile: 'Choose a file first',
      detectDone: 'Analysis complete',
      detectDownload: 'Download result JSON',
      detectEmpty: 'No user/message events in this file.',
      detectError: 'Read or analysis failed:',
      detectSummary: 'Overview',
      detectMsgs: 'user/message',
      detectFamilies: 'families',
      detectChars: 'total chars',
      detectCompressible: 'compressible by runtime rules',
      detectLegacy: 'legacy forms with no runtime audit',
      detectNote: 'runtimeRecognition=unrecognized-legacy-form means the form is a legacy spelling AND the producer is not in the runtime audit tables — the engine treats those as protected barriers, usually the root cause of a collapsing compressible pool. Audited host kinds are marked audited; runtimeClass decides their foldability.',

      // Compression trigger parameters
      paramsSection: 'Compression trigger parameters',
      paramsIntro: 'Decides when the plugin reminds you to compress. Enter a decimal from 0 to 1, e.g. 0.45 means 45%. Changes take effect immediately, no restart needed. "Reset" clears what you changed.',
      paramsGrowthNote: 'Normal reminders also consider growth and compressible content. The default growth baseline is 20% of the input budget, bounded to 50,000–100,000 tokens.',
      paramAutoNudge: 'Auto reminder',
      paramAutoNudgeHint: 'Off: the plugin stops reminding you to compress; you can still compress anytime yourself.',
      acpStatusProtectFlags: 'acp_status flags un-foldable rows',
      acpStatusProtectFlagsHint: 'On (default): acp_status screens its range rows with the same rules compress applies; rows that would be rejected wholesale (user turns, injected frames, tool call/result pairs) get a ⚠ not-foldable flag. Off: the legacy unflagged listing (which produces ranges that look foldable but fail on submit).',
      acpStatusCompressibleOnly: 'acp_status lists foldable ranges only',
      acpStatusCompressibleOnlyHint: 'On (default): the acp_status range list shows only ranges you can fold as-is — protected user turns and injected frames disappear entirely (not flagged, but invisible). Upside: you can never pick an un-foldable range. Cost: you can no longer see how much of your context is protected and how much space it takes. Turn it OFF if you need to see how much context is protected. Note: this only affects the acp_status range list — not nudges, not compression itself, not the per-message view.',
      paramMin: 'First reminder line',
      paramMinHint: 'At this share, a large backlog can trigger a reminder without waiting for growth. Rapid growth can trigger one earlier.',
      paramMax: 'Strong reminder line',
      paramMaxHint: 'When usage rises to this share, the reminder becomes stronger.',
      paramEmergency: 'Urgent reminder line',
      paramEmergencyHint: 'When usage nears this share, the plugin gives its most urgent reminder.',
      paramPctHint: 'These must increase in order: first < strong < urgent, otherwise saving fails.',
      paramAutoModel: 'Detect context size automatically',
      paramAutoModelHint: 'Subtract known output reservations from the detected model window. When off, use the manual limit or 128000.',
      paramModelLimit: 'Manual input ceiling (tokens)',
      paramModelLimitHint: 'Enter a positive integer, e.g. 256000, or leave blank. Auto detection uses the smaller of this ceiling and the available input budget. When off, reserve output tokens yourself.',
      paramBase: 'Default: {v}',
      paramUnset: 'Reset to default',
      paramOrderError: 'Not saved: first line must be below strong line, and strong line below urgent line. Please fix and retry.',
      paramNumberError: 'Enter a number between 0 and 1.',
      paramIntError: 'Enter a positive integer token count, e.g. 256000.',

      // Context insights dashboard
      dashNav: 'Context insights',
      dashTitle: 'Context insights',
      dashRefresh: 'Refresh',
      dashLoading: 'Loading…',
      dashError: 'Read failed: ',
      dashRetry: 'Retry',
      dashNoSessions: 'No active sessions. Send a message, then come back here.',
      dashUnavailable: 'This session is unavailable. Refresh to try again.',
      dashNoAgent: 'No live agent. Input is historical. Budget and guides use current settings, without the historical output reservation.',
      dashSession: 'Session',
      dashCardContext: 'Current context',
      dashTotalSavedHint: 'Estimated change after allowing for the complete summaries and retained quotes.',
      dashCardCache: 'Cache hit',
      dashCardWindow: 'ACP input budget',
      dashModelWindow: 'Actual model window',
      dashNativeLine: 'DSH native threshold',
      dashEstimated: 'Default estimate, activation unknown',
      dashDisabled: 'Off',
      dashUnknown: 'Unknown',
      dashManual: 'Manual ceiling',
      dashCapped: 'Manual ceiling {n}',
      dashFallback: 'Default budget, not the model window',
      dashUsed: '{pct} of ACP budget',
      dashSavedNote: 'Active blocks reclaimed',
      dashPayback: 'ACP local net estimate {usd} · {paid}/{n} paid back · {unknown} unknown · last forecast: {need} requests. Stops at next fold, model change or limit. Not a bill or whole-session savings.',
      dashCacheNote: 'Avg {avg}',
      dashWindowNote: 'raw {raw} · output reserved {reserved}',
      dashChartTitle: 'Context trend',
      dashChartNote: '{n} requests',
      dashSubset: 'Last {n} of {total} requests',
      dashSessionPeak: 'Session peak {n}',
      dashBudgetLine: 'Current ACP budget',
      dashAcpReference: 'ACP budget and reminders',
      dashBeforeRequest: 'Compactions before request',
      dashNativeNote: 'DSH evaluates projected input for the next request. Lines use each recorded window with today’s policy. Defaults are marked as estimates.',
      dashViewRequests: 'View values for each plotted request',
      dashRequestIndex: 'Request',
      dashInput: 'Actual input',
      dashChartEmpty: 'No usage records yet. Send a message to see the chart.',
      dashChartCacheTitle: 'Cache hit rate',
      dashChartCacheNote: 'cacheRead / total input per request',
      dashThresholdMin: 'First',
      dashThresholdMax: 'Strong',
      dashThresholdEmergency: 'Urgent',
      dashHistory: 'Compaction history',
      dashHistoryCount: '{n} summaries',
      dashHistoryNote: 'Each successful compaction can produce several summaries. The input change includes new content between requests. Expand a row for per-summary savings.',
      dashHistoryEmpty: 'No compactions yet.',
      dashHistoryLegacy: 'The running backend lacks window and source data. Reload the updated plugin, then refresh.',
      dashTime: 'Time',
      dashSource: 'Triggered by',
      dashRequest: 'Requests',
      dashInputs: 'Input before → after',
      dashNewer: 'Newer',
      dashOlder: 'Older',
      dashAcp: 'ACP',
      dashAcpTool: 'ACP · model tool',
      dashAcpCommand: 'ACP · manual command',
      dashAcpOverflow: 'ACP · overflow recovery',
      dashDsh: 'Native DSH',
      dashDshCommand: 'Native DSH · manual command',
      dashBreakdownTitle: 'Visible content',
      dashBreakdownTotal: '{total} estimated text tokens',
      dashSystem: 'system',
      dashTool: 'tool output',
      dashText: 'conversation text',
      dashCode: 'code',
      dashSummaries: 'summaries',
      dashBreakdownEmpty: 'No breakdown yet (needs a live Agent).',
      dashBlocksTitle: 'Active compressed blocks',
      dashBlocksEmpty: 'No active compressed blocks yet.',
      dashColBlock: 'Block',
      dashColTier: 'Tier',
      dashColSize: 'Original → summary',
      dashColSaved: 'Reclaimed',
      dashColMsgs: 'Msgs',
      dashColTopic: 'Topic',
      dashRetired: 'retired',
      dashLocalNote: 'Computed locally · no model calls · writes nothing to the conversation',
      dashCurrentUsage: '{pct} of model window',
      dashReported: 'Reported by DSH',
      dashMissingWindow: 'Window not reported',
      dashSavedEntry: 'Est. saved {n} tokens',
      dashEarlier: 'The native threshold is {n} tokens below the first ACP reminder. DSH may compact first.',
      dashMarkerFilter: 'Showing compactions before request {n}',
      dashRemaining: '{n} to threshold',
      dashOver: '{n} over threshold',
      dashPolicy: 'Current policy',
      dashEst: 'Est.',
      dashBudgetUse: '{pct} of budget',
      dashReservation: '{n} reserved for output',
      dashBudgetOver: '{n} above model window',
      dashDetails: 'Request data and calculations',
      dashPeak: 'Range peak',
      dashLatest: 'Last input',
      dashRecent: 'Last {n}',
      dashScaleAll: 'Fit all limits',
      dashScaleFocus: 'Focus current window',
      dashOffscale: 'Some earlier limits are above the chart',
      dashRange: 'Request range',
      dashFilters: 'Filter by source',
      dashAll: 'All',
      dashDiff: 'Input change',
      dashSummaryCount: 'Summaries',
      dashMissing: 'Source not recorded',
      dashBreakdownNote: 'Estimates for visible text exclude images, files and request overhead.',
      dashInspect: 'Inspect compaction',
      dashModel: 'Model',
      dashUpdated: 'Updated {time}',
      dashManualHint: 'The manual ceiling only affects ACP, not the model window or the native threshold.',
      dashUnknownLimit: 'Unavailable',
      dashHistoryPartial: 'Summaries without a verified operation are grouped by request interval and source. These rows are excluded from confirmed counts.',
      dashTotalOps: 'Session · {n} compactions',
      dashKnownOps: 'Session · {n} confirmed compactions',
      dashCountAbsent: 'Compaction count unavailable',
      dashUnconfirmed: '{n} summaries without operation records',
      dashGraphOps: '{n} compactions shown',
      dashGraphConfirmed: '{n} confirmed in view',
      dashOpCount: '{n}',
      dashOpHeading: 'No.',
      dashOpMissing: 'Unconfirmed',
      dashRecentOp: 'Latest compaction',
      dashRecentLog: 'Latest record',
      dashUnmetered: 'Waiting for the next request',
      dashSuccessHelp: 'Only successful operations count. One operation can write several summaries.',
      dashMarkHint: 'Vertical lines mark the first request after compaction. Select a number to see the record.',
      dashModelShort: 'Window',
      dashNativeShort: 'DSH',
      dashBudgetShort: 'Budget',
      dashAbove: 'Above plot range',
      dashAboveHint: 'Limits above the plotted range are listed separately. Expand to see them to scale.',
      dashActiveCount: 'Active blocks',
      dashGen: '{n} summaries',
      dashDeltaShare: 'down {pct}',
      dashUpShare: 'up {pct}',
      dashContextSaved: 'Estimated context reduction',
      dashContextAdded: 'Estimated context increase',
      dashContextZero: 'No compactions yet',
      dashContextUnchanged: 'No net reduction',
      dashNoSavingsData: 'Savings unavailable',
      dashRecordGap: '{n} summaries lack size data. No overall percentage is shown.',
      dashSavedPlain: 'Recorded net reduction of ~{n} tokens',
      dashAddedPlain: 'Recorded net increase of ~{n} tokens',
      dashBeforeEstimate: 'Without compaction ≈',
      dashAfterContext: 'Now',
      dashAfterRequest: 'Last input',
      dashBilling: 'Cost details',
      dashBillingCaveat: 'A fixed subscription fee stays the same. Metered costs depend on caching, output, and extra summary requests. The log contains no charges.',
      dashSaveBasis: 'Net savings add up the replaced content minus the retained summaries and quotes. Adding those savings back estimates the uncompressed size.',
      dashExceedsWindow: 'The estimated uncompressed context exceeds the model window and could not be billed as a single request.',
      dashLegacyEstimate: '{n} older entries use the summary text alone.',
      dashOldSavings: 'Older data uses the summary text alone and can overstate savings.',
      dashAllUsage: 'Reported session usage (tokens)',
      dashMainUsage: 'Chat requests',
      dashSummaryUsage: 'Extra summary requests',
      dashUsageCalls: 'Calls',
      dashInputMiss: 'Uncached input',
      dashReadCost: 'Cache reads',
      dashWriteCost: 'Cache writes',
      dashOutputCost: 'Output',
      dashRecordedTotal: 'Total',
      dashSourceType: 'Type',
      dashUnreported: 'A dash means the provider did not report a separate count. Chat requests already include ACP tool summaries.',
      dashUnpriced: '{n} calls lack complete usage data.',
      dashNoRecordedUsage: 'No reported usage details yet.',
      dashCostPair: 'Around the latest compaction',
      dashMissWarning: 'Total input fell but uncached input rose by {n} tokens. Metered input may cost more.',
      dashInputRate: 'Estimate input costs',
      dashInputRateHint: 'Enter rates per million tokens in one currency. This compares only the two inputs, excluding output and extra summary calls. It cannot establish session savings.',
      dashInputCost: 'Estimated input costs',
      dashInvalidPrice: 'Enter non-negative rates.',
      dashSavedGrowth: 'Est. increase of {n} tokens',
      dashBreakEven: 'At constant rates, the two input costs are equal when cache reads cost about {pct} of uncached input. Below that ratio, the later input costs more.',
    };

    var s = {
      section: { width: '100%', maxWidth: '760px', display: 'flex', flexDirection: 'column', gap: '12px' },
      intro: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px', lineHeight: '20px' },
      block: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' },
      blockTitle: { margin: 0, fontSize: '14px', fontWeight: 600 },
      collapseToggle: { display: 'flex', alignItems: 'center', gap: '6px', border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', font: 'inherit', fontSize: '14px', fontWeight: 600, cursor: 'pointer', padding: 0 },
      collapseArrow: { display: 'inline-block', fontSize: '11px', lineHeight: '1', transition: 'transform 0.15s' },
      hint: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px', lineHeight: '18px' },
      warn: { margin: 0, color: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-label-secondary))', fontSize: '12px', lineHeight: '18px' },
      row: { display: 'flex', alignItems: 'flex-start', gap: '12px', padding: '4px 0' },
      rowMain: { flex: 1, display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
      label: { fontSize: '13px', fontWeight: 500, overflowWrap: 'anywhere' },
      fieldHint: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', lineHeight: '16px', overflowWrap: 'anywhere' },
      checkbox: { width: '16px', height: '16px', cursor: 'pointer', marginTop: '2px', flex: 'none' },
      input: { flex: 1, boxSizing: 'border-box', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '5px 8px', font: 'inherit', fontSize: '13px', background: 'transparent', color: 'var(--dsw-alias-label-primary)' },
      button: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '5px 12px', font: 'inherit', fontSize: '13px', background: 'transparent', color: 'var(--dsw-alias-label-primary)', cursor: 'pointer' },
      chipRow: { display: 'flex', flexWrap: 'wrap', gap: '6px', padding: '2px 0' },
      chip: { display: 'inline-flex', alignItems: 'center', gap: '6px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '999px', padding: '2px 10px', fontSize: '12px' },
      chipButton: { border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', font: 'inherit', fontSize: '12px', padding: 0 },
      status: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', minHeight: '18px' },
      empty: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px' },

      fileInput: { fontSize: '13px', maxWidth: '100%' },
      statGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: '8px' },
      statCard: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '2px' },
      statNum: { fontSize: '18px', fontWeight: 600 },
      statLabel: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },

      // 参数编辑区
      paramsBlock: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px' },
      paramRow: { display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 0', borderBottom: '1px solid var(--dsw-alias-border-l3)' },
      paramMain: { flex: 1, display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
      numInput: { width: '92px', boxSizing: 'border-box', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '5px 8px', font: 'inherit', fontSize: '13px', background: 'transparent', color: 'var(--dsw-alias-label-primary)', textAlign: 'right' },
      baseNote: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
      toggleBtn: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '3px 9px', font: 'inherit', fontSize: '12px', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', flex: 'none' },
      errText: { fontSize: '12px', color: 'var(--dsw-alias-state-error-primary, #e5484d)', minHeight: '16px' },
    };

    /**
     * 压缩触发参数编辑区。`scope` 与白名单共用同一个 ConfigForm（同一 namespace），
     * 所以这里的写入与白名单写入落在同一份用户配置层上。
     * 7 个键都与运行时 schema 的 volatile 键一一对应。
     */
    function ParamsSection(props) {
      var limitId = React.useId();
      var t = props.t;
      var scope = props.scope;
      var snap = scope.getSnapshot();
      var value = snap.value || {};
      var base = snap.base && typeof snap.base === 'object' ? snap.base : {};
      var user = snap.user && typeof snap.user === 'object' ? snap.user : {};
      var writable = snap.writable !== false;
      // 控件显示/校验用「生效值」。volatile 键未覆盖时通常不在配置层出现，
      // 所以按 value → base → 引擎内置默认 的顺序回退，让用户看到当前真正生效的值。
      // 引擎默认来自 src/index.ts DEFAULT_CONFIG 与内核 nudge 默认（插件 0.9.2）。
      var ENGINE_DEFAULT = {
        autoNudge: true,
        autoModelContextLimit: true,
        nudgeMinContextLimitPct: 0.45,
        nudgeMaxContextLimitPct: 0.70,
        nudgeEmergencyThresholdPct: 0.85,
        modelContextLimit: undefined,
        acpStatusProtectFlags: true,
        acpStatusCompressibleOnly: true,
      };
      var eff = {};
      var KEYS = ['autoNudge', 'nudgeMinContextLimitPct', 'nudgeMaxContextLimitPct',
        'nudgeEmergencyThresholdPct', 'autoModelContextLimit', 'modelContextLimit',
        'acpStatusProtectFlags', 'acpStatusCompressibleOnly'];
      for (var ki = 0; ki < KEYS.length; ki += 1) {
        var kk = KEYS[ki];
        if (value[kk] !== undefined) eff[kk] = value[kk];
        else if (base[kk] !== undefined) eff[kk] = base[kk];
        else eff[kk] = ENGINE_DEFAULT[kk];
      }
      var pair = React.useState({ message: '', busy: false, error: '' });
      var st = pair[0];
      var setSt = pair[1];

      function fmtBase(v) {
        if (v === undefined || v === null) return '';
        return String(v);
      }

      // 用 mutate 写单字段（与现有白名单写同一路径风格），保留 revision fence。
      function writeField(key, nextValue) {
        setSt({ message: t('saving'), busy: true, error: '' });
        var rev = scope.getSnapshot().revision;
        scope.mutate([{ op: 'set', path: [key], value: nextValue }], rev).then(function (ok) {
          setSt({ message: ok === false ? t('failed') : t('saved'), busy: false, error: '' });
        }, function () {
          setSt({ message: t('failed'), busy: false, error: '' });
        });
      }

      function clearField(key) {
        setSt({ message: t('saving'), busy: true, error: '' });
        var rev = scope.getSnapshot().revision;
        scope.mutate([{ op: 'unset', path: [key] }], rev).then(function (ok) {
          setSt({ message: ok === false ? t('failed') : t('saved'), busy: false, error: '' });
        }, function () {
          setSt({ message: t('failed'), busy: false, error: '' });
        });
      }

      // 百分比三兄弟：任一变化时校验 min<max<emergency，通过才写。
      function writePct(key, raw) {
        var num = Number(raw);
        if (raw === '' || isNaN(num) || num < 0 || num > 1) {
          setSt({ message: '', busy: false, error: t('paramNumberError') });
          return;
        }
        var min = key === 'nudgeMinContextLimitPct' ? num : Number(eff.nudgeMinContextLimitPct);
        var max = key === 'nudgeMaxContextLimitPct' ? num : Number(eff.nudgeMaxContextLimitPct);
        var emg = key === 'nudgeEmergencyThresholdPct' ? num : Number(eff.nudgeEmergencyThresholdPct);
        if (isNaN(min) || isNaN(max) || isNaN(emg) || !(min < max && max < emg)) {
          setSt({ message: '', busy: false, error: t('paramOrderError') });
          return;
        }
        writeField(key, num);
      }

      function writeInt(raw) {
        if (raw === '') { clearField('modelContextLimit'); return; }
        var num = Number(raw);
        if (!isInteger(num) || num < 1) {
          setSt({ message: '', busy: false, error: t('paramIntError') });
          return;
        }
        writeField('modelContextLimit', num);
      }

      function isInteger(x) { return typeof x === 'number' && isFinite(x) && Math.floor(x) === x; }

      function baseLine(key) {
        // 仅当用户覆盖了该键时显示组合默认，提示“恢复默认”会回到什么值。
        if (!(key in (snap.user || {}))) return '';
        var b = fmtBase(base[key]);
        return b === '' ? '' : t('paramBase', { v: b });
      }

      function boolRow(key, label, hint) {
        var checked = eff[key] === true;
        return React.createElement('div', { key: key, style: s.paramRow },
          React.createElement('div', { style: s.paramMain },
            React.createElement('span', { style: s.label }, label),
            React.createElement('span', { style: s.fieldHint }, hint),
            baseLine(key) ? React.createElement('span', { style: s.baseNote }, baseLine(key)) : null,
          ),
          React.createElement('input', {
            type: 'checkbox', style: s.checkbox, checked: checked, disabled: !writable || st.busy,
            onChange: function (e) { writeField(key, e.target.checked); },
          }),
        );
      }

      function pctRow(key, label, hint) {
        var v = eff[key];
        return React.createElement('div', { key: key, style: s.paramRow },
          React.createElement('div', { style: s.paramMain },
            React.createElement('span', { style: s.label }, label),
            React.createElement('span', { style: s.fieldHint }, hint),
            baseLine(key) ? React.createElement('span', { style: s.baseNote }, baseLine(key)) : null,
          ),
          React.createElement('input', {
            type: 'number', step: '0.01', min: '0', max: '1',
            style: s.numInput, disabled: !writable || st.busy,
            defaultValue: (typeof v === 'number' ? String(v) : ''),
            key: key + ':' + String(v),
            onBlur: function (e) { writePct(key, e.target.value); },
            onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); writePct(key, e.target.value); } },
          }),
          React.createElement('button', {
            type: 'button', style: s.toggleBtn, disabled: !writable || st.busy,
            title: t('paramUnset'), onClick: function () { clearField(key); },
          }, t('paramUnset')),
        );
      }

      var limitVal = eff.modelContextLimit;
      return React.createElement('div', { style: s.paramsBlock },
        React.createElement('h3', { style: s.blockTitle }, t('paramsSection')),
        React.createElement('p', { style: s.intro }, t('paramsIntro')),
        React.createElement('p', { style: s.warn }, t('paramsGrowthNote')),

        boolRow('autoNudge', t('paramAutoNudge'), t('paramAutoNudgeHint')),
        pctRow('nudgeMinContextLimitPct', t('paramMin'), t('paramMinHint')),
        pctRow('nudgeMaxContextLimitPct', t('paramMax'), t('paramMaxHint')),
        pctRow('nudgeEmergencyThresholdPct', t('paramEmergency'), t('paramEmergencyHint')),
        React.createElement('p', { style: s.hint }, t('paramPctHint')),

        boolRow('autoModelContextLimit', t('paramAutoModel'), t('paramAutoModelHint')),
        boolRow('acpStatusProtectFlags', t('acpStatusProtectFlags'), t('acpStatusProtectFlagsHint')),
        boolRow('acpStatusCompressibleOnly', t('acpStatusCompressibleOnly'), t('acpStatusCompressibleOnlyHint')),
        React.createElement('div', { style: s.paramRow },
          React.createElement('div', { style: s.paramMain },
            React.createElement('label', { style: s.label, htmlFor: limitId }, t('paramModelLimit')),
            React.createElement('span', { style: s.fieldHint, id: limitId + '-hint' }, t('paramModelLimitHint')),
            baseLine('modelContextLimit') ? React.createElement('span', { style: s.baseNote }, baseLine('modelContextLimit')) : null,
          ),
          React.createElement('input', {
            type: 'number', step: '1', min: '1', id: limitId, 'aria-describedby': limitId + '-hint',
            style: s.numInput, disabled: !writable || st.busy,
            defaultValue: (typeof limitVal === 'number' ? String(limitVal) : ''),
            key: 'modelContextLimit:' + String(limitVal),
            onBlur: function (e) { writeInt(e.target.value); },
            onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); writeInt(e.target.value); } },
          }),
          React.createElement('button', {
            type: 'button', style: s.toggleBtn, disabled: !writable || st.busy,
            title: t('paramUnset'), onClick: function () { clearField('modelContextLimit'); },
          }, t('paramUnset')),
        ),

        React.createElement('div', { style: s.errText }, st.error),
        React.createElement('div', { style: s.status }, writable ? st.message : t('failed')),
      );
    }

    /** The section body. `scope` is a ConfigForm over the engine's namespace. */
    function WhitelistSection(props) {
      var t = props.t;
      var scope = props.scope;
      var list = props.list;
      var statePair = React.useState({ message: '', busy: false });
      var state = statePair[0];
      var setState = statePair[1];
      var invPair = React.useState({ phase: 'loading', entries: [], error: '' });
      var inv = invPair[0];
      var setInv = invPair[1];
      var draftPair = React.useState('');
      var draft = draftPair[0];
      var setDraft = draftPair[1];
      var installedOpenPair = React.useState(false);
      var installedOpen = installedOpenPair[0];
      var setInstalledOpen = installedOpenPair[1];

      var snap = scope.getSnapshot();
      var value = snap.value || {};
      var selected = Array.isArray(value.forceCompressPlugins) ? value.forceCompressPlugins : [];

      function loadInventory() {
        setInv({ phase: 'loading', entries: [], error: '' });
        list().then(function (snapshot) {
          var entries = (snapshot && Array.isArray(snapshot.entries)) ? snapshot.entries : [];
          // 同名去重：多个 composition 行可以 import 同一个包，白名单只认名字。
          var seen = {};
          var unique = [];
          for (var i = 0; i < entries.length; i += 1) {
            var entry = entries[i];
            var name = entry && typeof entry.moduleName === 'string' ? entry.moduleName : '';
            if (name === '' || seen[name] === true) continue;
            seen[name] = true;
            unique.push({ name: name, entryId: entry.entryId, enabled: entry.enabled !== false });
          }
          unique.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
          setInv({ phase: 'ready', entries: unique, error: '' });
        }, function (error) {
          setInv({ phase: 'failed', entries: [], error: String(error && error.message ? error.message : error) });
        });
      }

      React.useEffect(function () {
        // 只在挂载时读一次；设置页重开自然重读。
        loadInventory();
      }, []);

      function write(next) {
        var deduped = [];
        var seen = {};
        for (var i = 0; i < next.length; i += 1) {
          var name = next[i];
          if (typeof name !== 'string') continue;
          var trimmed = name.trim();
          if (trimmed === '' || seen[trimmed] === true) continue;
          seen[trimmed] = true;
          deduped.push(trimmed);
        }
        deduped.sort();
        setState({ message: t('saving'), busy: true });
        var rev = scope.getSnapshot().revision;
        scope.mutate([{ op: 'set', path: ['forceCompressPlugins'], value: deduped }], rev).then(function (ok) {
          setState({ message: ok === false ? t('failed') : t('saved'), busy: false });
        }, function () {
          setState({ message: t('failed'), busy: false });
        });
      }

      function toggle(name, checked) {
        var next = selected.filter(function (item) { return item !== name; });
        if (checked) next.push(name);
        write(next);
      }

      function addDraft() {
        var name = draft.trim();
        if (name === '') return;
        setDraft('');
        if (selected.indexOf(name) === -1) write(selected.concat([name]));
      }

      function renderInstalled() {
        if (inv.phase === 'loading') return React.createElement('p', { style: s.hint }, t('loading'));
        if (inv.phase === 'failed') {
          return React.createElement('div', { style: s.row },
            React.createElement('p', { style: s.hint, key: 'msg' }, t('loadFailed')),
            React.createElement('button', { type: 'button', style: s.button, key: 'retry', onClick: loadInventory }, t('retry')),
          );
        }
        if (inv.entries.length === 0) return React.createElement('p', { style: s.hint }, t('count', { n: 0 }));
        return React.createElement('div', null, inv.entries.map(function (entry) {
          var checked = selected.indexOf(entry.name) !== -1;
          return React.createElement('div', { key: entry.name, style: s.row },
            React.createElement('input', {
              type: 'checkbox',
              style: s.checkbox,
              checked: checked,
              onChange: function (e) { toggle(entry.name, e.target.checked); },
            }),
            React.createElement('div', { style: s.rowMain },
              React.createElement('span', { style: s.label }, entry.name + (entry.enabled ? '' : ' ' + t('disabled'))),
              React.createElement('span', { style: s.fieldHint }, entry.entryId ? String(entry.entryId) : ''),
            ),
          );
        }));
      }

      return React.createElement('div', { style: s.section },
        React.createElement(ParamsSection, { t: t, scope: scope }),

        React.createElement('h3', { style: s.blockTitle }, t('title')),
        React.createElement('p', { style: s.intro }, t('intro')),
        React.createElement('p', { style: s.warn }, t('warning')),

        React.createElement('div', { style: s.block },
          React.createElement('button', {
            type: 'button', style: s.collapseToggle,
            'aria-expanded': installedOpen,
            title: installedOpen ? t('expandInstalled') : t('collapseInstalled'),
            onClick: function () { setInstalledOpen(!installedOpen); },
          },
            React.createElement('span', {
              style: Object.assign({}, s.collapseArrow, { transform: installedOpen ? 'rotate(90deg)' : 'none' }),
            }, '\u25B6'),
            t('groupInstalled'),
          ),
          installedOpen ? React.createElement('p', { style: s.hint }, t('count', { n: inv.entries.length })) : null,
          installedOpen ? renderInstalled() : null,
        ),

        React.createElement('div', { style: s.block },
          React.createElement('h4', { style: s.blockTitle }, t('groupManual')),
          React.createElement('p', { style: s.hint }, t('manualHint')),
          React.createElement('div', { style: s.row },
            React.createElement('input', {
              type: 'text',
              style: s.input,
              value: draft,
              placeholder: t('manualPlaceholder'),
              onChange: function (e) { setDraft(e.target.value); },
              onKeyDown: function (e) {
                if (e.key === 'Enter') { e.preventDefault(); addDraft(); }
              },
            }),
            React.createElement('button', { type: 'button', style: s.button, onClick: addDraft }, t('add')),
          ),
        ),

        React.createElement('div', { style: s.block },
          React.createElement('h4', { style: s.blockTitle }, t('selected')),
          selected.length === 0
            ? React.createElement('p', { style: s.empty }, t('empty'))
            : React.createElement('div', { style: s.chipRow }, selected.map(function (name) {
              return React.createElement('span', { key: name, style: s.chip },
                name,
                React.createElement('button', {
                  type: 'button',
                  style: s.chipButton,
                  title: t('remove'),
                  onClick: function () { toggle(name, false); },
                }, '×'),
              );
            })),
        ),

        React.createElement('div', { style: s.status }, state.message),

        React.createElement('div', { style: s.block },
          React.createElement('h4', { style: s.blockTitle }, t('detectSection')),
          React.createElement(DetectSection, { t: t }),
        ),
      );
    }


    // ===== BEGIN inlined compressibility-core (source: scripts/compressibility-core.cjs) =====
    // 与 CLI 共用同一份算法源；浏览器无 module，UMD 走 globalThis 分支。
    (function () {
      var __savedModule;
      try { __savedModule = module; } catch (e) { __savedModule = undefined; }
      var __hadModule = (typeof module !== 'undefined');
      if (__hadModule) { try { module = undefined; } catch (e) {} }
/**
 * compressibility-core.js — 会话轨迹「注入帧可压缩性」分析的纯算法核心。
 *
 * 这份文件是命令行脚本 (analyze-compressibility.mjs) 与 web 设置面板
 * (client.js) 共享的唯一算法源，保证两边算出的数字逐位一致。
 *
 * 设计边界（有意为之，见 docs/form-spec.md）：
 *   - 纯机械：只做字符统计、集合运算、前缀比较。不调用 LLM，不做语义推断。
 *   - 不判「应该压什么」：只给出「按 form 语义表，可压体积会是多少」的度量。
 *   - uniqueInfoRatio 只作参考信号输出，不参与自动判定。
 *
 * 模块形态：UMD-like。Node 侧 module.exports；浏览器侧挂到
 * globalThis.CompressibilityCore。不依赖任何 node 内置模块。
 */
;(function (root, factory) {
  var api = factory()
  // 浏览器（无 module）只挂全局；Node（有 module.exports）两者都设，便于复用。
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  } else if (root) {
    root.CompressibilityCore = api
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  /** 输出 schema 版本。字段破坏性变更时必须递增。 */
  var SCHEMA_VERSION = 4

  /** form 语义表（docs/form-spec.md）：只有三值，未声明按 protected。 */
  var FORM_FOLDABLE = { all: true, latest: true }
  var FORM_BARRIER = { protected: true }

  /**
   * 运行时审计表（src/messages.ts）——form 之外的"按身份豁免"通道。
   * 分析器必须与运行时逐条对齐，否则会把引擎实际可压的族报成屏障、把引擎
   * 实际保护的用户帧报成可压。这些表是纯名单，不引入任何语义推断。
   */
  var METADATA_PLUGINS = { 'acp-nudge': true, 'dsh-proactive-compaction': true, 'billion-context': true }
  var REAL_CONTENT_PLUGINS = {
    '@deepseek-ai/dsh-system-prompt': true,
    'user-approval': true,
    'tools-ptc': true,
  }
  var REAL_CONTENT_KINDS = { 'runtime-context': true, 'ptc-mode': true, 'time-context': true }
  /**
   * 宿主状态快照通道（src/messages.ts:SNAPSHOT_CONTENT_KINDS / isHostSnapshotRow）：
   * 最新可见一份被运行时守卫（宿主 retained 行被替换就重贴），旧副本可折叠。
   */
  var SNAPSHOT_KINDS = { 'runtime-context': true, 'time-context': true }
  var AUDITED_RELAY_KINDS = { 'subagent-report': true, 'subagent-settled': true }
  var HOST_INSTRUCTION_KINDS = { 'agent-instructions': true, 'skill-catalog': true, 'compact-basic': true }

  /**
   * 运行时唯一认可的三值契约（src/messages.ts:749 FORM_TAGS / formTagOf）。
   * notice/snapshot/catalog/instructions 等是 producer 的历史拼写，引擎有意
   * 不认（messages.ts:735-739）。
   */
  var RUNTIME_RECOGNIZED = { all: true, latest: true, protected: true }

  /** 不看 form 也认的身份通道：metadata / real-content / 宿主策略 / 转述 / 用户。 */
  function auditedByRuntime(kind, plugin) {
    if (plugin === '-') plugin = undefined
    if (kind === 'compact-checkpoint') return true
    if (plugin !== undefined && METADATA_PLUGINS[plugin]) return true
    if (plugin !== undefined && REAL_CONTENT_PLUGINS[plugin]) return true
    if (HOST_INSTRUCTION_KINDS[kind]) return true
    if (REAL_CONTENT_KINDS[kind] || AUDITED_RELAY_KINDS[kind]) return true
    if (kind === 'user' || kind === '(no-kind)') return true
    return false
  }

  function runtimeRecognitionOf(family) {
    if (RUNTIME_RECOGNIZED[family.form]) return 'recognized'
    var audited = auditedByRuntime(family.kind, family.plugin)
    if (family.form === '(none)') return audited ? 'audited' : 'absent'
    return audited ? 'audited' : 'unrecognized-legacy-form'
  }

  /** 复刻 src/messages.ts 的 sourcePluginOf：V3 wrapper 与 V4 `plugin:<name>` 同表。 */
  function sourcePluginOf(source) {
    if (!source) return undefined
    var kind = typeof source.kind === 'string' ? source.kind : ''
    if (kind === 'plugin') return typeof source.plugin === 'string' && source.plugin ? source.plugin : undefined
    if (kind.indexOf('plugin:') === 0 && kind.length > 7) return kind.slice(7)
    if (typeof source.plugin === 'string' && source.plugin) return source.plugin
    return undefined
  }

  /**
   * 复刻运行时 classifySurfaceEventRaw（user/message 分支）+ 投影 provenance，
   * 输出分析器使用的五类：
   *   checkpoint   —— 压缩产物节点（引擎内部）
   *   metadata     —— 引擎自写元数据（可折叠）
   *   real-content —— 宿主真实内容通道（可折叠）
   *   real-user    —— 真实用户消息（内核原文保护，无窗口）
   *   instruction  —— 屏障
   */
  function runtimeClassOf(family) {
    var kind = family.kind
    var plugin = family.plugin
    if (plugin === '-') plugin = undefined
    var form = family.form
    if (kind === 'compact-checkpoint') return 'checkpoint'
    if (plugin !== undefined && METADATA_PLUGINS[plugin]) return 'metadata'
    if (plugin !== undefined && REAL_CONTENT_PLUGINS[plugin]) return 'real-content'
    if (kind === '(no-kind)' || kind === 'user') {
      return family.hasSkillCatalogMarker ? 'instruction' : 'real-user'
    }
    if (kind === 'plugin' || plugin !== undefined) {
      return FORM_FOLDABLE[form] ? 'real-content' : 'instruction'
    }
    if (HOST_INSTRUCTION_KINDS[kind]) return 'instruction'
    if (REAL_CONTENT_KINDS[kind] || AUDITED_RELAY_KINDS[kind]) return 'real-content'
    if (FORM_FOLDABLE[form]) return 'real-content'
    return 'instruction'
  }

  // ── 归一化与向量化 ──────────────────────────────────────────────────────────

  var normalize = function (s) { return s.replace(/\s+/g, ' ').trim() }

  function tokenSet(text) {
    var parts = normalize(text)
      .toLowerCase()
      .split(/[\s,.;:!?()[\]{}<>/\\|`"'=+\-*#]+/)
      .filter(function (w) { return w.length > 1 })
    var set = Object.create(null)
    for (var i = 0; i < parts.length; i++) set[parts[i]] = true
    return set
  }

  function jaccard(a, b) {
    var aKeys = Object.keys(a)
    if (aKeys.length === 0) return 0
    var bKeys = Object.keys(b)
    if (bKeys.length === 0) return 0
    var inter = 0
    for (var i = 0; i < aKeys.length; i++) if (b[aKeys[i]]) inter++
    var union = aKeys.length + bKeys.length - inter
    return union === 0 ? 0 : inter / union
  }

  function longestCommonPrefix(texts) {
    var list = texts.map(normalize)
    if (list.length === 0) return 0
    var prefix = list[0]
    for (var i = 1; i < list.length; i++) {
      var t = list[i]
      var j = 0
      while (j < prefix.length && j < t.length && prefix[j] === t[j]) j++
      prefix = prefix.slice(0, j)
      if (!prefix) break
    }
    return prefix.length
  }

  function semanticLines(text) {
    var seen = Object.create(null)
    var parts = normalize(text).split(/(?<=[。！？\n])/)
    for (var i = 0; i < parts.length; i++) {
      var x = parts[i].trim()
      if (x.length > 3) seen[x] = true
    }
    return Object.keys(seen)
  }

  var round4 = function (x) { return Math.round(x * 10000) / 10000 }

  // ── JSONL 解析（接受整段文本；node 与浏览器都走这里） ──────────────────────

  function parseSession(raw) {
    var events = []
    var badLines = 0
    var lineNo = 0
    var lines = raw.split('\n')
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i]
      lineNo++
      if (!line.trim()) continue
      try {
        events.push({ lineNo: lineNo, event: JSON.parse(line) })
      } catch (e) {
        badLines++
      }
    }
    return { events: events, badLines: badLines, totalLines: lineNo }
  }

  function userMessageOf(entry) {
    var event = entry.event
    if (!event || event.type !== 'user/message') return undefined
    var data = event.data || {}
    var content = Array.isArray(data.content) ? data.content : []
    var text = ''
    var imageCount = 0
    var fileCount = 0
    for (var i = 0; i < content.length; i++) {
      var block = content[i]
      if (block && block.type === 'text' && typeof block.text === 'string') text += block.text
      else if (block && block.type === 'image') imageCount++
      else if (block && block.type === 'file') fileCount++
    }
    return {
      seq: event.seq,
      source: data.source || {},
      text: text,
      imageCount: imageCount,
      fileCount: fileCount,
    }
  }

  function familyKeyOf(source) {
    var kind = typeof source.kind === 'string' ? source.kind : '(no-kind)'
    var plugin = sourcePluginOf(source)
    if (plugin === undefined) plugin = '-'
    var form = typeof source.form === 'string' ? source.form : '(none)'
    return { kind: kind, plugin: plugin, form: form, key: kind + ' | ' + plugin + ' | ' + form }
  }

  // ── 核心度量 ────────────────────────────────────────────────────────────────

  function analyzeFamily(frames) {
    var texts = frames.map(function (f) { return f.text })
    var normalized = texts.map(normalize)
    var uniq = Object.create(null)
    for (var i = 0; i < normalized.length; i++) uniq[normalized[i]] = true
    var chars = texts.reduce(function (s, t) { return s + t.length }, 0)

    var adjacentSims = []
    for (var j = 1; j < texts.length; j++) {
      adjacentSims.push(jaccard(tokenSet(texts[j - 1]), tokenSet(texts[j])))
    }
    var avgSim = adjacentSims.length
      ? adjacentSims.reduce(function (s, x) { return s + x }, 0) / adjacentSims.length
      : 0
    var maxSim = adjacentSims.length ? Math.max.apply(null, adjacentSims) : 0

    var lcp = longestCommonPrefix(texts)
    var prefixes = Object.create(null)
    for (var k = 0; k < normalized.length; k++) prefixes[normalized[k].slice(0, 120)] = true

    var ratio = null
    if (frames.length >= 2) {
      var newestLines = semanticLines(frames[frames.length - 1].text)
      var seen = Object.create(null)
      for (var n = 0; n < newestLines.length; n++) seen[newestLines[n]] = true
      var novel = 0
      var redundant = 0
      for (var m = frames.length - 2; m >= 0; m--) {
        var lines = semanticLines(frames[m].text)
        for (var q = 0; q < lines.length; q++) {
          if (seen[lines[q]]) redundant++
          else { novel++; seen[lines[q]] = true }
        }
      }
      var total = novel + redundant
      ratio = total === 0 ? null : novel / total
    }

    return {
      messages: frames.length,
      chars: chars,
      uniqueTexts: Object.keys(uniq).length,
      adjacentJaccard: { avg: round4(avgSim), max: round4(maxSim) },
      longestCommonPrefix: lcp,
      uniquePrefix120: Object.keys(prefixes).length,
      uniqueInfoRatio: ratio === null ? null : round4(ratio),
      media: {
        images: frames.reduce(function (s, f) { return s + f.imageCount }, 0),
        files: frames.reduce(function (s, f) { return s + f.fileCount }, 0),
      },
    }
  }

  function analyzeCadence(frames, turnStarts) {
    var perTurn = {}
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i]
      var turn = 0
      for (var t = 0; t < turnStarts.length; t++) {
        if (turnStarts[t].seq <= f.seq) turn = turnStarts[t].turn
        else break
      }
      perTurn[turn] = (perTurn[turn] || 0) + 1
    }
    var gaps = []
    for (var g = 1; g < frames.length; g++) gaps.push(frames[g].seq - frames[g - 1].seq)
    var avgGap = null
    var sdGap = null
    var cv = null
    if (gaps.length > 0) {
      avgGap = gaps.reduce(function (s, x) { return s + x }, 0) / gaps.length
      sdGap = Math.sqrt(gaps.reduce(function (s, x) { return s + (x - avgGap) * (x - avgGap) }, 0) / gaps.length)
      cv = avgGap === 0 ? null : sdGap / avgGap
    }
    return {
      perTurn: perTurn,
      turnsSeen: Object.keys(perTurn).length,
      gap: {
        avg: avgGap === null ? null : Math.round(avgGap),
        sd: sdGap === null ? null : Math.round(sdGap),
        max: gaps.length ? Math.max.apply(null, gaps) : null,
        cv: cv === null ? null : round4(cv),
      },
    }
  }

  function suggest(family) {
    var kind = family.kind
    var plugin = family.plugin
    var form = family.form
    var runtimeClass = runtimeClassOf(family)
    if (runtimeClass === 'checkpoint') {
      return {
        verdict: 'barrier', layer: 'engine-internal', runtimeClass: runtimeClass,
        reason: '压缩产物节点，由引擎的 checkpoint 判定处理，不走 form 生态',
      }
    }
    if (runtimeClass === 'instruction') {
      if (family.hasSkillCatalogMarker) {
        return {
          verdict: 'barrier', layer: 'skill-catalog', runtimeClass: runtimeClass,
          reason: '含 <available_skills> 标记：技能目录行，压掉会永久失去技能发现',
        }
      }
      if (HOST_INSTRUCTION_KINDS[kind]) {
        return {
          verdict: 'barrier', layer: 'host-policy', runtimeClass: runtimeClass,
          reason: '宿主策略行（' + kind + '），引擎无条件保护，form 声明也不能解除',
        }
      }
      if (FORM_BARRIER[form]) {
        return {
          verdict: 'barrier', layer: 'form-table', runtimeClass: runtimeClass,
          reason: 'form="protected"：producer 声明压掉会丢信息',
        }
      }
      if (form !== '(none)' && !RUNTIME_RECOGNIZED[form]) {
        return {
          verdict: 'barrier', layer: 'unknown-form', runtimeClass: runtimeClass,
          reason: 'form="' + form + '" 不在运行时三值契约内，且该 producer 不在运行时审计表——引擎按 protected 处理',
        }
      }
      return {
        verdict: 'barrier', layer: 'unknown-no-form', runtimeClass: runtimeClass,
        reason: plugin === '-'
          ? '无 source.form 且不在运行时审计表（宿主直发 kind），保守按屏障处理'
          : '插件 ' + plugin + ' 未声明可用 source.form，且不在运行时审计表；建议接入规范或由用户白名单',
      }
    }
    if (runtimeClass === 'real-user') {
      return {
        verdict: 'barrier', layer: 'user-verbatim', runtimeClass: runtimeClass,
        reason: '真实用户消息：内核原文保护没有窗口，所有真实用户消息都不可折叠（设计如此）',
      }
    }
    // metadata / real-content：运行时明确可折叠。
    if (plugin !== undefined && METADATA_PLUGINS[plugin]) {
      return {
        verdict: 'compressible', layer: 'runtime-audit', runtimeClass: runtimeClass,
        reason: '引擎自有元数据行（' + plugin + '），随所在段一起折叠',
      }
    }
    if (plugin !== undefined && REAL_CONTENT_PLUGINS[plugin]) {
      return {
        verdict: 'compressible', layer: 'runtime-audit', runtimeClass: runtimeClass,
        reason: '宿主真实内容通道（' + plugin + '），与 assistant 内容同等可折叠',
      }
    }
    if (REAL_CONTENT_KINDS[kind] || AUDITED_RELAY_KINDS[kind]) {
      if (SNAPSHOT_KINDS[kind] || form === 'snapshot') {
        return {
          verdict: 'compressible', layer: 'runtime-audit', runtimeClass: runtimeClass,
          reason: '宿主状态快照（' + (SNAPSHOT_KINDS[kind] ? kind : form) + '）：最新可见一份受保护（宿主在该 retained 行被替换时重贴快照），旧副本可折叠',
        }
      }
      return {
        verdict: 'compressible', layer: 'runtime-audit', runtimeClass: runtimeClass,
        reason: '运行时审计 kind（' + kind + '），与 assistant 内容同等可折叠',
      }
    }
    if (FORM_FOLDABLE[form]) {
      return {
        verdict: 'compressible', layer: 'form-table', runtimeClass: runtimeClass,
        reason: form === 'all'
          ? 'form="all"：每一帧都可重建，包括最新一帧'
          : 'form="latest"：同族只保留最新一帧，旧帧可压（最新帧运行时受保护）',
      }
    }
    return {
      verdict: 'barrier', layer: 'unknown-form', runtimeClass: runtimeClass,
      reason: '无法识别的帧形态，保守按屏障处理',
    }
  }

  // ── 主分析入口 ──────────────────────────────────────────────────────────────

  /**
   * @param {string} raw        JSONL 全文
   * @param {object} meta       可选：{ name, bytes, path } 来源信息
   * @returns {object|null}     分析结果；无 user/message 时返回 null
   */
  function analyze(raw, meta) {
    meta = meta || {}
    var parsed = parseSession(raw)
    var events = parsed.events

    var turnStarts = []
    for (var i = 0; i < events.length; i++) {
      var e = events[i].event
      if (e && e.type === 'turn/start' && e.data && typeof e.data.turn === 'number') {
        turnStarts.push({ turn: e.data.turn, seq: e.seq })
      }
    }
    turnStarts.sort(function (a, b) { return a.seq - b.seq })

    var families = Object.create(null)
    var order = []
    var totalUserMessages = 0
    for (var j = 0; j < events.length; j++) {
      var msg = userMessageOf(events[j])
      if (!msg) continue
      totalUserMessages++
      var fam = familyKeyOf(msg.source)
      if (!families[fam.key]) {
        families[fam.key] = { kind: fam.kind, plugin: fam.plugin, form: fam.form, key: fam.key, hasSkillCatalogMarker: false, frames: [] }
        order.push(fam.key)
      }
      if (msg.text.indexOf('<available_skills>') !== -1) families[fam.key].hasSkillCatalogMarker = true
      families[fam.key].frames.push(msg)
    }
    if (totalUserMessages === 0) return null

    var rows = []
    for (var k = 0; k < order.length; k++) {
      var f = families[order[k]]
      f.frames.sort(function (a, b) { return a.seq - b.seq })
      var metrics = analyzeFamily(f.frames)
      var cadence = analyzeCadence(f.frames, turnStarts)
      var advice = suggest(f)
      var row = { key: f.key, kind: f.kind, plugin: f.plugin, form: f.form }
      for (var key in metrics) if (Object.prototype.hasOwnProperty.call(metrics, key)) row[key] = metrics[key]
      row.runtimeClass = runtimeClassOf(f)
      row.runtimeRecognition = runtimeRecognitionOf(f)
      row.cadence = cadence
      row.suggestion = advice
      rows.push(row)
    }
    rows.sort(function (a, b) { return b.chars - a.chars })

    var totalChars = rows.reduce(function (s, r) { return s + r.chars }, 0)
    var compressibleChars = rows.filter(function (r) { return r.suggestion.verdict === 'compressible' })
      .reduce(function (s, r) { return s + r.chars }, 0)
    var formDistribution = {}
    var recognitionSummary = { recognized: 0, audited: 0, absent: 0, unrecognizedLegacyForm: 0 }
    var legacyFormChars = 0
    for (var d = 0; d < rows.length; d++) {
      var r = rows[d]
      if (!formDistribution[r.form]) formDistribution[r.form] = { families: 0, messages: 0, chars: 0 }
      formDistribution[r.form].families++
      formDistribution[r.form].messages += r.messages
      formDistribution[r.form].chars += r.chars
      if (r.runtimeRecognition === 'recognized') recognitionSummary.recognized++
      else if (r.runtimeRecognition === 'audited') recognitionSummary.audited++
      else if (r.runtimeRecognition === 'absent') recognitionSummary.absent++
      else {
        recognitionSummary.unrecognizedLegacyForm++
        legacyFormChars += r.chars
      }
    }
    recognitionSummary.unrecognizedLegacyFormChars = legacyFormChars

    return {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      generator: 'dsh-proactive-compaction/scripts/compressibility-core.cjs',
      input: {
        name: meta.name || null,
        path: meta.path || null,
        bytes: typeof meta.bytes === 'number' ? meta.bytes : null,
        lines: parsed.totalLines,
        badLines: parsed.badLines,
      },
      summary: {
        userMessages: totalUserMessages,
        families: rows.length,
        totalChars: totalChars,
        compressibleChars: compressibleChars,
        compressibleRatio: totalChars ? round4(compressibleChars / totalChars) : 0,
        barrierChars: totalChars - compressibleChars,
        turns: turnStarts.length,
      },
      runtimeRecognitionSummary: recognitionSummary,
      formDistribution: formDistribution,
      families: rows,
      notes: [
        'uniqueInfoRatio 是参考信号：高表示旧帧承载不可由最新帧重建的信息（不该压），低表示模板重述（可压）。它不参与 suggestion 的机械判定。',
        'cadence.gap.cv 低 = 固定节奏重注（状态/心跳类）；高 = 事件驱动新增。',
        'runtimeClass 复刻运行时的 classifySurfaceEventRaw + 投影 provenance：metadata/real-content 可折叠，real-user 受内核原文保护不可折叠，instruction 为屏障，checkpoint 由引擎内部处理。',
        'runtimeRecognition：recognized=form 在三值契约内；audited=form 缺失或为历史拼写，但 producer 在运行时审计表（metadata/real-content/宿主策略/转述/用户）；absent=两者都没有；unrecognized-legacy-form=历史拼写且不在审计表（真正的塌缩信号）。',
        'suggestion 只覆盖 form 语义表与运行时审计表；用户白名单在宿主配置中，本分析不读取。',
        '本文件可整份交给 agent 做 LLM 层解读，分析本身不做语义推断。',
      ],
    }
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    parseSession: parseSession,
    analyze: analyze,
    suggest: suggest,
    round4: round4,
  }
})

      if (__hadModule) { try { module = __savedModule; } catch (e) {} }
    })();
    var CompressibilityCore = globalThis.CompressibilityCore;
    // ===== END inlined compressibility-core =====


    /** 本地文件 → 同款算法 → 结果预览 + JSON 下载（全程在浏览器内，无 RPC）。 */
    function DetectSection(props) {
      var t = props.t;
      var pair = React.useState({ phase: 'idle', file: null, result: null, error: '', fileName: '' });
      var st = pair[0];
      var setSt = pair[1];

      function onPick(e) {
        var file = e.target.files && e.target.files[0];
        setSt({ phase: 'idle', file: file || null, result: null, error: '', fileName: file ? file.name : '' });
      }

      function run() {
        if (!st.file) { setSt(Object.assign({}, st, { phase: 'error', error: t('detectNoFile') })); return; }
        setSt(Object.assign({}, st, { phase: 'running', error: '', result: null }));
        var reader = new FileReader();
        reader.onload = function () {
          try {
            var result = CompressibilityCore.analyze(String(reader.result), {
              name: st.file.name, bytes: st.file.size, path: null,
            });
            if (!result) {
              setSt(Object.assign({}, st, { phase: 'error', error: t('detectEmpty') }));
              return;
            }
            setSt(Object.assign({}, st, { phase: 'done', result: result, error: '' }));
          } catch (err) {
            setSt(Object.assign({}, st, { phase: 'error', error: t('detectError') + String(err && err.message ? err.message : err) }));
          }
        };
        reader.onerror = function () {
          setSt(Object.assign({}, st, { phase: 'error', error: t('detectError') + 'FileReader' }));
        };
        reader.readAsText(st.file, 'utf-8');
      }

      function download() {
        if (!st.result) return;
        var text = JSON.stringify(st.result, null, 2);
        var blob = new Blob([text], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = (st.fileName || 'session') + '.compressibility.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 0);
      }

      function card(num, label) {
        return React.createElement('div', { style: s.statCard },
          React.createElement('span', { style: s.statNum }, String(num)),
          React.createElement('span', { style: s.statLabel }, label));
      }

      var body = [];
      body.push(React.createElement('h3', { key: 'h', style: s.blockTitle }, t('detectTitle')));
      body.push(React.createElement('p', { key: 'intro', style: s.intro }, t('detectIntro')));
      body.push(React.createElement('div', { key: 'pick', style: s.block },
        React.createElement('input', {
          type: 'file', accept: '.jsonl,application/json,text/plain',
          style: s.fileInput, onChange: onPick,
        }),
        React.createElement('button', {
          type: 'button', style: s.button, onClick: run,
          disabled: st.phase === 'running',
        }, st.phase === 'running' ? t('detectRunning') : t('detectRun')),
      ));

      if (st.phase === 'error') {
        body.push(React.createElement('p', { key: 'err', style: s.warn }, st.error));
      }
      if (st.phase === 'done' && st.result) {
        var sum = st.result.summary;
        var rec = st.result.runtimeRecognitionSummary || {};
        body.push(React.createElement('h4', { key: 'sh', style: s.blockTitle }, t('detectSummary')));
        body.push(React.createElement('div', { key: 'grid', style: s.statGrid },
          card(sum.userMessages, t('detectMsgs')),
          card(sum.families, t('detectFamilies')),
          card(sum.totalChars, t('detectChars')),
          card(sum.compressibleChars + ' (' + Math.round(sum.compressibleRatio * 100) + '%)', t('detectCompressible')),
          card((rec.unrecognizedLegacyForm || 0) + ' (' + (rec.unrecognizedLegacyFormChars || 0) + ')', t('detectLegacy')),
        ));
        body.push(React.createElement('p', { key: 'note', style: s.warn }, t('detectNote')));
        body.push(React.createElement('button', { key: 'dl', type: 'button', style: s.button, onClick: download }, t('detectDownload')));
      }

      return React.createElement('div', { style: s.section }, body);
    }

    // ── Context Insights dashboard (local read-only view) ────────────────
    // Renders only values delivered by the host RPC; no model call, no
    // conversation write, no session-event subscribes on the client.

    var ACP_DASH_CSS = `
      .acp-dash{
        --acp-fg:var(--dsw-alias-label-primary,#172337);--acp-muted:var(--dsw-alias-label-secondary,#627188);
        --acp-paper:var(--dsw-alias-bg-layer-1,#fff);--acp-rule:color-mix(in srgb,var(--acp-fg) 11%,transparent);
        --acp-wash:color-mix(in srgb,var(--acp-fg) 4%,transparent);
        --acp-input:#2463eb;--acp-window:#7f8aa9;--acp-tool:#008579;--acp-native:#cd5a0b;--acp-budget:#835ad1;--acp-error:#c62847;
        width:100%;height:100%;overflow:auto;isolation:isolate;container:insights / inline-size;box-sizing:border-box;
        color:var(--acp-fg);font-size:13px;line-height:1.5;font-variant-numeric:tabular-nums;
        padding:clamp(14px,2vw,28px) clamp(14px,2.4vw,36px) 100px;
      }
      :is([data-theme=dark],.dark,[data-color-scheme=dark]) .acp-dash{
        --acp-fg:var(--dsw-alias-label-primary,#e8edf7);--acp-muted:var(--dsw-alias-label-secondary,#acb9ce);--acp-paper:var(--dsw-alias-bg-layer-1,#1b202b);
        --acp-input:#79aaff;--acp-window:#a0adcd;--acp-tool:#4ad7bc;--acp-native:#ffab65;--acp-budget:#bf9dff;--acp-error:#fc869c;
      }
      @media(prefers-color-scheme:dark){
        .acp-dash:not([data-theme=light] *):not(.light *){
          --acp-fg:var(--dsw-alias-label-primary,#e8edf7);--acp-muted:var(--dsw-alias-label-secondary,#acb9ce);--acp-paper:var(--dsw-alias-bg-layer-1,#1b202b);
          --acp-input:#79aaff;--acp-window:#a0adcd;--acp-tool:#4ad7bc;--acp-native:#ffab65;--acp-budget:#bf9dff;--acp-error:#fc869c;
        }
      }
      .acp-dash *{box-sizing:border-box}
      .acp-dash :is(h1,h2){color:inherit;font-size:16px;line-height:1.4;letter-spacing:-.02em;margin:0;font-weight:650}
      .acp-dash h1{font-size:21px}
      .acp-dash :is(button,select){font:inherit;color:inherit;cursor:pointer;background:none;border:none;margin:0;padding:0;line-height:1.4}
      .acp-dash button:disabled{opacity:.5;cursor:default}
      .acp-dash :focus-visible{outline:2px solid var(--acp-input);outline-offset:3px}
      .acp-dash :is(.acp-btn,.acp-select){display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--acp-rule);border-radius:7px;height:31px;padding:0 10px;max-width:240px;white-space:nowrap;font-size:12px}
      .acp-dash .acp-btn:hover:not(:disabled),.acp-dash .acp-row:hover{background:var(--acp-wash)}
      .acp-dash-top,.acp-line,.acp-panel-head,.acp-pages,.acp-notice,.acp-legend,.acp-stats{display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px}
      .acp-dash-top,.acp-panel-head,.acp-notice{justify-content:space-between}
      .acp-dash-top{margin-bottom:18px}
      .acp-sub,.acp-legend,.acp-stats,.acp-local-note,.acp-pages{color:var(--acp-muted);font-size:12px}
      .acp-route{max-width:50cqi;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .acp-dash .acp-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px 0;padding:18px 0;border-radius:12px;
        background:linear-gradient(108deg,color-mix(in srgb,var(--acp-input) 8%,transparent),color-mix(in srgb,var(--acp-input) 3%,transparent));
        border:1px solid color-mix(in srgb,var(--acp-input) 9%,transparent)}
      .acp-metric{padding-inline:clamp(12px,2.35cqi,32px);min-width:0;overflow-wrap:anywhere}
      .acp-metric+.acp-metric{border-left:1px solid var(--acp-rule)}
      .acp-value{font-size:clamp(21px,3.1cqi,30px);line-height:1.25;letter-spacing:-.035em;font-weight:650;margin:5px 0}
      .acp-metric:first-child .acp-value{color:var(--acp-input)}
      .acp-metric:nth-child(3) .acp-value{color:var(--acp-native)}
      .acp-panel{margin-top:23px;min-width:0;display:flex;flex-direction:column;gap:13px}
      .acp-panel+.acp-panel{border-top:1px solid var(--acp-rule);padding-top:21px}
      .acp-legend-item,.acp-badge,.acp-stat{display:inline-flex;align-items:center;gap:6px}
      .acp-stat b{color:var(--acp-fg);font-weight:600}
      .acp-stats{justify-content:space-between;gap:8px 16px}
      .acp-dash .acp-toggle{display:inline-flex;align-items:center;gap:6px;color:var(--acp-muted);font-size:12px;white-space:nowrap}
      .acp-dash .acp-toggle[aria-pressed=false] .acp-line-key{border-color:var(--acp-rule)!important}
      .acp-dash .acp-toggle[aria-pressed=true] .acp-check{background:var(--acp-budget);border-color:var(--acp-budget);color:white}
      .acp-check{display:inline-grid;place-items:center;font-size:10px;line-height:1;border:1px solid var(--acp-window);width:13px;height:13px;border-radius:3px}
      .acp-advice{color:var(--acp-muted);font-size:12px;display:flex;gap:8px;align-items:flex-start;margin-top:10px}
      .acp-advice svg{flex:none;margin-top:2px;color:var(--acp-native)}
      .acp-dash .acp-entries{display:grid;gap:4px;margin-top:8px;font-size:12px;color:var(--acp-muted)}
      .acp-dash .acp-entries .acp-line{gap:4px 18px}
      .acp-dash .acp-toggle:hover,.acp-dash .acp-link{color:var(--acp-input)}
      .acp-dash .acp-link{font-size:12px;text-align:start}
      .acp-segments{display:inline-flex;gap:2px;flex-wrap:wrap;border-radius:8px;padding:3px;background:var(--acp-wash)}
      .acp-dash .acp-segments button{padding:4px 10px;border-radius:6px;white-space:nowrap;font-size:12px;color:var(--acp-muted)}
      .acp-dash .acp-segments button:is(:hover,[aria-pressed=true]){color:var(--acp-input)}
      .acp-dash .acp-segments button[aria-pressed=true]{background:var(--acp-paper);box-shadow:0 1px 3px #1526481c,0 0 0 1px var(--acp-rule);font-weight:600}
      .acp-line-key{display:inline-block;width:18px;border-top:2px solid;flex:none}
      .acp-glyph{display:inline-block;flex:none;width:9px;height:9px;border:2px solid var(--acp-muted);background:var(--acp-paper)}
      .acp-glyph-acp{border-radius:50%;border-color:var(--acp-tool)}
      .acp-glyph-dsh{transform:rotate(45deg);border-color:var(--acp-native);margin-inline:1px}
      .acp-plot{position:relative;height:clamp(186px,26cqi,300px);margin:11px 9px 26px 49px;cursor:crosshair;font-size:11px;color:var(--acp-muted);touch-action:pan-y}
      .acp-plot-cache{height:104px}
      .acp-savings{--gain:var(--acp-tool);padding:12px 15px;margin:12px 0;border-radius:10px;border:1px solid color-mix(in srgb,var(--gain) 17%,transparent);background:color-mix(in srgb,var(--gain) 4%,transparent)}
      .acp-savings.acp-growth{--gain:var(--acp-native)}
      .acp-saving-head,.acp-saving-result,.acp-saving-comparison{display:flex;align-items:center;flex-wrap:wrap;gap:5px 10px}
      .acp-saving-head{justify-content:space-between;gap:10px 22px}
      .acp-saving-result strong{font-size:23px;font-weight:680;color:var(--gain);line-height:1.25;letter-spacing:-.03em}
      .acp-saving-result b{font-size:14px;font-weight:600;color:var(--gain)}
      .acp-saving-comparison{flex:1 1 245px;max-width:410px;justify-content:space-between;font-size:12px;color:var(--acp-muted);line-height:1.3}
      .acp-saving-track{flex:1 0 100%;background:color-mix(in srgb,var(--gain) 15%,transparent);height:5px;border-radius:4px;overflow:hidden}
      .acp-saving-track>div{height:100%;background:var(--gain);border-radius:4px}
      .acp-dash .acp-cost-btn{display:inline-flex;gap:5px;align-items:center;justify-content:center;color:var(--acp-input);font-size:12px;line-height:24px}
      .acp-cost-btn[aria-expanded=true] svg{transform:rotate(180deg)}
      .acp-cost-body{border-top:1px solid var(--acp-rule);padding-top:12px;margin-top:12px;display:grid;grid-template-columns:minmax(0,1fr);gap:9px;font-size:12px}
      .acp-cost-body .acp-history{max-height:none}
      .acp-cost-body .acp-table :is(td,th):not(:first-child){text-align:right}
      .acp-comparison{background:var(--acp-paper);padding:12px;border-radius:8px;display:flex;flex-direction:column;gap:6px}
      .acp-comparison summary{color:var(--acp-input)}
      .acp-miss{color:var(--acp-native)}
      .acp-rates{margin:9px 0}
      .acp-rates label{display:inline-flex;gap:6px;align-items:center;color:var(--acp-muted)}
      .acp-rates input{width:100px;font:inherit;color:var(--acp-fg);background:var(--acp-paper);padding:6px 8px;border:1px solid var(--acp-rule);border-radius:6px}
      @container insights (max-width:765px){
        .acp-saving-comparison{order:3;max-width:none;flex:1 0 100%}
        .acp-saving-result strong{font-size:20px}
        .acp-saving-head{gap:8px}
      }
      @container insights (max-width:460px){
        .acp-savings{padding:11px 12px}
        .acp-saving-result{width:100%}
        .acp-saving-result>span{flex-basis:100%}
        .acp-saving-comparison{order:0}
      }
      .acp-totals,.acp-plotted,.acp-dash .acp-latest{display:flex;align-items:center;flex-wrap:wrap;gap:7px 18px}
      .acp-totals{margin-top:15px;line-height:1.5;font-size:13px}
      .acp-totals strong{font-size:17px;letter-spacing:-.02em}
      .acp-totals .acp-sub{padding-inline-start:14px;border-left:1px solid var(--acp-rule)}
      .acp-plotted{font-size:12px;color:var(--acp-fg)}
      .acp-dash .acp-latest{width:100%;background:var(--acp-wash);padding:11px 13px;border-radius:8px;text-align:start;font-size:12px}
      .acp-dash .acp-latest:hover{background:color-mix(in srgb,var(--acp-input) 7%,transparent)}
      .acp-latest .acp-link{margin-inline-start:auto}
      .acp-plot:not(.acp-plot-cache){height:clamp(250px,29cqi,350px)}
      .acp-plot-rail{--acp-rail:167px;margin-right:var(--acp-rail)}
      .acp-axis{position:absolute;top:0;left:100%;height:100%;width:var(--acp-rail)}
      .acp-axis svg{width:20px}
      .acp-axis-label{display:flex;justify-content:space-between;align-items:center;gap:6px;white-space:nowrap;font-size:12px;line-height:1.2}
      .acp-axis .acp-axis-label{position:absolute;left:25px;right:0;transform:translateY(-50%)}
      .acp-axis-label b{font-weight:600}
      .acp-axis-value{font-weight:500;color:var(--acp-muted)}
      .acp-above{display:flex;align-items:center;justify-content:space-between;gap:8px 20px;padding:7px 0 7px 14px;border-block:1px dashed var(--acp-rule);font-size:12px;color:var(--acp-muted)}
      .acp-above>div:last-child{flex:1}
      .acp-outside{display:flex;align-items:center;gap:8px;min-height:19px}
      .acp-outside .acp-line-key{border-top:1px dashed;flex:1;opacity:.75}
      .acp-outside .acp-axis-label{width:142px}
      .acp-hit{position:absolute;top:0;bottom:0;cursor:pointer;width:8px;transform:translateX(-50%)}
      .acp-dash .acp-number-tag{position:absolute;transform:translateX(-50%);font-size:11px;line-height:17px;font-weight:650;padding:0 5px;background:color-mix(in srgb,currentColor 9%,transparent);border-radius:4px;white-space:nowrap}
      .acp-dash .acp-number-tag:hover{box-shadow:inset 0 0 0 1px currentColor}
      @container insights (max-width:750px){
        .acp-plot-rail{--acp-rail:105px}
        .acp-axis .acp-axis-label{display:grid;gap:0;font-size:11px;line-height:1.08}
        .acp-totals,.acp-plotted,.acp-dash .acp-latest{gap:6px 12px}
        .acp-totals .acp-sub{padding:0;border:none}
      }
      @container insights (max-width:510px){
        .acp-plot-rail{--acp-rail:86px}
        .acp-axis svg{width:13px}
        .acp-axis .acp-axis-label{left:16px;font-size:10px}
        .acp-above{padding-left:0}
        .acp-totals strong{width:100%}
        .acp-axis-label{font-size:11px}
        .acp-plotted .acp-sub{width:100%}
        .acp-dash .acp-latest{gap:6px 10px}
        .acp-dash .acp-latest .acp-link{margin:0}
        .acp-plot-rail .acp-tip{width:min(235px,calc(100% + 76px))}
      }

      .acp-plot svg,.acp-grid,.acp-tick,.acp-y,.acp-point,.acp-mark,.acp-cursor{position:absolute;pointer-events:none}
      .acp-plot svg{inset:0;display:block;height:100%;overflow:visible}
      .acp-plot>svg{width:100%}
      .acp-grid{inset-inline:0;border-top:1px dashed var(--acp-rule)}
      .acp-grid:first-child{border-top-style:solid}
      .acp-y{right:calc(100% + 9px);transform:translateY(-50%);white-space:nowrap}
      .acp-tick{top:calc(100% + 8px);transform:translateX(-50%);white-space:nowrap}
      .acp-point,.acp-mark{transform:translate(-50%,-50%)}
      .acp-point{height:10px;width:10px;border:2px solid var(--acp-paper);border-radius:50%;background:var(--acp-input)}
      .acp-dash .acp-mark{position:absolute;pointer-events:auto;display:flex;align-items:center;justify-content:center;width:18px;height:21px;gap:1px;border-radius:6px;z-index:1}
      .acp-mark .acp-glyph{width:11px;height:11px;box-shadow:0 0 0 1.5px var(--acp-paper)}
      .acp-mark:hover .acp-glyph,.acp-mark:focus-visible .acp-glyph{scale:1.22}
      .acp-cursor{inset-block:0;border-left:1px dashed var(--acp-input)}
      .acp-tip{position:absolute;z-index:3;pointer-events:none;top:0;width:min(220px,100%);padding:11px 12px;color:var(--acp-fg);background:var(--acp-paper);border-radius:9px;font-size:12px;overflow-wrap:anywhere;border:1px solid var(--acp-rule);box-shadow:0 6px 20px #17233721}
      .acp-tip .acp-line{justify-content:space-between;margin:4px 0;gap:2px 6px}
      .acp-tip b{font-weight:600}
      .acp-dash summary{cursor:pointer;color:var(--acp-muted);font-size:12px}
      .acp-dash details[open]>summary{margin-bottom:9px}
      .acp-table-wrap{width:100%;overflow:auto}
      .acp-history{max-height:340px}
      .acp-dash .acp-table{border-collapse:separate;border-spacing:0;width:100%;text-align:left;white-space:nowrap;color:inherit;font-size:12px;margin:0}
      .acp-table :is(td,th){text-align:left;vertical-align:middle;padding:10px 11px;border:0;border-bottom:1px solid var(--acp-rule);font-weight:400}
      .acp-table thead th{background:color-mix(in srgb,var(--acp-fg) 4%,var(--acp-paper));font-size:12px;color:var(--acp-muted);font-weight:500;padding-block:8px;position:sticky;top:0;z-index:1}
      .acp-table thead th:first-child{border-top-left-radius:8px}
      .acp-table thead th:last-child{border-top-right-radius:8px}
      .acp-table tbody tr:last-child>*{border-bottom:none}
      .acp-table .acp-topic{white-space:normal;overflow-wrap:anywhere;min-width:150px}
      .acp-table .acp-number{text-align:right}
      .acp-row{cursor:pointer}
      .acp-row.is-open,.acp-details{background:color-mix(in srgb,var(--acp-input) 4%,transparent)}
      .acp-row.is-open>*{border-bottom:0}
      .acp-badge{color:var(--acp-muted);font-size:12px;background:color-mix(in srgb,currentColor 8%,transparent);border-radius:5px;font-weight:550;padding:3px 7px}
      .acp-badge-acp,.acp-down{color:var(--acp-tool)}
      .acp-badge-dsh{color:var(--acp-native)}
      .acp-dash .acp-expand{display:flex;width:100%;gap:6px;align-items:center;text-align:start}
      .acp-dash .acp-expand[aria-expanded=true] svg{transform:rotate(90deg)}
      .acp-dash .acp-details td{padding:0 12px 12px 26px;white-space:normal;max-width:0;overflow-wrap:anywhere}
      .acp-details .acp-line{gap:5px 14px}
      .acp-details .acp-sub{margin-top:5px}
      .acp-pages{justify-content:flex-end}
      .acp-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
      .acp-stack{height:13px;border-radius:5px;overflow:hidden;display:flex;gap:2px}
      .acp-swatch{width:9px;height:9px;border-radius:3px}
      .acp-notice,.acp-empty{border-radius:8px;background:var(--acp-wash);padding:12px 14px;margin:10px 0;overflow-wrap:anywhere}
      .acp-empty{text-align:center;padding:22px 8px;color:var(--acp-muted)}
      .acp-error{color:var(--acp-error)}
      .acp-local-note{text-align:center;margin-top:22px}
      @container insights (max-width:700px){
        .acp-dash .acp-metrics{grid-template-columns:repeat(2,minmax(0,1fr));padding-block:14px}
        .acp-metric:nth-child(3){border-left:0}
        .acp-dash .acp-wide{display:none}
        .acp-row td,.acp-table th{padding-inline:7px}
        .acp-dash .acp-segments button{padding-inline:8px}
        .acp-legend,.acp-line{gap:7px 10px}
        .acp-stats{justify-content:flex-start}
      }
      @container insights (max-width:490px){
        .acp-dash h1{font-size:18px}
        .acp-dash .acp-compact-hide{display:none}
        .acp-metric{padding-inline:10px;font-size:12px}
        .acp-metric .acp-sub{font-size:11px}
        .acp-plot{margin-left:41px}
        .acp-dash .acp-mark{width:12px}
        .acp-dash .acp-badge{padding:2px 5px}
        .acp-tip{width:100%;top:10%}
      }
    `

    function acpPositive(v) {
      return typeof v === 'number' && isFinite(v) && v > 0 ? v : 0
    }

    function acpFmtTokens(v) {
      var n = typeof v === 'number' && isFinite(v) ? v : 0
      if (n >= 1000000) return (n / 1000000).toFixed(n >= 10000000 ? 1 : 2) + 'M'
      if (n >= 1000) return (n / 1000).toFixed(n >= 100000 ? 0 : 1) + 'K'
      return String(Math.round(n))
    }

    function acpFmtPct(v, digits) {
      if (typeof v !== 'number' || !isFinite(v)) return '—'
      return v.toFixed(digits == null ? 1 : digits) + '%'
    }

    function acpExact(v) {
      return typeof v === 'number' && isFinite(v) ? Math.round(v).toLocaleString('en-US') : '—'
    }

    function acpNativeLabel(limits, t) {
      if (limits.nativeStatus === 'disabled') return t('dashDisabled')
      if (!acpPositive(limits.nativeThreshold)) return t('dashUnknown')
      return acpExact(limits.nativeThreshold) + (limits.nativeStatus === 'estimated' ? ' · ' + t('dashEstimated') : '')
    }

    var ACP_SOURCE_LABELS = {
      acp: 'dashAcp', 'acp-tool': 'dashAcpTool', 'acp-command': 'dashAcpCommand', 'acp-overflow': 'dashAcpOverflow',
      dsh: 'dashDsh', 'dsh-command': 'dashDshCommand',
    }

    function acpFamily(source) {
      return !Object.hasOwn(ACP_SOURCE_LABELS, source) ? 'unknown' : source.startsWith('acp') ? 'acp' : 'dsh'
    }

    function acpSource(source, t) {
      var family = acpFamily(source)
      return {
        family, label: t(family === 'unknown' ? 'dashUnknown' : ACP_SOURCE_LABELS[source]),
        color: family === 'acp' ? 'var(--acp-tool)' : family === 'dsh' ? 'var(--acp-native)' : 'currentColor',
      }
    }

    function acpDataTable(label, columns, rows, key) {
      var h = React.createElement
      return h('div', { className: 'acp-table-wrap acp-history', role: 'region', tabIndex: 0, 'aria-label': label, key: key },
        h('table', { className: 'acp-table', 'aria-label': label },
          h('thead', null, h('tr', null, columns.map(function (col) { return h('th', { key: col, scope: 'col' }, col) }))),
          h('tbody', null, rows),
        ),
      )
    }

    function acpTime(ms, seconds) {
      if (!acpPositive(ms)) return '—'
      const stamp = new Date(ms)
      if (!Number.isFinite(stamp.getTime())) return '—'
      const parts = [stamp.getHours(), stamp.getMinutes()]
      if (seconds) parts.push(stamp.getSeconds())
      return parts.map(n => String(n).padStart(2, '0')).join(':')
    }

    function acpOptions(label, options, selected, onSelect) {
      const h = React.createElement
      return h('div', { className: 'acp-segments', role: 'group', 'aria-label': label },
        options.map(([id, text]) => h('button', {
          key: id, type: 'button', 'aria-pressed': selected === id, onClick: () => onSelect(id),
        }, text)))
    }

    function acpGlyph(family) {
      return React.createElement('span', { key: family, 'aria-hidden': true, className: 'acp-glyph acp-glyph-' + family })
    }

    function acpBadge(source, t) {
      const info = acpSource(source, t)
      return React.createElement('span', { className: 'acp-badge acp-badge-' + info.family },
        acpGlyph(info.family), info.family === 'unknown' ? t('dashMissing') : info.label)
    }

    function acpOverview(sess, t) {
      const h = React.createElement
      const { pressure, timeline = [] } = sess
      const limits = sess.limits || {}
      const win = (pressure || sess.manualGuides)?.window
      const model = acpPositive(limits.modelWindow)
      const native = acpPositive(limits.nativeThreshold)
      const current = pressure?.tokens ?? timeline.at(-1)?.tokens
      const margin = native - current
      const manual = win?.source === 'explicit'
      const remaining = Number.isFinite(current) && native
        ? t(margin >= 0 ? 'dashRemaining' : 'dashOver').replace('{n}', acpExact(Math.abs(margin)))
        : t('dashPolicy')
      function metric(label, value, note, hint) {
        return h('div', { className: 'acp-metric', title: hint },
          h('div', null, t(label)), h('div', { className: 'acp-value' }, value),
          h('div', { className: 'acp-sub' }, note))
      }
      const budget = !win ? '—' : win.source === 'default' ? t('dashFallback')
        : win.configuredLimit ? t('dashCapped').replace('{n}', acpExact(win.configuredLimit))
          : manual ? t('dashManual') : t('dashReservation').replace('{n}', acpExact(win.outputReserved))
      return h('div', { className: 'acp-metrics', key: 'overview' },
        metric(pressure ? 'dashCardContext' : 'dashLatest', acpExact(current),
          model && Number.isFinite(current) ? t('dashCurrentUsage').replace('{pct}', acpFmtPct(current / model * 100))
            : pressure && win ? t('dashUsed').replace('{pct}', acpFmtPct(pressure.usagePct)) : '—'),
        metric('dashModelWindow', acpExact(model || null),
          !model ? t('dashMissingWindow') : limits.provider || t('dashReported'), model ? t('dashReported') : undefined),
        metric('dashNativeLine', limits.nativeStatus === 'disabled' ? t('dashDisabled') : acpExact(native || null),
          native ? (limits.nativeStatus === 'estimated' ? t('dashEst') + ' · ' : '') + remaining
            : limits.nativeStatus === 'disabled' ? t('dashPolicy') : t('dashUnknownLimit'),
          limits.nativeStatus === 'estimated' ? t('dashEstimated') : t('dashNativeNote')),
        metric('dashCardWindow', acpExact(win?.limit), budget + (pressure && win ? ' · ' + t('dashBudgetUse').replace('{pct}', acpFmtPct(pressure.usagePct)) : ''),
          manual ? t('dashManualHint') : win && t('dashWindowNote').replace('{raw}', acpExact(win.rawLimit)).replace('{reserved}', acpExact(win.outputReserved))))
    }

    // Number successful operations before any time, page or source filter.
    // Legacy rows can locate a marker, but cannot prove a call count.
    function acpOperations(history) {
      const groups = new Map()
      let ordinal = 0
      for (const row of history) {
        const known = Number.isSafeInteger(row.operationSeq)
        const id = known ? 'op/' + row.operationSeq : 'interval/' + row.afterRequest + '/' + row.source
        if (!groups.has(id)) groups.set(id, { ...row, id, ordinal: known ? ++ordinal : null, rows: [] })
        groups.get(id).rows.push(row)
      }
      return Array.from(groups.values())
    }

    function acpCounts(operations) {
      const counts = { all: 0, acp: 0, dsh: 0, unknown: 0, unresolved: 0 }
      for (const op of operations) {
        if (op.ordinal == null) counts.unresolved += op.rows.length
        else {
          counts.all++
          counts[acpFamily(op.source)]++
        }
      }
      return counts
    }

    // Compare the footprint at a single point in time. A cumulative
    // replacement is not a provider's billed saving on each later request.
    function acpSavingsView(sess) {
      const { stats = {}, timeline = [], pressure } = sess
      const history = Array.isArray(sess.history) ? sess.history : []
      const accounting = stats.contextSavings
      const delta = accounting?.netTokens ?? stats.totalSavedTokens
      const missing = accounting?.missing ?? history.filter(row => row.savedTokens === null).length
      // The last request is not a valid baseline for a subsequent, unmetered fold.
      const pending = history.length > 0 && history.at(-1).afterTokens == null
      const current = pressure?.tokens ?? (pending ? null : timeline.at(-1)?.tokens)
      const baseline = !missing && Number.isFinite(delta) && current > 0 ? current + delta : null
      const pct = baseline > 0 ? Math.abs(delta) / baseline * 100 : null
      return { delta, missing, current, baseline, pct, accounting }
    }

    // This calculator deliberately prices two observed inputs only. Users
    // supply their rates; the plugin neither fetches nor persists prices.
    function AcpInputComparison({ before, after, request, t }) {
      const h = React.createElement
      const [rates, setRates] = React.useState({})
      const fields = [['input', 'dashInputMiss'], ['cacheRead', 'dashReadCost'], ['cacheWrite', 'dashWriteCost']]
        .filter(([key]) => before[key] > 0 || after[key] > 0)
      const sameRoute = !!before.provider && !!before.model && before.provider === after.provider && before.model === after.model
      const quoted = fields.length > 0 && fields.every(([key]) => rates[key]?.trim())
      const valid = quoted && fields.every(([key]) => Number.isFinite(Number(rates[key])) && Number(rates[key]) >= 0)
      const cost = point => fields.reduce((sum, [key]) => sum + point[key] * Number(rates[key]) / 1e6, 0)
      const from = valid ? cost(before) : null
      const to = valid ? cost(after) : null
      const money = value => value.toLocaleString('en-US', { maximumSignificantDigits: 6 })
      const missIncrease = before.tokens > after.tokens && after.input > before.input
      // When writes are unchanged, the two input costs match exactly where
      // the extra uncached tokens cost as much as the reduced cache reads.
      const fewerReads = before.cacheRead - after.cacheRead
      const breakEven = sameRoute && missIncrease && before.cacheWrite === after.cacheWrite && fewerReads > 0
        ? (after.input - before.input) / fewerReads * 100 : null
      const pair = (label, key) => h('span', { key, className: 'acp-stat' }, t(label),
        h('b', null, acpExact(before[key]) + ' → ' + acpExact(after[key])))
      return h('div', { className: 'acp-comparison' },
        h('div', { className: 'acp-line' }, h('strong', null, t('dashCostPair') + ' · #' + request + ' → #' + (request + 1)),
          pair('dashInput', 'tokens'), pair('dashInputMiss', 'input'), pair('dashReadCost', 'cacheRead'),
          (before.cacheWrite > 0 || after.cacheWrite > 0) && pair('dashWriteCost', 'cacheWrite')),
        missIncrease && h('div', { className: 'acp-miss' },
          t('dashMissWarning').replace('{n}', acpExact(after.input - before.input)),
          breakEven != null && ' ' + t('dashBreakEven').replace('{pct}', breakEven < .05 ? '<0.1%' : acpFmtPct(breakEven))),
        sameRoute && fields.length > 0 && h('details', null,
          h('summary', null, t('dashInputRate')),
          h('div', { className: 'acp-sub' }, t('dashInputRateHint')),
          h('div', { className: 'acp-line acp-rates' }, fields.map(([key, label]) =>
            h('label', { key }, t(label), h('input', {
              type: 'number', min: '0', step: 'any', inputMode: 'decimal', autoComplete: 'off',
              value: rates[key] ?? '', placeholder: '—',
              onChange: e => setRates({ ...rates, [key]: e.currentTarget.value }),
            })))),
          quoted && h('div', { className: 'acp-sub', role: 'status' },
            valid && Number.isFinite(from + to)
              ? t('dashInputCost') + '  ' + money(from) + ' → ' + money(to) +
                (from > 0 && from !== to ? ' · ' + t(to < from ? 'dashDeltaShare' : 'dashUpShare')
                  .replace('{pct}', acpFmtPct(Math.abs(to - from) / from * 100)) : '')
              : t('dashInvalidPrice'))))
    }

    function acpBillingDetails(sess, savings, t) {
      const h = React.createElement
      const { stats = {}, timeline = [], history, limits } = sess
      const usage = stats.usageTotals
      const { accounting, baseline, missing } = savings
      const request = history?.at(-1)?.afterRequest
      const afterIndex = request - ((sess.totalPoints || timeline.length) - timeline.length)
      const before = timeline[afterIndex - 1]
      const after = timeline[afterIndex]
      const callsMissing = (usage?.main?.missingRequests || 0) + (usage?.summary?.missingRequests || 0)
      const columns = ['dashSourceType', 'dashUsageCalls', 'dashInputMiss', 'dashReadCost', 'dashWriteCost', 'dashOutputCost', 'dashRecordedTotal']
      const rows = usage ? [['dashMainUsage', usage.main], ['dashSummaryUsage', usage.summary]]
        .filter(([, group]) => group?.requests > 0) : []
      return h('div', { className: 'acp-cost-body' },
        h('div', null, t('dashBillingCaveat')),
        h('div', { className: 'acp-sub' },
          accounting ? t('dashSaveBasis') : t('dashOldSavings'),
          accounting?.estimated > 0 && ' ' + t('dashLegacyEstimate').replace('{n}', accounting.estimated),
          missing > 0 && ' ' + t('dashRecordGap').replace('{n}', missing),
          limits?.modelWindow > 0 && baseline > limits.modelWindow && ' ' + t('dashExceedsWindow')),
        before && after && !before.inputMissing && !after.inputMissing && before.hitPct != null && after.hitPct != null &&
          h(AcpInputComparison, { key: request, request, before, after, t }),
        rows.length ? h(React.Fragment, null,
          h('strong', null, t('dashAllUsage')),
          acpDataTable(t('dashAllUsage'), columns.map(key => t(key)), rows.map(([label, group]) =>
            h('tr', { key: label }, h('th', { scope: 'row' }, t(label)),
              ['requests', 'input', 'cacheRead', 'cacheWrite', 'output', 'total'].map(key =>
                h('td', { key }, acpExact(group[key]))))), 'usage'),
          h('div', { className: 'acp-sub' }, t('dashUnreported'),
            !!callsMissing && ' ' + t('dashUnpriced').replace('{n}', callsMissing)))
          : h('div', { className: 'acp-sub' }, t('dashNoRecordedUsage'),
            !!callsMissing && ' ' + t('dashUnpriced').replace('{n}', callsMissing)))
    }

    function AcpSavings({ sess, t }) {
      const h = React.createElement
      const [expanded, setExpanded] = React.useState(false)
      const savings = acpSavingsView(sess)
      const roi = sess.stats?.payback
      const { delta, missing, current, baseline, pct } = savings
      const increased = delta < 0
      const available = pct != null && Number.isFinite(pct)
      const empty = sess.stats?.foldCount === 0
      const label = !available ? 'dashNoSavingsData' : increased ? 'dashContextAdded'
        : delta > 0 ? 'dashContextSaved' : empty ? 'dashContextZero' : 'dashContextUnchanged'
      const amount = Number.isFinite(delta) ? acpExact(Math.abs(delta)) : '—'
      const percent = pct > 0 && pct < .05 ? '<0.1%' : !increased && pct >= 99.95 ? '>99.9%' : acpFmtPct(pct)
      const title = t('dashTotalSavedHint')
      return h('div', { className: 'acp-savings' + (increased ? ' acp-growth' : '') },
        h('div', { className: 'acp-saving-head' },
          h('div', { className: 'acp-saving-result', title },
            h('span', null, t(label)),
            available && h('strong', null, percent),
            available && h('b', null, amount + ' Token')),
          available ? h('div', { className: 'acp-saving-comparison' },
            h('span', null, t('dashBeforeEstimate') + ' ' + acpExact(baseline)),
            h('span', null, '→ ' + t(sess.pressure?.tokens != null ? 'dashAfterContext' : 'dashAfterRequest') + ' ' + acpExact(current)),
            h('div', { className: 'acp-saving-track', 'aria-hidden': true },
              h('div', { style: { width: (100 * Math.abs(delta) / Math.max(current, baseline)) + '%' } })))
            : h('span', { className: 'acp-sub' },
              missing > 0 ? t('dashRecordGap').replace('{n}', missing) : Number.isFinite(delta)
                ? t(increased ? 'dashAddedPlain' : 'dashSavedPlain').replace('{n}', amount) : '—'),
          h('button', { type: 'button', className: 'acp-cost-btn', 'aria-expanded': expanded,
            onClick: () => setExpanded(!expanded) }, t('dashBilling'),
            h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none', stroke: 'currentColor' },
              h('path', { d: 'M3 6l5 5 5-5', strokeWidth: 1.7 })))),
        roi?.batches > 0 && h('div', { className: 'acp-sub' }, t('dashPayback')
          .replace('{usd}', roi.localUsd == null ? '—' : 'USD ' + roi.localUsd.toFixed(4))
          .replace('{paid}', acpExact(roi.recovered)).replace('{n}', acpExact(roi.measured))
          .replace('{unknown}', acpExact(roi.batches - roi.measured))
          .replace('{need}', acpExact(roi.lastBreakEven))),
        expanded && acpBillingDetails(sess, savings, t))
    }

    function acpSummary(operations, sess, t) {
      const h = React.createElement
      const counts = acpCounts(operations)
      const label = counts.unresolved ? (counts.all ? 'dashKnownOps' : 'dashCountAbsent') : 'dashTotalOps'
      const summaries = sess.history.length
      return h('div', { className: 'acp-totals', key: 'totals', title: t('dashSuccessHelp') },
        h('strong', null, t(label).replace('{n}', acpExact(counts.all))),
        ['acp', 'dsh', 'unknown'].filter(f => counts[f] || (f !== 'unknown' && !counts.unresolved)).map(f =>
          h('span', { className: 'acp-legend-item', key: f }, acpGlyph(f), acpSource(f, t).label,
            h('b', null, t('dashOpCount').replace('{n}', acpExact(counts[f]))))),
        h('span', { className: 'acp-sub' }, t('dashGen').replace('{n}', acpExact(summaries))),
        counts.unresolved > 0 && h('span', { className: 'acp-sub' },
          t('dashUnconfirmed').replace('{n}', acpExact(counts.unresolved))))
    }

    function acpLatest(op, t, inspect) {
      if (!op) return null
      const h = React.createElement
      const { beforeTokens, afterTokens, afterRequest } = op
      const delta = afterTokens - beforeTokens
      const ratio = beforeTokens && afterTokens && delta
        ? t(delta < 0 ? 'dashDeltaShare' : 'dashUpShare').replace('{pct}', acpFmtPct(Math.abs(delta) / beforeTokens * 100)) : ''
      return h('button', { className: 'acp-latest', type: 'button', onClick: () => inspect(afterRequest) },
        h('strong', null, op.ordinal ? t('dashRecentOp') + ' #' + op.ordinal : t('dashRecentLog')),
        acpBadge(op.source, t), h('span', null, acpTime(op.time, true)),
        h('b', null, acpExact(beforeTokens) + ' → ' + (afterTokens == null ? t('dashUnmetered') : acpExact(afterTokens))),
        ratio && h('span', { className: delta < 0 ? 'acp-down' : '' }, ratio),
        h('span', { className: 'acp-sub' }, t('dashHistoryCount').replace('{n}', op.rows.length)),
        h('span', { className: 'acp-link' }, t('dashInspect') + ' →'))
    }

    function AcpCompactionHistory({ history, operations, t, focus, reset }) {
      const h = React.createElement
      const [filter, setFilter] = React.useState('all')
      const [open, setOpen] = React.useState(null)
      const [older, setOlder] = React.useState(null)
      const anchor = React.useRef(null)
      const pageSize = 8
      const totals = acpCounts(operations)
      const families = new Set(operations.map(op => acpFamily(op.source)))
      const groups = operations.filter(op => focus ? op.afterRequest === focus.request
        : filter === 'all' || acpFamily(op.source) === filter)
      const end = older == null ? groups.length : Math.min(groups.length, older)
      const start = Math.max(0, end - pageSize)
      React.useEffect(() => {
        if (!focus) return
        setOlder(null)
        setFilter('all')
        setOpen(null)
        anchor.current?.focus({ preventScroll: true })
        anchor.current?.scrollIntoView({ block: 'nearest' })
      }, [focus])
      function select(value) {
        reset()
        setFilter(value)
        setOlder(null)
        setOpen(null)
      }
      function renderGroup(row) {
        const { id, afterRequest, source, beforeTokens, afterTokens, time, rows } = row
        const expanded = open === id || (focus != null && open == null)
        const delta = beforeTokens == null || afterTokens == null ? null : afterTokens - beforeTokens
        const pair = (beforeTokens == null ? '—' : '#' + afterRequest) + ' → ' +
          (afterTokens == null ? '—' : '#' + (afterRequest + 1))
        const inputs = acpExact(beforeTokens) + ' → ' + acpExact(afterTokens)
        return h(React.Fragment, { key: id },
          h('tr', { className: 'acp-row' + (expanded ? ' is-open' : ''), onClick: () => setOpen(expanded ? '' : id) },
            h('th', { scope: 'row' }, h('button', { type: 'button', className: 'acp-expand', 'aria-expanded': !!expanded },
              h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', stroke: 'currentColor', 'aria-hidden': true },
                h('path', { d: 'M6 3l5 5-5 5', strokeWidth: 1.7 })),
              h('b', null, row.ordinal ? '#' + row.ordinal : t('dashOpMissing')))),
            h('td', { className: 'acp-compact-hide' }, acpTime(time, true)),
            h('td', null, acpBadge(source, t)),
            h('td', { className: 'acp-wide acp-sub' }, pair),
            h('td', { className: 'acp-compact-hide' }, inputs),
            h('td', { className: 'acp-number acp-compact-hide' + (delta < 0 ? ' acp-down' : '') }, (delta > 0 ? '+' : '') + acpExact(delta)),
            h('td', { className: 'acp-number' }, rows.length)),
          expanded && h('tr', { className: 'acp-details' }, h('td', { colSpan: 7 },
            h('div', { className: 'acp-line' }, h('b', null, pair), h('span', null, inputs + ' Token'),
              source === 'acp-tool' && h('span', { className: 'acp-mono' }, 'compress')),
            h('div', { className: 'acp-entries' }, rows.map(item =>
              h('div', { key: item.seq, className: 'acp-line' },
                h('span', { className: 'acp-mono' }, 'seq ' + item.seq),
                h('span', null, (item.time > 0 ? new Date(item.time).toLocaleDateString() + ' ' : '') + acpTime(item.time, true)),
                h('span', null, acpSource(item.source, t).label),
                item.savedTokens != null && h('span', null, t(item.savedTokens < 0 ? 'dashSavedGrowth' : 'dashSavedEntry').replace('{n}', acpExact(Math.abs(item.savedTokens))))))))),
        )
      }
      const filters = ['all', 'acp', 'dsh', 'unknown'].filter(k => k === 'all' || families.has(k)).map(k => {
        const label = k === 'all' ? t('dashAll') : k === 'unknown' ? t('dashUnknown') : k.toUpperCase()
        return [k, totals.unresolved ? label : label + ' ' + t('dashOpCount').replace('{n}', totals[k])]
      })
      return h('section', { className: 'acp-panel', ref: anchor, tabIndex: -1, 'aria-label': t('dashHistory') },
        h('div', { className: 'acp-panel-head' },
          h('div', { className: 'acp-line' }, h('h2', null, t('dashHistory')),
            h('span', { className: 'acp-sub' }, t('dashHistoryCount').replace('{n}', acpExact(history.length)))),
          history.length > 0 && acpOptions(t('dashFilters'), filters, focus ? null : filter, select)),
        focus && h('div', { className: 'acp-line' },
          h('button', { className: 'acp-link', type: 'button', onClick: () => select('all') },
            t('dashMarkerFilter').replace('{n}', focus.request + 1) + '  ×')),
        history.length ? h('div', { className: 'acp-table-wrap' }, h('table', { className: 'acp-table', 'aria-label': t('dashHistory') },
          h('thead', null, h('tr', null,
            h('th', null, t('dashOpHeading')), h('th', { className: 'acp-compact-hide' }, t('dashTime')), h('th', null, t('dashSource')), h('th', { className: 'acp-wide' }, t('dashRequest')),
            h('th', { className: 'acp-compact-hide' }, t('dashInputs')), h('th', { className: 'acp-number acp-compact-hide' }, t('dashDiff')),
            h('th', { className: 'acp-number' }, t('dashSummaryCount')))),
          h('tbody', null, groups.slice(start, end).reverse().map(renderGroup)))) : h('div', { className: 'acp-empty' }, t('dashHistoryEmpty')),
        groups.length > pageSize && h('div', { className: 'acp-pages' },
          h('span', { 'aria-live': 'polite' }, (groups.length - end + 1) + '–' + (groups.length - start) + ' / ' + groups.length),
          h('button', { className: 'acp-btn', type: 'button', disabled: end === groups.length,
            onClick: () => setOlder(end + pageSize >= groups.length ? null : end + pageSize) }, t('dashNewer')),
          h('button', { className: 'acp-btn', type: 'button', disabled: start === 0, onClick: () => setOlder(start) }, t('dashOlder'))),
        !!history.length && h('div', { className: 'acp-sub' }, t(totals.unresolved ? 'dashHistoryPartial' : 'dashHistoryNote')))
    }

    // Keep real inputs legible when a former route had a much larger window.
    // Off-scale steps are omitted (never pinned to a fake value); the values
    // remain in the tooltip and the user can expand the scale with one click.
    function acpCeiling(n) {
      const step = 10 ** Math.floor(Math.log10(Math.max(1, n))) / 5
      return Math.max(4, Math.ceil(n * 1.04 / step) * step)
    }

    function acpSteps(points, key, ceiling, x, y) {
      let path = ''
      let connected = false
      points.forEach((point, i) => {
        const value = acpPositive(point[key])
        if (!value || value > ceiling || (key === 'nativeThreshold' && point.nativeStatus === 'disabled')) {
          connected = false
          return
        }
        const left = i === 0 ? 0 : (x(i - 1) + x(i)) / 2
        const right = i === points.length - 1 ? 1000 : (x(i) + x(i + 1)) / 2
        path += (connected ? 'V' : 'M' + left + ' ') + y(value) + 'H' + right
        connected = true
      })
      return path
    }

    // Separate nearby labels in the right margin, never the values on the
    // plot. A short leader connects each label back to its true y coordinate.
    function acpRail(entries, height) {
      const gap = 100 * 25 / Math.max(240, height)
      const sorted = entries.sort((a, b) => a.y - b.y)
      const clusters = []
      sorted.forEach((entry, i) => {
        const cluster = { start: i, size: 1, sum: entry.y - i * gap }
        while (clusters.length) {
          const prev = clusters.at(-1)
          if (prev.sum / prev.size <= cluster.sum / cluster.size) break
          clusters.pop()
          cluster.start = prev.start
          cluster.size += prev.size
          cluster.sum += prev.sum
        }
        clusters.push(cluster)
      })
      for (const { start, size, sum } of clusters) {
        const base = Math.max(0, Math.min(sum / size, 100 - (sorted.length - 1) * gap))
        for (let i = start; i < start + size; i++) sorted[i].top = base + i * gap
      }
      return sorted
    }

    function acpRailLabel(item) {
      const h = React.createElement
      return h('span', { className: 'acp-axis-label', key: item.key, title: item.label + ' · ' + acpExact(item.value),
        style: { color: item.color, top: item.top == null ? undefined : item.top + '%' } },
        h('b', null, item.short), h('span', { className: 'acp-axis-value' }, acpExact(item.value)))
    }

    function AcpPlot({ t, points, groups, start, ceiling, guides, refs, inspect, cache }) {
      const h = React.createElement
      const [hover, setHover] = React.useState(null)
      const uid = React.useId().replace(/[^a-zA-Z0-9_-]/g, '')
      const boxRef = React.useRef(null)
      const [box, setBox] = React.useState({ width: 640, height: 260 })
      React.useEffect(() => {
        if (cache || !boxRef.current || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(([{ contentRect }]) => {
          if (contentRect.width) setBox({ width: contentRect.width, height: contentRect.height })
        })
        observer.observe(boxRef.current)
        return () => observer.disconnect()
      }, [cache])
      const last = points.length - 1
      const requestNo = i => points[i].requestNo ?? (start + i + 1)
      const x = i => last ? 1000 * i / last : 500
      const y = value => 100 - 100 * value / ceiling
      const measure = point => cache ? point.hitPct : point.tokens
      const color = cache ? 'var(--acp-tool)' : 'var(--acp-input)'
      const pos = i => ({ left: x(i) / 10 + '%', top: y(measure(points[i])) + '%' })
      const line = (key, d, stroke, width, dash) => h('path', {
        key, d, fill: 'none', stroke, strokeWidth: width, strokeDasharray: dash,
        vectorEffect: 'non-scaling-stroke', strokeLinejoin: 'round', strokeLinecap: 'round',
      })
      const path = points.map((point, i) => (i ? 'L' : 'M') + x(i) + ' ' + y(measure(point))).join('')
      const index = hover == null ? -1 : points.findIndex(p => p.seq === hover)
      const active = points[index]
      const events = i => groups.get(start + i) || []
      const labels = i => events(i).map(row => (row.ordinal ? '#' + row.ordinal + ' · ' : '') +
        acpSource(row.source, t).label + ' × ' + row.rows.length)
      const rail = acpRail([...guides, ...refs.map(r => ({ ...r, value: points[last][r.key] }))]
        .filter(g => g.value != null && g.value <= ceiling)
        .map(g => ({ ...g, y: y(g.value) })), box.height)
      const slots = [0, 0, 0]
      const markers = []
      points.forEach((point, i) => {
        const rows = events(i)
        if (!rows.length) return
        const families = [...new Set(rows.map(row => acpFamily(row.source)))]
        const color = families.length === 1 ? acpSource(families[0], t).color : 'var(--acp-muted)'
        const numbers = rows.map(r => r.ordinal).filter(Number.isFinite)
        const title = numbers.length ? '#' + numbers[0] + (numbers.length > 1 ? '–' + numbers.at(-1) : '') : ''
        const width = 12 + title.length * 7
        const px = Math.min(box.width - width / 2, Math.max(width / 2, x(i) * box.width / 1000))
        const lane = title ? slots.findIndex(right => right <= px - width / 2 + 0.1) : -1
        if (lane >= 0) slots[lane] = px + width / 2 + 3
        markers.push({ point, i, families, color, title, lane, px })
      })
      const text = i => ['#' + (start + i + 1), acpTime(points[i].time, true),
        cache ? acpFmtPct(points[i].hitPct) : acpExact(points[i].tokens) + ' Token', ...labels(i)].join(' · ')
      function move(e) {
        const box = e.currentTarget.getBoundingClientRect()
        const i = Math.round(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * last)
        if (points[i]) setHover(points[i].seq)
      }
      function keydown(e) {
        if (e.key === 'Escape') return setHover(null)
        if (e.key === 'Enter' && index >= 0 && events(index).length && e.target === e.currentTarget) return inspect(start + index)
        if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? last : Math.max(0, Math.min(last, index + (e.key === 'ArrowLeft' ? -1 : 1)))
        setHover(points[next].seq)
      }
      const divisions = Math.min(4, last)
      const ticks = Array.from(new Set(Array.from({ length: divisions + 1 }, (_, i) => divisions ? Math.round(last * i / divisions) : 0)))
      return h('div', {
        ref: boxRef, className: 'acp-plot' + (cache ? ' acp-plot-cache' : rail.length ? ' acp-plot-rail' : ''),
        style: markers.length ? { marginTop: 14 + 21 * Math.max(1, slots.filter(Boolean).length) } : undefined,
        tabIndex: 0, role: 'group',
        'aria-label': t(cache ? 'dashChartCacheTitle' : 'dashChartTitle'), onKeyDown: keydown,
        onPointerMove: move, onPointerDown: move, onPointerLeave: () => setHover(null),
        onFocus: e => { if (e.target === e.currentTarget) setHover(points[last].seq) }, onBlur: () => setHover(null),
      },
      (cache ? [0, 2, 4] : [0, 1, 2, 3, 4]).map(n =>
        h('div', { className: 'acp-grid', key: n, style: { bottom: n * 25 + '%' } },
          h('span', { className: 'acp-y' }, cache ? n * 25 + '%' : acpFmtTokens(n * ceiling / 4)))),
      h('svg', { viewBox: '0 0 1000 100', preserveAspectRatio: 'none', 'aria-hidden': true },
        h('defs', null, h('linearGradient', { id: 'fill-' + uid, x1: '0', x2: '0', y1: '0', y2: '1' },
          h('stop', { offset: '0%', stopColor: color, stopOpacity: .21 }),
          h('stop', { offset: '100%', stopColor: color, stopOpacity: .015 }))),
        h('path', { d: path + 'L1000 100H0Z', fill: last ? 'url(#fill-' + uid + ')' : 'none' }),
        refs.map(ref => line(ref.key, acpSteps(points, ref.key, ceiling, x, y), ref.color, 1.6, ref.dash)),
        guides.map(g => line(g.key, 'M0 ' + y(g.value) + 'H1000', g.color, 1.3, g.dash || '3 5')),
        markers.map(({ point, i, color }) => h('path', {
          key: 'event' + point.seq, className: 'acp-event-line', d: 'M' + x(i) + ' 0V100',
          stroke: color, strokeWidth: 1.4, strokeOpacity: .78, strokeDasharray: '3 4', vectorEffect: 'non-scaling-stroke',
        })),
        line('usage', path, color, cache ? 1.7 : 2.35)),
      ticks.map((i, n) => h('span', { key: 'tick' + i, className: 'acp-tick' + (n % 2 && i !== last ? ' acp-compact-hide' : ''),
        style: { left: x(i) / 10 + '%', transform: !last ? undefined : i === 0 ? 'none' : i === last ? 'translateX(-100%)' : undefined } },
        acpTime(points[i].time))),
      h('span', { className: 'acp-point', style: { ...pos(last), background: color } }),
      rail.length > 0 && h('div', { className: 'acp-axis' },
        h('svg', { viewBox: '0 0 20 100', preserveAspectRatio: 'none', 'aria-hidden': true },
          rail.map(g => line(g.key, 'M0 ' + g.y + 'H3L16 ' + g.top + 'H20', g.color, 1.2))),
        rail.map(acpRailLabel)),
      markers.map(({ point, i, color, title, lane, px, families }) => {
        const click = () => { setHover(null); inspect(start + i) }
        return h(React.Fragment, { key: point.seq },
          h('span', { className: 'acp-hit', style: { left: pos(i).left }, 'aria-hidden': true, onClick: click }),
          lane >= 0 && h('button', { className: 'acp-number-tag', type: 'button', tabIndex: -1,
            'aria-label': t('dashInspect') + ' ' + text(i), onClick: click,
            style: { color, left: px / box.width * 100 + '%', bottom: 'calc(100% + ' + (5 + lane * 21) + 'px)' } }, title),
          h('button', { className: 'acp-mark', style: pos(i), type: 'button',
            'aria-label': t('dashInspect') + ' ' + text(i), onFocus: () => setHover(point.seq),
            onClick: click }, families.map(acpGlyph)))
      }),
      active && h('div', { className: 'acp-cursor', style: { left: pos(index).left } }),
      active && h('span', { className: 'acp-point', style: { ...pos(index), background: color } }),
      active && h('div', { className: 'acp-tip', role: 'status',
        style: { [x(index) > 500 ? 'right' : 'left']: 'max(0px,min(calc(100% - 220px), calc(' + (Math.min(x(index), 1000 - x(index)) / 10) + '% + 14px)))' } },
        h('div', { className: 'acp-line acp-sub' }, '#' + requestNo(index) + ' · ' + acpTime(active.time, true), active.model),
        [[t('dashInput'), acpExact(active.tokens)], ...(cache ? [] : [
          [t('dashModelWindow'), acpExact(active.modelWindow)], [t('dashNativeLine'), acpNativeLabel(active, t)]]),
          [t('dashCardCache'), acpFmtPct(active.hitPct)]].map(([label, value]) =>
          h('div', { key: label, className: 'acp-line' }, label, h('b', null, value))),
        labels(index).map((label, i) => h('div', { key: label, className: 'acp-line' },
          h('b', { style: { color: acpSource(events(index)[i].source, t).color } }, label)))),
      )
    }

    function AcpTrend({ sess, operations, t, inspect }) {
      const h = React.createElement
      const [range, setRange] = React.useState(120)
      const [fit, setFit] = React.useState(false)
      const [showGuides, setGuides] = React.useState(true)
      const [hidden, setHidden] = React.useState({})
      const [details, setDetails] = React.useState(false)
      const { timeline = [], pressure, stats = {} } = sess
      const points = timeline.slice(-range)
      if (!points.length) return h('section', { className: 'acp-panel' },
        h('h2', null, t('dashChartTitle')), h('div', { className: 'acp-empty' }, t('dashChartEmpty')))
      const total = sess.totalPoints || timeline.length
      const start = total - points.length
      const groups = new Map()
      const plotted = operations.filter(op => op.afterRequest >= start && op.afterRequest < total && op.afterTokens != null)
      for (const group of plotted) {
        if (!groups.has(group.afterRequest)) groups.set(group.afterRequest, [])
        groups.get(group.afterRequest).push(group)
      }
      const win = (pressure || sess.manualGuides)?.window
      const plan = (pressure || sess.manualGuides)?.thresholds
      const reminders = plan && win ? [
        ['dashThresholdMin', plan.minPct, 'var(--acp-tool)'], ['dashThresholdMax', plan.maxPct, 'var(--acp-budget)'],
        ['dashThresholdEmergency', plan.emergencyPct, 'var(--acp-error)'],
      ].filter(([, ratio]) => Number.isFinite(ratio)).map(([key, ratio, color]) => {
        const pct = Number((ratio * 100).toFixed(2)) + '%'
        const label = t(key) + ' ' + pct
        return { key, label, short: label, value: Math.round(ratio * win.limit), color }
      }) : []
      const guides = showGuides && win ? [...reminders, { key: 'budget', label: t('dashBudgetLine'), short: t('dashBudgetShort'),
        value: win.limit, color: 'var(--acp-muted)', dash: '8 4' }] : []
      const estimated = points.some(p => p.nativeStatus === 'estimated') ? ' · ' + t('dashEst') : ''
      const refs = [
        { key: 'modelWindow', label: t('dashModelWindow'), short: t('dashModelShort'), color: 'var(--acp-window)', dash: '2 5' },
        { key: 'nativeThreshold', label: t('dashNativeLine') + estimated,
          short: t('dashNativeShort') + (estimated ? '*' : ''), color: 'var(--acp-native)', dash: '6 5' },
      ].filter(ref => points.some(p => acpPositive(p[ref.key])))
      const visible = refs.filter(ref => !hidden[ref.key])
      const peak = Math.max(...points.map(p => p.tokens))
      // A manual ACP budget can be many times the window. Keep the chart
      // legible and list higher levels separately until full scale is chosen.
      const span = Math.max(peak, ...visible.map(ref => acpPositive(points.at(-1)[ref.key])))
      const focusMax = acpCeiling(Math.max(span, ...guides.filter(g => g.value <= 1.35 * span).map(g => g.value)))
      const historicMax = Math.max(...visible.flatMap(ref => points.map(p => acpPositive(p[ref.key]))))
      const max = Math.max(focusMax, historicMax, ...guides.map(g => g.value))
      const ceiling = fit && max > focusMax ? acpCeiling(max) : focusMax
      const above = guides.filter(g => g.value > ceiling).sort((a, b) => b.value - a.value)
      const counts = acpCounts(plotted)
      const sources = i => (groups.get(start + i) || []).map(row => acpSource(row.source, t).label + ' × ' + row.rows.length).join(' · ')
      const stat = (key, value, hint) => h('span', { className: 'acp-stat', title: hint }, t(key), h('b', null, value))
      return h('section', { className: 'acp-panel' },
        h('div', { className: 'acp-panel-head' },
          h('div', { className: 'acp-line' }, h('h2', null, t('dashChartTitle')),
            h('span', { className: 'acp-sub' }, t(start ? 'dashSubset' : 'dashChartNote').replace('{n}', points.length).replace('{total}', acpExact(total)) + ' · Token')),
          timeline.length > 30 && acpOptions(t('dashRange'), [30, 60, 120].filter(n => n === 30 || n === 120 || timeline.length > 60)
            .map(n => [n, t('dashRecent').replace('{n}', Math.min(n, timeline.length))]), range, setRange)),
        h('div', { className: 'acp-legend' },
          h('span', { className: 'acp-legend-item' }, h('i', { className: 'acp-line-key', style: { borderColor: 'var(--acp-input)' } }), t('dashInput')),
          refs.map(ref => h('button', { type: 'button', key: ref.key, className: 'acp-toggle', 'aria-pressed': !hidden[ref.key],
            onClick: () => setHidden({ ...hidden, [ref.key]: !hidden[ref.key] }) },
            h('i', { className: 'acp-line-key', style: { borderColor: ref.color, borderTopStyle: ref.key === 'modelWindow' ? 'dotted' : 'dashed' } }), ref.label)),
          win && h('button', { type: 'button', className: 'acp-toggle', 'aria-pressed': showGuides, onClick: () => setGuides(!showGuides) },
            h('span', { className: 'acp-check', 'aria-hidden': true }, showGuides && '✓'), t('dashAcpReference'))),
        h('div', { className: 'acp-plotted' },
          h('strong', null, t(counts.unresolved ? 'dashGraphConfirmed' : 'dashGraphOps').replace('{n}', counts.all)),
          ['acp', 'dsh', 'unknown'].filter(f => counts[f]).map(f =>
            h('span', { className: 'acp-legend-item', key: f },
              acpGlyph(f), acpSource(f, t).label + ' ' + t('dashOpCount').replace('{n}', counts[f]))),
          counts.unresolved > 0 && h('span', null, t('dashUnconfirmed').replace('{n}', counts.unresolved)),
          groups.size > 0 && h('span', { className: 'acp-sub' }, t('dashMarkHint'))),
        above.length > 0 && h('div', { className: 'acp-above', title: t('dashAboveHint') },
          h('div', { className: 'acp-line' }, h('span', null, t('dashAbove')),
            h('button', { type: 'button', className: 'acp-link', onClick: () => setFit(true) }, t('dashScaleAll'))),
          h('div', null, above.map(g => h('div', { key: g.key, className: 'acp-outside', style: { color: g.color } },
            h('i', { className: 'acp-line-key' }), acpRailLabel(g))))),
        h(AcpPlot, { t, points, start, groups, ceiling, guides: guides.filter(g => g.value <= ceiling), refs: visible, inspect }),
        h('div', { className: 'acp-stats' },
          stat('dashPeak', acpExact(peak), t('dashSessionPeak').replace('{n}', acpExact(stats.peakTokens))), stat('dashLatest', acpExact(points.at(-1).tokens)),
          stat('dashActiveCount', acpExact(stats.activeBlocks)),
          stat('dashCardCache', acpFmtPct(stats.latestHitPct), t('dashCacheNote').replace('{avg}', acpFmtPct(stats.avgHitPct)))),
        max > focusMax && !above.length && h('div', { className: 'acp-line acp-sub' },
          !fit && t('dashOffscale'), h('button', { className: 'acp-link', type: 'button', onClick: () => setFit(!fit) }, t(fit ? 'dashScaleFocus' : 'dashScaleAll'))),
        acpLatest(operations.at(-1), t, inspect),
        h('details', { onToggle: e => setDetails(e.currentTarget.open) }, h('summary', null, t('dashDetails')),
          h('div', { className: 'acp-sub', style: { marginBottom: 10 } }, t('dashNativeNote'), win?.source === 'explicit' && ' ' + t('dashManualHint')),
          details && acpDataTable(t('dashViewRequests'),
            ['dashRequestIndex', 'dashTime', 'dashModel', 'dashInput', 'dashModelWindow', 'dashNativeLine', 'dashBeforeRequest'].map(k => t(k)),
            points.map((p, i) => h('tr', { key: p.seq }, h('th', { scope: 'row' }, '#' + (start + i + 1)),
              h('td', null, acpTime(p.time, true)), h('td', null, p.model || '—'), h('td', null, acpExact(p.tokens)),
              h('td', null, acpExact(p.modelWindow)), h('td', null, acpNativeLabel(p, t)), h('td', null, sources(i) || '—'))), 'requests')))
    }

    function AcpContextDashboard(props) {
      var h = React.createElement
      var t = props.t
      var request = props.request
      var fixedSessionId = props.sessionId || null
      const [focus, setFocus] = React.useState(null)
      var dataState = React.useState(null)
      var data = dataState[0]
      var setData = dataState[1]
      var errorState = React.useState(null)
      var error = errorState[0]
      var setError = errorState[1]
      var busyState = React.useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]
      var selectedState = React.useState(null)
      var selectedId = fixedSessionId || selectedState[0]
      var setSelectedId = selectedState[1]
      var tickState = React.useState(0)
      var tick = tickState[0]
      var setTick = tickState[1]

      React.useEffect(function () {
        var disposed = false
        var seq = 0
        var inFlight = false
        function load(quiet) {
          if (inFlight && quiet) return
          inFlight = true
          var mine = seq + 1
          seq = mine
          if (!quiet) setBusy(true)
          Promise.resolve().then(function () {
            return request({ action: 'dashboard', sessionId: selectedId || undefined })
          }).then(function (value) {
            if (disposed || mine !== seq) return
            inFlight = false
            setBusy(false)
            setData(value)
            setError(null)
          }, function (err) {
            if (disposed || mine !== seq) return
            inFlight = false
            setBusy(false)
            setError(err && err.message ? err.message : String(err))
          })
        }
        load(false)
        var timer = setInterval(function () {
          if (typeof document === 'undefined' || !document.hidden) load(true)
        }, 5000)
        return function () {
          disposed = true
          seq += 1
          clearInterval(timer)
        }
      }, [selectedId, tick])

      function reload() { setTick(function (n) { return n + 1 }) }

      var sessions = data && Array.isArray(data.sessions) ? data.sessions : []
      var activeId = selectedId || (data && data.selectedId) || ''
      var selector = !fixedSessionId && sessions.length > 0
        ? h('select', {
            className: 'acp-select', value: activeId, 'aria-label': t('dashSession'),
            onChange: function (event) { setFocus(null); setSelectedId(event.target.value) },
          }, sessions.map(function (entry) {
            return h('option', { key: entry.id, value: entry.id }, entry.title || String(entry.id).slice(0, 8))
          }))
        : null
      const header = data?.session?.id === activeId ? data.session.limits : null
      var root = [
        h('style', { key: 'acp-style' }, ACP_DASH_CSS),
        h('div', { className: 'acp-dash-top', key: 'top' },
          h('div', { className: 'acp-line' }, h('h1', null, t('dashTitle')),
            header?.model && h('span', { className: 'acp-sub acp-route', title: header.model }, header.model)),
          h('div', { className: 'acp-line' }, selector,
            data?.generatedAt && h('span', { className: 'acp-sub acp-compact-hide' },
              t('dashUpdated').replace('{time}', acpTime(data.generatedAt, true))),
            h('button', { className: 'acp-btn', type: 'button', disabled: busy, onClick: reload },
              h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 2,
                strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
                h('path', { d: 'M20 10a8 8 0 1 0-2 8M20 4v6h-6' })),
              busy ? t('dashLoading') : t('dashRefresh')))),
      ]

      if (error) {
        root.push(h('div', { className: 'acp-notice acp-error', key: 'error' },
          h('span', null, t('dashError') + ' ' + error),
          h('button', { className: 'acp-btn', type: 'button', onClick: reload }, t('dashRetry')),
        ))
      }
      if (!data) {
        if (!error) root.push(h('div', { className: 'acp-empty', key: 'loading' }, t('dashLoading')))
        return h('div', { className: 'acp-dash' }, root)
      }
      var sess = data.session
      if (!sess || (selectedId && sess.id !== selectedId)) {
        var notice = busy ? 'dashLoading' : selectedId ? 'dashUnavailable' : 'dashNoSessions'
        root.push(h('div', { className: 'acp-empty', key: 'no-sessions' }, t(notice)))
        return h('div', { className: 'acp-dash' }, root)
      }
      const { breakdown, stats = {}, timeline = [], blocks = [], pressure, limits } = sess
      const win = (pressure || sess.manualGuides)?.window
      if (!sess.available) root.push(h('div', { className: 'acp-notice', key: 'no-agent' }, t('dashNoAgent')))
      const legacy = !limits || !Array.isArray(sess.history)
      if (legacy) root.push(h('div', { className: 'acp-notice', role: 'status', key: 'legacy' }, t('dashHistoryLegacy')))
      root.push(acpOverview(sess, t))
      const firstReminder = Math.round(win?.limit * (pressure || sess.manualGuides)?.thresholds?.minPct)
      const earlier = limits?.nativeStatus === 'current' && limits.nativeThreshold && firstReminder > limits.nativeThreshold
      if (earlier || (win?.source === 'explicit' && limits?.modelWindow && win.limit > limits.modelWindow)) {
        root.push(h('div', { className: 'acp-advice', key: 'advice' },
          h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'aria-hidden': true },
            h('circle', { cx: 8, cy: 8, r: 6.5 }), h('path', { strokeWidth: 1.6, d: 'M8 7v5M8 4v1.5' })),
          earlier ? t('dashEarlier').replace('{n}', acpExact(firstReminder - limits.nativeThreshold))
            : t('dashCardWindow') + ' ' + t('dashBudgetOver').replace('{n}', acpExact(win.limit - limits.modelWindow)) + ' · ' + t('dashManualHint')))
      }
      const operations = acpOperations(Array.isArray(sess.history) ? sess.history : [])
      if (Array.isArray(sess.history)) root.push(acpSummary(operations, sess, t))
      root.push(h(AcpSavings, { key: 'savings-' + sess.id, sess, t }))
      root.push(h(AcpTrend, { key: 'trend-' + sess.id, sess, operations, t, inspect: request => setFocus({ request }) }))
      if (Array.isArray(sess.history)) root.push(h(AcpCompactionHistory, {
        key: 'history-' + sess.id, t, history: sess.history, operations, focus, reset: () => setFocus(null),
      }))
      const first = (sess.totalPoints || timeline.length) - timeline.length + 1
      const cached = timeline.map((point, i) => ({ ...point, requestNo: first + i })).filter(p => Number.isFinite(p.hitPct))
      if (cached.length) {
        root.push(h('section', { className: 'acp-panel', key: 'cache' },
          h('div', { className: 'acp-panel-head' }, h('h2', null, t('dashChartCacheTitle')),
            h('span', { className: 'acp-sub' }, t('dashChartCacheNote') + ' · ' + t('dashCacheNote').replace('{avg}', acpFmtPct(stats.avgHitPct)))),
          h(AcpPlot, { points: cached, t, cache: true, start: 0, groups: new Map(), guides: [], refs: [], ceiling: 100 })))
      }
      if (breakdown && breakdown.total > 0) {
        var categories = [
          { key: 'system', label: t('dashSystem'), color: '#8b95a7' },
          { key: 'tool', label: t('dashTool'), color: '#4f8ff7' },
          { key: 'text', label: t('dashText'), color: '#34b37a' },
          { key: 'code', label: t('dashCode'), color: '#e06c9f' },
          { key: 'summaries', label: t('dashSummaries'), color: '#e7a33e' },
        ]
        var segments = categories.map(function (cat) {
          return { key: cat.key, label: cat.label, color: cat.color, value: acpPositive(breakdown[cat.key]) }
        }).filter(function (seg) { return seg.value > 0 })
        var segTotal = segments.reduce(function (sum, seg) { return sum + seg.value }, 0)
        root.push(h('section', { className: 'acp-panel', key: 'breakdown' },
          h('div', { className: 'acp-panel-head' },
            h('h2', null, t('dashBreakdownTitle')),
            h('span', { className: 'acp-sub' }, t('dashBreakdownTotal').replace('{total}', acpExact(segTotal))),
          ),
          h('div', { className: 'acp-sub' }, t('dashBreakdownNote')),
          segments.length > 0 ? h('div', { className: 'acp-stack' }, segments.map(function (seg) {
            return h('span', {
              key: seg.key, title: seg.label + ' · ' + acpFmtTokens(seg.value) + ' (' + acpFmtPct(seg.value / segTotal * 100) + ')',
              style: { width: (seg.value / segTotal * 100).toFixed(2) + '%', background: seg.color },
            })
          })) : null,
          h('div', { className: 'acp-legend' }, segments.map(function (seg) {
            return h('span', { className: 'acp-legend-item', key: seg.key },
              h('span', { className: 'acp-swatch', style: { background: seg.color } }),
              seg.label + ' ' + acpExact(seg.value) + ' (' + acpFmtPct(seg.value / segTotal * 100) + ')',
            )
          })),
        ))
      } else {
        root.push(h('section', { className: 'acp-panel', key: 'breakdown' },
          h('div', { className: 'acp-panel-head' }, h('h2', null, t('dashBreakdownTitle'))),
          h('div', { className: 'acp-empty' }, t('dashBreakdownEmpty')),
        ))
      }
      root.push(h('section', { className: 'acp-panel', key: 'blocks' },
        h('div', { className: 'acp-panel-head' }, h('h2', null, t('dashBlocksTitle') + ' · ' + (stats.activeBlocks ?? blocks.length)),
          h('span', { className: 'acp-sub' }, t('dashSavedNote') + ' ' + acpExact(stats.savedTokens) + ' Token')),
        blocks.length === 0
          ? h('div', { className: 'acp-empty' }, t('dashBlocksEmpty'))
          : h('div', { className: 'acp-table-wrap' }, h('table', { className: 'acp-table' },
              h('thead', null, h('tr', null,
                h('th', null, t('dashColBlock')), h('th', null, t('dashColTier')),
                h('th', null, t('dashColSize')), h('th', null, t('dashColSaved')),
                h('th', null, t('dashColMsgs')), h('th', null, t('dashColTopic')),
              )),
              h('tbody', null, blocks.map(function (block) {
                return h('tr', { key: block.blockId },
                  h('td', { className: 'acp-mono' }, block.blockId),
                  h('td', null, 'T' + block.tier),
                  h('td', { className: 'acp-mono' }, acpFmtTokens(block.originalTokens) + ' → ' + acpFmtTokens(block.summaryTokens)),
                  h('td', { className: 'acp-mono' }, '-' + acpFmtTokens(block.savedTokens)),
                  h('td', null, String(block.msgs)),
                  h('td', { className: 'acp-topic' }, (block.topic || '—') + (block.retired ? ' · ' + t('dashRetired') : '')),
                )
              })),
            )),
      ))
      root.push(h('div', { className: 'acp-local-note', key: 'local-note' }, t('dashLocalNote')))
      return h('div', { className: 'acp-dash' }, root)
    }

    function apply(ctx) {
      var t = ctx.locale.bind(NS);
      ctx.effect(function () { return ctx.locale.register(NS, { zh: zh, en: en }); }, NS + ':locale');

      // Plugin inventory is an OPTIONAL dependency: without it the tab must
      // still exist (manual entry), but touching `ctx.remote.pluginInventory`
      // without declaring the inject throws synchronously — cordis refuses the
      // property access, it does not return undefined. So the face is acquired
      // through `ctx.inject(...)` (available ⇒ callback runs, missing ⇒ never
      // runs) and the section reads the thunk, which stays null until then.
      var inventory = null
      // NOTE: cordis does NOT imply the parent prefix — injecting
      // `remote:pluginInventory` alone makes `remoteCtx.remote` throw. Both
      // names are listed so the callback can use the same dotted access the
      // official inventory page uses.
      ctx.inject(['remote', 'remote:pluginInventory'], function (remoteCtx) {
        inventory = function () {
          return Promise.resolve().then(function () {
            return remoteCtx.remote.pluginInventory.list()
          }).then(function (result) {
            if (!result || result.ok !== true) {
              throw new Error(result && result.error
                ? result.error.code + ': ' + result.error.message
                : 'pluginInventory.list failed')
            }
            return result.value
          })
        }
        return function () { inventory = null }
      })

      var list = function () {
        if (inventory === null) {
          return Promise.reject(new Error('plugin inventory is not available in this deployment'))
        }
        return inventory()
      };

      ctx.effect(function () {
        return ctx.configForms.whileServed(NAMESPACE_CANDIDATES, function (served) {
          var namespace = null;
          for (var i = 0; i < NAMESPACE_CANDIDATES.length; i += 1) {
            if (served.has(NAMESPACE_CANDIDATES[i])) { namespace = NAMESPACE_CANDIDATES[i]; break; }
          }
          if (namespace === null) return function () {};
          var scope = ctx.configForms.get(namespace);
          var Section = function () {
            React.useSyncExternalStore(
              function (cb) { return scope.subscribe(cb); },
              function () { return scope.getSnapshot(); },
              function () { return scope.getSnapshot(); },
            );
            return React.createElement(WhitelistSection, { t: t, scope: scope, list: list });
          };
          return ctx.slots.inject('settings.section', function () {
            return ctx.slots.register({
              name: 'settings.section',
              id: 'dsh-proactive-compaction',
              order: 27,
              label: function () { return t('tab'); },
              locale: NS,
            }, Section);
          });
        });
      }, NS + ':settings-section');

      // Context Insights: per-session conversation tab.
      // All values come from the host's local RPC; this UI never calls a model.
      function requestDashboard(payload) {
        return Promise.resolve(ctx.connection.rpc.call('/dsh-proactive-compaction', 'api', payload, AbortSignal.timeout(8000)))
          .then(function (result) {
            if (!result || result.ok !== true) {
              var detail = result && result.error
                ? (result.error.message || result.error.code || 'rpc error')
                : 'rpc error'
              throw new Error(detail)
            }
            return result.value
          })
      }
      function ContextDashboardTab(slotProps) {
        var sessionId = slotProps && typeof slotProps.sessionId === 'string' ? slotProps.sessionId : null
        return React.createElement(AcpContextDashboard, { key: sessionId, t: t, request: requestDashboard, sessionId: sessionId })
      }
      // Conversation-area top tab (same slot the upstream proxy plugin used for
      // its Context tab): keeps the left sidebar lean. No separate sidebar
      // entry and no standalone main page.
      ctx.effect(function () {
        return ctx.slots.inject('conversation.view', function () {
          return ctx.slots.register({
            name: 'conversation.view',
            id: 'acp-context-insights',
            order: 40,
            label: function () { return t('dashNav') },
            locale: NS,
          }, ContextDashboardTab)
        })
      }, NS + ':dashboard-context-tab')
    }

    exports.apply = apply;
    exports.inject = ['slots', 'locale', 'configForms', 'connection'];
    exports.WhitelistSection = WhitelistSection;
    exports.DetectSection = DetectSection;
    exports.NAMESPACE_CANDIDATES = NAMESPACE_CANDIDATES;
    return module.exports;
  },
});
