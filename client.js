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
      paramAutoModelHint: '未填手动值时，开启会自动识别，关闭则按 128000 Token 计算。',
      paramModelLimit: '手动上下文大小（Token）',
      paramModelLimitHint: '填写 Token 数（正整数），例如 256000；留空表示不设置。设置后会覆盖自动识别。此上限不会自动扣除输出预留，请自行预留输出 Token。',
      paramBase: '默认值：{v}',
      paramUnset: '恢复默认',
      paramOrderError: '没有保存成功：起步线要小于上限线，上限线要小于紧急线，请改好再试。',
      paramNumberError: '请输入 0 到 1 之间的数字。',
      paramIntError: 'Token 数必须是正整数，例如 256000。',

      // Context insights dashboard
      dashNav: '上下文洞察',
      dashTitle: '上下文洞察',
      dashSub: '本地只读视图 · 不调用模型、不消耗 Token',
      dashRefresh: '刷新',
      dashLoading: '加载中…',
      dashError: '读取失败：',
      dashRetry: '重试',
      dashNoSessions: '暂无活动会话。发一条消息后再打开这里。',
      dashUnavailable: '暂时无法读取这个会话，请刷新重试。',
      dashNoAgent: '当前会话没有活动 Agent，只显示历史用量和压缩块。',
      dashSession: '会话',
      dashCardContext: '当前上下文',
      dashCardTotalSaved: '已节省 Token',
      dashTotalSavedNote: '累计 {n} 条摘要 · 相对未压缩约省 {pct}',
      dashTotalSavedNoPct: '累计 {n} 条摘要（本地估算）',
      dashTotalSavedEmpty: '还没有压缩过，暂无节省',
      dashTotalSavedHint: '所有 compaction/summary 的折叠前 token 减去新摘要 token 的累计（本地估算）',
      dashCardBlock: '活跃压缩块',
      dashCardSaved: '已回收',
      dashCardCache: '缓存命中率',
      dashCardWindow: 'ACP 输入预算',
      dashModelWindow: '模型实际窗口',
      dashNativeLine: 'DSH 原生压缩线',
      dashEstimated: '默认估算，未确认是否启用',
      dashDisabled: '已关闭',
      dashUnknown: '未知',
      dashManual: '手动设置，未扣除输出预留',
      dashFallback: '默认预算，非模型窗口',
      dashUsed: '占 ACP 预算的 {pct}',
      dashSavedNote: '当前活跃块回收的输入 Token',
      dashCacheNote: '最近一次请求 · 均值 {avg}',
      dashWindowNote: '原始 {raw} · 预留输出 {reserved}',
      dashChartTitle: '上下文大小轨迹',
      dashChartNote: '最近 {n} 次有用量记录的请求 · 输入 Token（含缓存读写）',
      dashBudgetLine: '当前 ACP 预算',
      dashAcpReference: 'ACP 提醒（按当前预算）',
      dashBeforeRequest: '请求前的压缩',
      dashNativeNote: 'DSH 看下一次请求的预计用量，所以实际输入没到线也可能压缩。原生线按各次请求的窗口和当前可读的配置计算，不代表历史配置。',
      dashViewRequests: '查看图中每次请求的数值',
      dashRequestIndex: '请求',
      dashInput: '实际输入',
      dashAboveChart: '超出图表',
      dashChartFooter: '{n} 次请求 · 峰值 {peak} · 最近 {latest} · 累计已省 {saved}',
      dashChartEmpty: '还没有请求用量数据；发送一条消息后就会出现曲线。',
      dashChartCacheTitle: '缓存命中率',
      dashChartCacheNote: '每次请求的 cacheRead / 总输入',
      dashThresholdMin: '起步',
      dashThresholdMax: '强提醒',
      dashThresholdEmergency: '紧急',
      dashHistory: '压缩明细',
      dashHistoryCount: '{n} 条摘要',
      dashHistoryNote: '一次调用可生成多条摘要。前后输入取自压缩前后最近的两次有用量记录的请求，差值不等于单条摘要的节省量。破折号表示暂无记录。',
      dashHistoryEmpty: '还没有压缩记录。',
      dashHistoryLegacy: '当前插件后端未提供完整明细。更新并重新加载插件后再查看。',
      dashTime: '时间',
      dashSource: '触发来源',
      dashRequest: '前后请求编号',
      dashInputs: '前后输入（Token）',
      dashNewer: '较新记录',
      dashOlder: '较早记录',
      dashAcp: 'ACP',
      dashAcpTool: 'ACP · 模型调用 compress',
      dashAcpCommand: 'ACP · 手动命令',
      dashAcpOverflow: 'ACP · 溢出恢复',
      dashDsh: 'DSH 原生',
      dashDshCommand: 'DSH 原生 · 手动命令',
      dashBreakdownTitle: '当前上下文组成',
      dashBreakdownTotal: '可见总计 {total}',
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
      paramAutoModelHint: 'Without a manual value, detect the window when on or use 128000 tokens when off.',
      paramModelLimit: 'Manual context size (tokens)',
      paramModelLimitHint: 'Enter the token count as a positive integer, e.g. 256000; leave blank to skip. Setting it overrides automatic detection. Output tokens are not reserved automatically — reserve them yourself.',
      paramBase: 'Default: {v}',
      paramUnset: 'Reset to default',
      paramOrderError: 'Not saved: first line must be below strong line, and strong line below urgent line. Please fix and retry.',
      paramNumberError: 'Enter a number between 0 and 1.',
      paramIntError: 'Enter a positive integer token count, e.g. 256000.',

      // Context insights dashboard
      dashNav: 'Context insights',
      dashTitle: 'Context insights',
      dashSub: 'Local read-only view · no model calls, no token cost',
      dashRefresh: 'Refresh',
      dashLoading: 'Loading…',
      dashError: 'Read failed: ',
      dashRetry: 'Retry',
      dashNoSessions: 'No active sessions. Send a message, then come back here.',
      dashUnavailable: 'This session is unavailable. Refresh to try again.',
      dashNoAgent: 'This session has no live Agent; showing history and compressed blocks only.',
      dashSession: 'Session',
      dashCardContext: 'Current context',
      dashCardTotalSaved: 'Tokens saved',
      dashTotalSavedNote: '{n} summaries · saved ~{pct} vs. uncompressed',
      dashTotalSavedNoPct: '{n} summaries (local estimate)',
      dashTotalSavedEmpty: 'No compressions yet, nothing saved',
      dashTotalSavedHint: 'Sum over compaction/summary events of shadowed tokens minus the new summary tokens (local estimate)',
      dashCardBlock: 'Active blocks',
      dashCardSaved: 'Reclaimed',
      dashCardCache: 'Cache hit',
      dashCardWindow: 'ACP input budget',
      dashModelWindow: 'Actual model window',
      dashNativeLine: 'DSH native threshold',
      dashEstimated: 'Default estimate, enablement unknown',
      dashDisabled: 'Off',
      dashUnknown: 'Unknown',
      dashManual: 'Manual, no output reservation deducted',
      dashFallback: 'Default budget, not the model window',
      dashUsed: '{pct} of ACP budget',
      dashSavedNote: 'Input tokens reclaimed by active blocks',
      dashCacheNote: 'Latest request · avg {avg}',
      dashWindowNote: 'raw {raw} · output reserved {reserved}',
      dashChartTitle: 'Context size trajectory',
      dashChartNote: 'Last {n} metered requests · input tokens including cache reads/writes',
      dashBudgetLine: 'Current ACP budget',
      dashAcpReference: 'ACP reminders at the current budget',
      dashBeforeRequest: 'Compactions before request',
      dashNativeNote: 'DSH checks the projected next request, so it can compact before actual input reaches the line. The line uses each request’s window and the policy available now, not past settings.',
      dashViewRequests: 'View values for each plotted request',
      dashRequestIndex: 'Request',
      dashInput: 'Actual input',
      dashAboveChart: 'Above chart',
      dashChartFooter: '{n} requests · peak {peak} · latest {latest} · saved {saved}',
      dashChartEmpty: 'No usage points yet; send a message and the curve will appear.',
      dashChartCacheTitle: 'Cache hit rate',
      dashChartCacheNote: 'cacheRead / total input per request',
      dashThresholdMin: 'first',
      dashThresholdMax: 'strong',
      dashThresholdEmergency: 'urgent',
      dashHistory: 'Compaction history',
      dashHistoryCount: '{n} summaries',
      dashHistoryNote: 'One call can write several summaries. The nearest metered requests before and after each summary do not measure its individual savings. A dash means no data yet.',
      dashHistoryEmpty: 'No compactions yet.',
      dashHistoryLegacy: 'The current plugin backend does not provide full history. Update and reload the plugin to see it.',
      dashTime: 'Time',
      dashSource: 'Triggered by',
      dashRequest: 'Requests',
      dashInputs: 'Input before → after (tokens)',
      dashNewer: 'Newer',
      dashOlder: 'Older',
      dashAcp: 'ACP',
      dashAcpTool: 'ACP · model called compress',
      dashAcpCommand: 'ACP · manual command',
      dashAcpOverflow: 'ACP · overflow recovery',
      dashDsh: 'Native DSH',
      dashDshCommand: 'Native DSH · manual command',
      dashBreakdownTitle: 'Current context composition',
      dashBreakdownTotal: 'visible total {total}',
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

    var ACP_DASH_CSS = [
      '.acp-dash{width:100%;height:100%;max-height:100%;overflow:auto;box-sizing:border-box;padding:clamp(14px,2.2vw,28px);display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary,CanvasText);font-variant-numeric:tabular-nums}',
      '.acp-dash *{box-sizing:border-box}',
      '.acp-dash{isolation:isolate;container:insights / inline-size;--acp-input:var(--dsw-alias-brand-primary,currentColor);--acp-native:var(--dsw-alias-state-warn-primary,currentColor);--acp-tool:var(--dsw-alias-state-success-primary,currentColor)}',
      '.acp-dash>*{flex-shrink:0}',
      '.acp-dash-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}',
      '.acp-dash h1{font-size:1.35rem;line-height:1.25;margin:0;letter-spacing:-.02em;font-weight:650}',
      '.acp-sub{font-size:.8rem;line-height:1.4;color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-tertiary,inherit))}',
      '.acp-dash-top .acp-sub{margin-top:4px}',
      '.acp-dash-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.acp-btn{font:inherit;font-size:.82rem;min-height:2rem;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,currentColor);background:var(--dsw-alias-bg-base,transparent);color:inherit;cursor:pointer;white-space:nowrap}',
      '.acp-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}',
      '.acp-btn:disabled{opacity:.6;cursor:default}',
      '.acp-select{font:inherit;font-size:.82rem;min-height:2rem;max-width:280px;min-width:0;padding:0 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,currentColor);background:var(--dsw-alias-bg-base,transparent);color:inherit}',
      '.acp-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}',
      '@container insights (width >= 1100px){.acp-cards{grid-template-columns:repeat(6,minmax(0,1fr))}}',
      '@container insights (width < 560px){.acp-cards{grid-template-columns:repeat(2,minmax(0,1fr))}.acp-cards .acp-value{font-size:1.1rem}.acp-chart svg text{font-size:15px}}',
      '@container insights (width < 285px){.acp-cards{grid-template-columns:minmax(0,1fr)}}',
      '.acp-card,.acp-panel{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.3));border-radius:12px;background:color-mix(in srgb,currentColor 3%,transparent);min-width:0}',
      '.acp-card{padding:12px 14px}',
      '.acp-card-saved{border-color:var(--dsw-alias-state-success-primary,var(--dsw-alias-border-l2,rgba(128,128,128,.3)))}',
      '.acp-card-saved .acp-value{color:var(--dsw-alias-state-success-primary,inherit)}',
      '.acp-label{font-size:.76rem;line-height:1.3;color:var(--dsw-alias-label-secondary,inherit);margin-bottom:5px}',
      '.acp-value{font-size:1.3rem;font-weight:650;line-height:1.25;overflow-wrap:anywhere}',
      '.acp-note{font-size:.74rem;line-height:1.4;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit));margin-top:5px;overflow-wrap:anywhere}',
      '.acp-progress{height:6px;border-radius:999px;background:color-mix(in srgb,currentColor 10%,transparent);margin-top:8px;overflow:hidden}',
      '.acp-progress>span{display:block;height:100%;border-radius:inherit;background:var(--acp-input);max-width:100%}',
      '.acp-panel{padding:12px 14px;display:flex;flex-direction:column;gap:8px}',
      '.acp-panel-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap}',
      '.acp-panel h2{font-size:.95rem;line-height:1.3;margin:0;font-weight:650}',
      '.acp-chart{width:100%;min-width:0;color:var(--dsw-alias-label-primary,CanvasText)}',
      '.acp-chart-scroll{overflow-x:auto}',
      '.acp-chart svg{display:block;width:100%;min-width:600px;height:auto}',
      '.acp-chart-empty,.acp-empty{font-size:.84rem;line-height:1.5;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit));padding:18px 12px;text-align:center;border:1px dashed var(--dsw-alias-border-l2,rgba(128,128,128,.3));border-radius:10px}',
      '.acp-chart-meta{font-size:.75rem;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}',
      '.acp-stack{display:flex;width:100%;height:14px;border-radius:999px;overflow:hidden;background:color-mix(in srgb,currentColor 8%,transparent)}',
      '.acp-stack>span{display:block;height:100%;min-width:2px}',
      '.acp-legend{display:flex;flex-wrap:wrap;gap:8px 14px;font-size:.78rem;color:var(--dsw-alias-label-secondary,inherit)}',
      '.acp-legend-item{display:inline-flex;align-items:center;gap:5px;min-width:0}',
      '.acp-line-key{width:22px;flex:none;border-top:2px solid}',
      '.acp-source{display:inline-flex;gap:7px;align-items:center;white-space:nowrap}',
      '.acp-glyph{display:inline-block;width:8px;height:8px;flex:none;background:currentColor}',
      '.acp-glyph-acp{background:var(--acp-tool);border-radius:50%}',
      '.acp-glyph-dsh{background:var(--acp-native);transform:rotate(45deg)}',
      '.acp-history{max-block-size:min(23rem,55vh);overflow:auto;isolation:isolate}',
      '.acp-dash :is(.acp-history,.acp-chart-scroll,summary,.acp-btn):focus-visible{outline:2px solid var(--acp-input);outline-offset:2px}',
      '.acp-history .acp-table{border-collapse:separate;border-spacing:0;white-space:nowrap}',
      '.acp-history .acp-table thead{position:sticky;inset-block-start:0;z-index:1;background:var(--dsw-alias-bg-layer-1,Canvas)}',
      '.acp-history .acp-table th[scope=row]{position:sticky;inset-inline-start:0;background:var(--dsw-alias-bg-layer-1,Canvas)}',
      '.acp-history .acp-table td,.acp-history .acp-table th{vertical-align:middle;padding:8px}',
      '.acp-history .acp-table td:last-child,.acp-history .acp-table thead th:last-child{text-align:end}',
      '.acp-history .acp-table thead th:first-child{position:sticky;inset-inline-start:0;background:var(--dsw-alias-bg-layer-1,Canvas)}',
      '.acp-dash summary{cursor:pointer;font-size:.8rem;line-height:1.6}',
      '.acp-pages{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:10px;font-size:.8rem}',
      '.acp-swatch{width:9px;height:9px;border-radius:3px;flex:none}',
      '.acp-table-wrap{width:100%;overflow-x:auto}',
      '.acp-table{width:100%;border-collapse:collapse;font-size:.8rem}',
      '.acp-table th{font-weight:550;text-align:left;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap;padding:5px 8px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.3))}',
      '.acp-table td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l3,rgba(128,128,128,.18));overflow-wrap:anywhere}',
      '.acp-table tr:last-child td{border-bottom:none}',
      '.acp-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap}',
      '.acp-notice{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:.82rem;line-height:1.4;padding:8px 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.3))}',
      '.acp-error{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-primary));border-color:var(--dsw-alias-state-error-primary,var(--dsw-alias-border-l2))}',
      '.acp-local-note{font-size:.74rem;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit));text-align:center;padding:2px 0 4px}',
    ].join('\n')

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
        family: family, label: t(family === 'unknown' ? 'dashUnknown' : ACP_SOURCE_LABELS[source]),
        color: family === 'acp' ? 'var(--acp-tool)' : family === 'dsh' ? 'var(--acp-native)' : 'currentColor',
      }
    }

    function acpSourceKey(source, t, count) {
      var h = React.createElement
      var info = acpSource(source, t)
      return h('span', { className: 'acp-source', key: info.family },
        h('span', { className: 'acp-glyph acp-glyph-' + info.family, 'aria-hidden': true }),
        info.label + (count == null ? '' : ' ' + acpExact(count)),
      )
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

    function AcpCompactionHistory(props) {
      var h = React.createElement
      var t = props.t
      var rows = props.history
      var pageSize = 12
      // Keep older rows in view while a refresh adds new ones.
      var older = React.useState(null)
      var end = older[0] == null ? rows.length : Math.min(older[0], rows.length)
      var start = Math.max(0, end - pageSize)
      var totals = { acp: 0, dsh: 0, unknown: 0 }
      rows.forEach(function (row) { totals[acpFamily(row.source)] += 1 })
      var columns = ['seq', t('dashTime'), t('dashSource'), t('dashRequest'), t('dashInputs')]
      return h('section', { className: 'acp-panel' },
        h('div', { className: 'acp-panel-head' },
          h('h2', null, t('dashHistory') + ' · ' + t('dashHistoryCount').replace('{n}', acpExact(rows.length))),
          h('div', { className: 'acp-legend' }, Object.keys(totals).map(function (family) {
            return totals[family] ? acpSourceKey(family, t, totals[family]) : null
          })),
        ),
        rows.length ? h('div', { className: 'acp-sub' }, t('dashHistoryNote')) : null,
        rows.length ? acpDataTable(t('dashHistory'), columns, rows.slice(start, end).reverse().map(function (row) {
          var before = row.beforeTokens == null ? '—' : '#' + row.afterRequest
          var after = row.afterTokens == null ? '—' : '#' + (row.afterRequest + 1)
          return h('tr', { key: row.seq },
            h('th', { scope: 'row' }, String(row.seq)),
            h('td', null, row.time > 0 ? new Date(row.time).toLocaleString() : '—'),
            h('td', null, acpSourceKey(row.source, t)),
            h('td', null, before + ' → ' + after),
            h('td', null, acpExact(row.beforeTokens) + ' → ' + acpExact(row.afterTokens)),
          )
        }), 'page-' + older[0]) : h('div', { className: 'acp-empty' }, t('dashHistoryEmpty')),
        rows.length > pageSize ? h('div', { className: 'acp-pages' },
          h('span', { 'aria-live': 'polite' }, (rows.length - end + 1) + '–' + (rows.length - start) + ' / ' + rows.length),
          h('button', { className: 'acp-btn', type: 'button', disabled: end === rows.length, onClick: function () {
            older[1](end + pageSize >= rows.length ? null : end + pageSize)
          } }, t('dashNewer')),
          h('button', { className: 'acp-btn', type: 'button', disabled: start === 0, onClick: function () { older[1](start) } }, t('dashOlder')),
        ) : null,
      )
    }

    function acpClock(ms) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '—'
      try {
        return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      } catch (err) {
        return '—'
      }
    }

    function AcpLineChart(props) {
      var h = React.createElement
      var t = props.t
      var pts = Array.isArray(props.points) ? props.points : []
      var valueKey = props.valueKey
      if (pts.length === 0) return h('div', { className: 'acp-chart-empty' }, props.emptyText || '—')
      var isCache = props.kind === 'cache'
      var W = 760
      var H = 238
      var padL = 54
      var padR = 14
      var padT = isCache ? 18 : 30
      var padB = 26
      var plotW = W - padL - padR
      var plotH = H - padT - padB
      var n = pts.length
      var maxVal = 0
      var maxWindow = 0
      var i
      for (i = 0; i < n; i += 1) {
        var candidate = pts[i][valueKey]
        if (typeof candidate === 'number' && isFinite(candidate) && candidate > maxVal) maxVal = candidate
        maxWindow = Math.max(maxWindow, acpPositive(pts[i].modelWindow))
      }
      var limit = !isCache && typeof props.limit === 'number' && isFinite(props.limit) && props.limit > 0 ? props.limit : 0
      // A manual ACP budget can be several times the model's actual capacity.
      var yMax = isCache ? 100 : Math.max(maxWindow || limit, maxVal * 1.06, 1)
      var xOf = function (idx) { return padL + (n <= 1 ? plotW / 2 : (idx / (n - 1)) * plotW) }
      var yOf = function (value) {
        var clamped = Math.max(0, Math.min(yMax, value))
        return padT + plotH * (1 - clamped / yMax)
      }
      var nodes = []
      var ticks = 4
      for (i = 0; i <= ticks; i += 1) {
        var frac = i / ticks
        var tickVal = yMax * frac
        var ty = yOf(tickVal)
        nodes.push(h('line', {
          key: 'grid-' + i, x1: padL, x2: W - padR, y1: ty, y2: ty,
          stroke: 'currentColor', strokeOpacity: i === 0 ? 0.25 : 0.11, strokeWidth: 1,
        }))
        nodes.push(h('text', {
          key: 'grid-label-' + i, x: padL - 8, y: ty + 3, textAnchor: 'end',
          fontSize: 10, fill: 'currentColor', fillOpacity: 0.62,
        }, isCache ? Math.round(tickVal) + '%' : acpFmtTokens(tickVal)))
      }
      var legend = []
      function lineKey(key, label, color, style) {
        legend.push(h('span', { className: 'acp-legend-item', key: key },
          h('span', { className: 'acp-line-key', style: { borderTopColor: color, borderTopStyle: style }, 'aria-hidden': true }), label,
        ))
      }
      var sharedBudget = false
      function referenceLine(field, label, color, dashed) {
        // Extend each run to the midpoints between requests. Never connect a
        // missing window across a model switch, or draw an interpolated slope.
        var path = ''
        for (var start = 0; start < n;) {
          var value = pts[start][field]
          var end = start + 1
          while (end < n && pts[end][field] === value) end += 1
          if (acpPositive(value)) {
            var x1 = start === 0 ? padL : xOf(start - 0.5)
            var x2 = end === n ? W - padR : xOf(end - 0.5)
            path += 'M' + x1 + ' ' + yOf(value) + 'H' + x2
          }
          start = end
        }
        if (!path) return
        var firstValue = pts[0][field]
        if (pts.every(function (point) { return point[field] === firstValue })) {
          if (firstValue === limit) {
            label += ' / ' + t('dashBudgetLine')
            sharedBudget = true
          }
          label += ' ' + acpExact(firstValue)
        }
        if (field === 'nativeThreshold' && pts.some(function (p) { return p.nativeStatus === 'estimated' })) {
          label += ' · ' + t('dashEstimated')
        }
        lineKey(field, label, color, dashed ? 'dashed' : 'solid')
        nodes.push(h('path', { key: field, d: path, fill: 'none', stroke: color, strokeWidth: dashed ? 2 : 1.4,
          strokeDasharray: dashed ? '8 4' : undefined }, h('title', null, label)))
      }
      if (!isCache) {
        lineKey('input', t('dashInput'), props.color, 'solid')
        referenceLine('modelWindow', t('dashModelWindow'), 'currentColor', false)
        referenceLine('nativeThreshold', t('dashNativeLine'), 'var(--acp-native)', true)
        if (limit > 0 && limit <= yMax && !sharedBudget) {
          lineKey('budget', t('dashBudgetLine') + ' ' + acpExact(limit), 'currentColor', 'dotted')
          nodes.push(h('line', { key: 'budget', x1: padL, x2: W - padR, y1: yOf(limit), y2: yOf(limit),
            stroke: 'currentColor', strokeOpacity: 0.65, strokeWidth: 1.5, strokeDasharray: '2 4' }))
        }
      }
      var reminders = []
      if (!isCache && Array.isArray(props.thresholds)) {
        for (i = 0; i < props.thresholds.length; i += 1) {
          var th = props.thresholds[i]
          if (!th || typeof th.pct !== 'number' || !isFinite(th.pct) || th.pct <= 0 || limit <= 0) continue
          var thVal = th.pct * limit
          var above = thVal > yMax
          reminders.push(h('span', { className: 'acp-legend-item', key: th.label },
            above ? null : h('span', { className: 'acp-line-key', style: { borderTopColor: th.color, borderTopStyle: 'dotted' }, 'aria-hidden': true }),
            th.label + ' ' + acpFmtPct(th.pct * 100, 0) + ' · ' + acpExact(thVal) + (above ? ' (' + t('dashAboveChart') + ')' : ''),
          ))
          if (above) continue
          var thY = yOf(thVal)
          nodes.push(h('line', {
            key: 'threshold-' + i, x1: padL, x2: W - padR, y1: thY, y2: thY,
            stroke: th.color, strokeOpacity: 0.7, strokeWidth: 1, strokeDasharray: '2 4',
          }))
        }
      }
      if (!isCache && Array.isArray(props.compactions)) {
        var shown = new Set()
        for (i = 0; i < props.compactions.length; i += 1) {
          var mark = props.compactions[i]
          if (!mark || typeof mark.atPoint !== 'number') continue
          var markIdx = Math.round(mark.atPoint)
          if (markIdx < 0 || markIdx >= n) continue
          var mx = xOf(markIdx)
          var info = acpSource(mark.source, t)
          var family = info.family
          if (!shown.has(family)) legend.push(acpSourceKey(family, t))
          shown.add(family)
          var my = family === 'dsh' ? 5 : family === 'acp' ? 14 : 23
          var shape = family === 'acp' ? h('circle', { r: 3.5 })
            : h('rect', { x: -3, y: -3, width: 6, height: 6, transform: family === 'dsh' ? 'rotate(45)' : undefined })
          nodes.push(h('g', { key: 'compaction-' + i, fill: info.color, transform: 'translate(' + mx + ' ' + my + ')' },
            h('title', null, info.label + ' · ' + t('dashHistoryCount').replace('{n}', String(mark.count || 1)) + ' · seq ' + mark.seq),
            h('line', { y1: padT - my, y2: padT + plotH - my, stroke: info.color, strokeOpacity: 0.65,
              strokeWidth: 1.25, strokeDasharray: family === 'dsh' ? '6 3' : '2 3' }), shape,
          ))
        }
      }
      var lineD = ''
      for (i = 0; i < n; i += 1) {
        var val = pts[i][valueKey]
        if (typeof val !== 'number' || !isFinite(val)) val = 0
        lineD += (i === 0 ? 'M' : 'L') + xOf(i).toFixed(1) + ' ' + yOf(val).toFixed(1) + ' '
      }
      var baselineY = yOf(0)
      var areaD = lineD + 'L ' + xOf(n - 1).toFixed(1) + ' ' + baselineY.toFixed(1) + ' L ' + xOf(0).toFixed(1) + ' ' + baselineY.toFixed(1) + ' Z'
      nodes.push(h('path', { key: 'area', d: areaD, fill: props.color, fillOpacity: 0.1, stroke: 'none', pointerEvents: 'none' }))
      nodes.push(h('path', {
        key: 'line', d: lineD, fill: 'none', stroke: props.color,
        strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round',
      }))
      for (i = 0; i < n; i += 1) {
        var pointVal = pts[i][valueKey]
        if (typeof pointVal !== 'number' || !isFinite(pointVal)) pointVal = 0
        var tip = typeof props.tooltip === 'function' ? props.tooltip(pts[i], i) : ''
        nodes.push(h('circle', {
          key: 'dot-' + i, cx: xOf(i), cy: yOf(pointVal),
          r: i === n - 1 ? 3.3 : 2.1, fill: props.color, stroke: 'none',
        }, h('title', null, tip)))
      }
      var first = pts[0]
      var last = pts[n - 1]
      nodes.push(h('text', {
        key: 'x-first', x: xOf(0), y: H - 7, textAnchor: n > 1 ? 'start' : 'middle',
        fontSize: 10, fill: 'currentColor', fillOpacity: 0.55,
      }, acpClock(first && first.time)))
      if (n > 1) {
        nodes.push(h('text', {
          key: 'x-last', x: xOf(n - 1), y: H - 7, textAnchor: 'end',
          fontSize: 10, fill: 'currentColor', fillOpacity: 0.55,
        }, acpClock(last && last.time)))
      }
      if (n > 2) {
        var midIdx = Math.floor((n - 1) / 2)
        nodes.push(h('text', {
          key: 'x-mid', x: xOf(midIdx), y: H - 7, textAnchor: 'middle',
          fontSize: 10, fill: 'currentColor', fillOpacity: 0.55,
        }, acpClock(pts[midIdx] && pts[midIdx].time)))
      }
      return h('div', { className: 'acp-chart' },
        legend.length ? h('div', { className: 'acp-legend' }, legend) : null,
        h('div', { className: 'acp-chart-scroll', role: 'region', tabIndex: 0, 'aria-label': props.ariaLabel },
          h('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': props.ariaLabel }, nodes)),
        reminders.length ? h('div', { className: 'acp-legend' }, h('strong', null, t('dashAcpReference')), reminders) : null,
      )
    }

    function AcpContextDashboard(props) {
      var h = React.createElement
      var t = props.t
      var request = props.request
      var fixedSessionId = props.sessionId || null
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
            onChange: function (event) { setSelectedId(event.target.value) },
          }, sessions.map(function (entry) {
            return h('option', { key: entry.id, value: entry.id }, entry.title || String(entry.id).slice(0, 8))
          }))
        : null
      var root = [
        h('style', { key: 'acp-style' }, ACP_DASH_CSS),
        h('div', { className: 'acp-dash-top', key: 'top' },
          h('div', null,
            h('h1', null, t('dashTitle')),
            h('div', { className: 'acp-sub' }, t('dashSub')),
          ),
          h('div', { className: 'acp-dash-actions' }, selector,
            h('button', {
              className: 'acp-btn', type: 'button', disabled: busy, onClick: reload,
            }, busy ? t('dashLoading') : t('dashRefresh')),
          ),
        ),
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
      var pressure = sess.pressure || null
      var win = pressure && pressure.window ? pressure.window : null
      var limits = sess.limits || {}
      var breakdown = sess.breakdown || null
      var stats = sess.stats || {}
      var timeline = Array.isArray(sess.timeline) ? sess.timeline : []
      var compactions = Array.isArray(sess.compactions) ? sess.compactions : []
      var blocks = Array.isArray(sess.blocks) ? sess.blocks : []
      var latestHit = typeof stats.latestHitPct === 'number' && isFinite(stats.latestHitPct) ? stats.latestHitPct : null
      var avgHit = typeof stats.avgHitPct === 'number' && isFinite(stats.avgHitPct) ? stats.avgHitPct : null

      if (!sess.available) {
        root.push(h('div', { className: 'acp-notice', key: 'no-agent' }, h('span', null, t('dashNoAgent'))))
      }

      var cards = []
      cards.push(h('div', { className: 'acp-card', key: 'card-context' },
        h('div', { className: 'acp-label' }, t('dashCardContext')),
        h('div', { className: 'acp-value' }, pressure ? acpExact(pressure.tokens) : '—'),
        h('div', { className: 'acp-note' }, pressure && win
          ? t('dashUsed').replace('{pct}', acpFmtPct(pressure.usagePct)) : null),
        pressure && win
          ? h('div', { className: 'acp-progress' },
              h('span', { style: { width: Math.max(0, Math.min(100, pressure.usagePct == null ? 0 : pressure.usagePct)) + '%' } }),
            )
          : null,
      ))
      cards.push(h('div', { className: 'acp-card', key: 'card-model' },
        h('div', { className: 'acp-label' }, t('dashModelWindow')),
        h('div', { className: 'acp-value' }, limits.modelWindow == null ? t('dashUnknown') : acpExact(limits.modelWindow)),
        h('div', { className: 'acp-note' }, t('dashNativeLine') + ' ', h('strong', null, acpNativeLabel(limits, t))),
      ))
      cards.push(h('div', { className: 'acp-card', key: 'card-window' },
        h('div', { className: 'acp-label' }, t('dashCardWindow')),
        h('div', { className: 'acp-value' }, win ? acpExact(win.limit) : '—'),
        h('div', { className: 'acp-note' }, !win ? null : win.source === 'explicit' ? t('dashManual')
          : win.source === 'default' ? t('dashFallback')
          : t('dashWindowNote').replace('{raw}', acpExact(win.rawLimit)).replace('{reserved}', acpExact(win.outputReserved))),
      ))
      cards.push(h('div', { className: 'acp-card', key: 'card-blocks' },
        h('div', { className: 'acp-label' }, t('dashCardBlock')),
        h('div', { className: 'acp-value' }, String(stats.activeBlocks == null ? blocks.length : stats.activeBlocks)),
        h('div', { className: 'acp-note' }, t('dashCardSaved') + ' ' + acpFmtTokens(stats.savedTokens || 0) + ' · ' + t('dashSavedNote')),
      ))
      var totalSaved = acpPositive(stats.totalSavedTokens)
      var foldCount = typeof stats.foldCount === 'number' && isFinite(stats.foldCount) ? stats.foldCount : 0
      var totalSavedNote
      if (foldCount === 0 && totalSaved === 0) {
        totalSavedNote = t('dashTotalSavedEmpty')
      } else if (pressure && pressure.tokens > 0) {
        var savedPct = totalSaved / (pressure.tokens + totalSaved) * 100
        totalSavedNote = t('dashTotalSavedNote').replace('{n}', String(foldCount)).replace('{pct}', acpFmtPct(savedPct))
      } else {
        totalSavedNote = t('dashTotalSavedNoPct').replace('{n}', String(foldCount))
      }
      cards.push(h('div', { className: 'acp-card acp-card-saved', key: 'card-total-saved', title: t('dashTotalSavedHint') },
        h('div', { className: 'acp-label' }, t('dashCardTotalSaved')),
        h('div', { className: 'acp-value' }, acpFmtTokens(totalSaved)),
        h('div', { className: 'acp-note' }, totalSavedNote),
      ))
      cards.push(h('div', { className: 'acp-card', key: 'card-cache' },
        h('div', { className: 'acp-label' }, t('dashCardCache')),
        h('div', { className: 'acp-value' }, latestHit == null ? '—' : latestHit.toFixed(1) + '%'),
        h('div', { className: 'acp-note' }, t('dashCacheNote').replace('{avg}', avgHit == null ? '—' : avgHit.toFixed(1) + '%')),
      ))
      root.push(h('div', { className: 'acp-cards', key: 'cards' }, cards))

      var thresholds = []
      if (pressure && pressure.thresholds && win) {
        thresholds = [
          { pct: pressure.thresholds.minPct, label: t('dashThresholdMin'), color: 'var(--acp-tool)' },
          { pct: pressure.thresholds.maxPct, label: t('dashThresholdMax'), color: 'var(--acp-native)' },
          { pct: pressure.thresholds.emergencyPct, label: t('dashThresholdEmergency'), color: 'var(--dsw-alias-state-error-primary,currentColor)' },
        ]
      }
      if (timeline.length > 0) {
        var lastPoint = timeline[timeline.length - 1]
        var firstRequest = (sess.totalPoints || timeline.length) - timeline.length + 1
        var sources = timeline.map(function () { return [] })
        compactions.forEach(function (mark) {
          if (sources[mark.atPoint]) sources[mark.atPoint].push(acpSource(mark.source, t).label + ' × ' + (mark.count || 1))
        })
        root.push(h('section', { className: 'acp-panel', key: 'chart-context' },
          h('div', { className: 'acp-panel-head' },
            h('h2', null, t('dashChartTitle')),
            h('span', { className: 'acp-sub' }, t('dashChartNote').replace('{n}', String(timeline.length))),
          ),
          h(AcpLineChart, {
            t: t, points: timeline, valueKey: 'tokens', kind: 'context',
            limit: win ? win.limit : 0, thresholds: thresholds, compactions: compactions,
            color: 'var(--acp-input)',
            ariaLabel: t('dashChartTitle'),
            tooltip: function (point, i) {
              return '#' + (firstRequest + i) + ' · ' + acpClock(point.time) + ' · ' + t('dashInput') + ' ' + acpExact(point.tokens)
                + (point.hitPct == null ? '' : ' · ' + t('dashCardCache') + ' ' + point.hitPct.toFixed(1) + '%')
                + '\n' + t('dashModelWindow') + ' ' + acpExact(point.modelWindow) + ' · ' + t('dashNativeLine') + ' ' + acpNativeLabel(point, t)
                + (sources[i].length ? '\n' + sources[i].join(' · ') : '')
            },
          }),
          h('div', { className: 'acp-chart-meta' },
            t('dashChartFooter')
              .replace('{n}', String(sess.totalPoints || timeline.length))
              .replace('{peak}', acpExact(stats.peakTokens))
              .replace('{latest}', acpExact(lastPoint.tokens))
              .replace('{saved}', acpFmtTokens(totalSaved)),
          ),
          h('div', { className: 'acp-sub' }, t('dashNativeNote')),
          h('details', null, h('summary', null, t('dashViewRequests')),
            acpDataTable(t('dashViewRequests'), ['dashRequestIndex', 'dashTime', 'dashInput', 'dashModelWindow', 'dashNativeLine', 'dashBeforeRequest'].map(function (key) { return t(key) }),
              timeline.map(function (point, i) {
                return h('tr', { key: point.seq }, h('th', { scope: 'row' }, '#' + (firstRequest + i)),
                  h('td', null, acpClock(point.time)), h('td', null, acpExact(point.tokens)), h('td', null, acpExact(point.modelWindow)),
                  h('td', null, acpNativeLabel(point, t)), h('td', null, sources[i].join(' · ') || '—'))
              }), 'requests'),
          ),
        ))
      } else {
        root.push(h('section', { className: 'acp-panel', key: 'chart-context' },
          h('div', { className: 'acp-panel-head' }, h('h2', null, t('dashChartTitle'))),
          h('div', { className: 'acp-chart-empty' }, t('dashChartEmpty')),
        ))
      }
      root.push(Array.isArray(sess.history)
        ? h(AcpCompactionHistory, { key: 'history-' + sess.id, history: sess.history, t: t })
        : h('div', { className: 'acp-notice', key: 'history-legacy' }, t('dashHistoryLegacy')))
      var cachePoints = timeline.filter(function (point) {
        return typeof point.hitPct === 'number' && isFinite(point.hitPct)
      })
      if (cachePoints.length > 0) {
        root.push(h('section', { className: 'acp-panel', key: 'chart-cache' },
          h('div', { className: 'acp-panel-head' },
            h('h2', null, t('dashChartCacheTitle')),
            h('span', { className: 'acp-sub' }, t('dashChartCacheNote')),
          ),
          h(AcpLineChart, {
            points: cachePoints, valueKey: 'hitPct', kind: 'cache', limit: 100,
            color: 'var(--acp-tool)', ariaLabel: t('dashChartCacheTitle'),
            tooltip: function (point) {
              return acpClock(point.time) + ' · ' + t('dashCardCache') + ' ' + point.hitPct.toFixed(1) + '% · ' + acpFmtTokens(point.tokens) + ' tokens'
            },
          }),
        ))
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
            h('span', { className: 'acp-sub' }, t('dashBreakdownTotal').replace('{total}', acpFmtTokens(segTotal))),
          ),
          segments.length > 0 ? h('div', { className: 'acp-stack' }, segments.map(function (seg) {
            return h('span', {
              key: seg.key, title: seg.label + ' · ' + acpFmtTokens(seg.value) + ' (' + acpFmtPct(seg.value / segTotal * 100) + ')',
              style: { width: (seg.value / segTotal * 100).toFixed(2) + '%', background: seg.color },
            })
          })) : null,
          h('div', { className: 'acp-legend' }, segments.map(function (seg) {
            return h('span', { className: 'acp-legend-item', key: seg.key },
              h('span', { className: 'acp-swatch', style: { background: seg.color } }),
              seg.label + ' ' + acpFmtTokens(seg.value) + ' (' + Math.round(seg.value / segTotal * 100) + '%)',
            )
          })),
        ))
      } else {
        root.push(h('section', { className: 'acp-panel', key: 'breakdown' },
          h('div', { className: 'acp-panel-head' }, h('h2', null, t('dashBreakdownTitle'))),
          h('div', { className: 'acp-chart-empty' }, t('dashBreakdownEmpty')),
        ))
      }
      root.push(h('section', { className: 'acp-panel', key: 'blocks' },
        h('div', { className: 'acp-panel-head' }, h('h2', null, t('dashBlocksTitle'))),
        blocks.length === 0
          ? h('div', { className: 'acp-chart-empty' }, t('dashBlocksEmpty'))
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
                  h('td', null, (block.topic || '—') + (block.retired ? ' · ' + t('dashRetired') : '')),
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
