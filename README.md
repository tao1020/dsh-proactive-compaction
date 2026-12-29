# dsh-proactive-compaction

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的上下文压缩后端。对话变长时，它提醒模型该压缩了；压缩哪一段、摘要怎么写，由模型自己决定。

早期 fork 自 [ranxianglei/billion-context](https://github.com/ranxianglei/billion-context)，此后由本仓独立维护。`kernel/` 基于 [acp-kernel](https://github.com/ranxianglei/acp-kernel)，DeepSeek Harness 适配层（`src/`）为原创。

> 当前版本 0.13.1，仍在开发中；DeepSeek Harness 自身也处于公开测试版。请勿用于生产环境，后续版本可能有破坏性变更。

[English](./README.en.md)

DSH `0.4.1-alpha.1` 默认使用智能体模式（PTC）。通过 `run_code` 调用 `compress` 时，插件保留整个程序的结果，不再等待单独的压缩结果。`0.4.0-rc.1` 的直接调用方式不变。

## 和宿主自带压缩的区别

DeepSeek Harness 自带的 `compaction-basic` 在用量到阈值时自动生成摘要，替换掉一段消息。本插件走另一条路：

- 上下文压力上升时，内核在模型请求前插入一段提示（代码里叫 nudge），说明当前用量和可以压缩的范围；压不压、压哪段由模型决定。
- 模型调用 `compress` 时自己写摘要，插件不再发起第二次摘要请求。
- 摘要作为节点写进会话，原始消息仍留在只追加的会话日志里，可以用 `decompress` 读回、用 `search_context` 搜到。
- 真实用户消息、当前的策略文件注入行、skill 目录不参与压缩；手动压缩覆盖到它们会直接报错并指出可改的区间。

唯一的例外：provider 明确返回上下文超窗时，引擎会自己挑一段合规范围做一次紧急压缩，再让请求重试，预算默认 1 次（`maxOverflowRetries`，设 0 关闭）。这是唯一不经模型的自动压缩。

## 安装

需要 Node >= 20。适配 DSH 0.4.0-alpha.1（本机验证可用）；更早的 DSH 线没有在本机验证过，peer 范围只开 `>=0.4.0-alpha.1 <0.5.0-0`。本 fork 的新版本通过 GitHub 标签安装（npm 上的同名包仍由上游发布）；推荐用 bundle，装完不用手工配置：

```bash
dsh plugin --profile web add github:tao1020/dsh-proactive-compaction#v0.13.1
```

这条命令会把包和 [cordis.patch.yml](cordis.patch.yml) 挂进该 profile 的组合层。补丁做两件事：禁用 `compaction-basic`（同一 realm 只能有一个 `ctx.compaction` 后端），以及把本引擎挂到 host 平面——下面四个工具、`/acp-prune` 命令、nudge 和提示词段对该 profile 的所有模式生效。

装完重启 `dsh`，新开会话执行 `/acp-prune status`，或让模型调用 `acp_status`，能看到块账本就说明挂上了。

`dist/` 已提交到仓库，从 git 源安装不需要构建。若安装 npm 上的上游同名包，纯 `npm install dsh-proactive-compaction` 只装包、不改 profile，需要自己写组合行：

```yaml
- id: compaction-basic
  disabled: true

- insert:
    - id: compaction-acp
      name: 'dsh-proactive-compaction'
```

安装前提、自定义组合行和验证步骤见 [docs/INSTALL.md](docs/INSTALL.md)。

### 可选的 Rust 加速

从 `v0.13.0` 起，Rust 可加速历史搜索、部分长会话检查和中日韩文本的 token 估算，不改变压缩规则或会话格式。**上面的 Git 安装不含原生库，使用 TypeScript。** 要启用 Rust，请选择[该版本](https://github.com/tao1020/dsh-proactive-compaction/releases/tag/v0.13.1)中与平台和架构匹配的加速包，或从同一提交构建插件和原生库。

默认 `ACP_NATIVE=auto`，缺库或调用抛错时改用 TypeScript。要关闭加速，在启动 DSH 前设置 `ACP_NATIVE=off` 并重启进程。详见[安装和验证](docs/INSTALL.md)及[实测结果与限制](docs/native-core-design.md)。

## 装完多了什么

四个模型工具：

| 工具 | 作用 |
| --- | --- |
| `compress` | 用模型写的摘要替换一段 seq 范围，边界自动对齐到 tool-call/result 配对点；对某个块的摘要再压一次会得到更短的摘要（tier 2 / tier 3） |
| `decompress` | 从会话日志读回被压缩的原文，只读；大块分页返回 |
| `search_context` | 在压缩块的摘要和原文里按关键词搜索，结果回链到所属块 |
| `acp_status` | 只读查询上下文构成、压缩块账本、nudge 判定和块对应的 seq。可按块、消息或区间查看，查询期间保留同一步的所有工具调用和结果。 |

给人用的斜杠命令 `/acp-prune`，子命令是 `status`、`compress`、`decompress`、`config`。`status` 比 `acp_status` 多显示窗口来源和输出预留，`config` 用来热改设置。

web 端设置页会多一个「上下文压缩 (ACP)」标签页，里面有强制压缩白名单和「压缩分析」（选一份会话 .jsonl，在浏览器本地统计各注入帧的可压缩性，不上传、不调模型）。

在网页端会话顶部，点击“对话”旁的“上下文洞察”，可以查看上下文用量、缓存命中率、上下文组成、活跃压缩块和估算节省的 Token 总数。

- 压缩次数下方显示相比未压缩少占的 Token 数和百分比。每次用被替换内容的大小减去摘要和保留引用的大小，累计得到净节省量。节省比例 = 净节省量 ÷（当前用量 + 净节省量）。有些旧记录只能按摘要正文估算。缺少必要数据时，面板会说明原因并隐藏比例。
- 展开“费用参考”可查看全会话的对话和额外摘要用量，以及最近一次压缩前后的输入和缓存变化。若前后两次请求使用同一模型和服务商且有缓存明细，可输入每百万 Token 的单价试算这两次输入费用。单价只在当前面板中使用。日志没有实际账单，节省比例无法换算成整段会话省下的金额。
- 顶部将模型窗口、DSH 原生压缩线和 ACP 输入预算分开显示。当前用量分别除以模型窗口和 ACP 预算，得到两个占比。手动预算只调整 ACP 提醒值。比如窗口为 258,400、预算为 1,024,000 时，按默认策略计算的 DSH 原生线是 225,632，早于 ACP 的 45% 提醒值 460,800。
- 模型窗口优先取自请求记录。实时窗口缺失时可用同一路由的本地投影或已解析的模型窗口补充。历史曲线仅使用对应请求的记录，切换模型后会分段显示。
- DSH 用下一次请求的预计用量判断是否压缩，所以实际输入还没到线也可能压缩。面板根据每次请求的窗口和当前可读取的策略绘制原生参考线。只能用默认值时标为“估算”。确认已关闭或无法计算时不画线。
- “本会话共压缩”统计整段会话中成功落地的压缩次数，“图中压缩”只统计当前请求范围内可定位的操作。一次 ACP 工具调用可能生成多条摘要，调用与返回记录可配对时只计一次。未产生摘要的尝试不计入次数。缺少调用证据的摘要保留在明细中，单独标明未确认。
- 趋势图显示最近最多 120 次有用量记录的请求。默认显示 ACP 提醒线，右侧标注实际配置的百分比及对应 Token 数，和模型窗口、DSH 原生线分列。超出纵轴的提醒值在图上方列出，点击“展开完整纵轴”可按比例查看。没有活动 Agent 的旧会话也能显示当前明确设置的手动预算和提醒值。
- 绿色圆点和竖线代表 ACP，橙色菱形和竖线代表 DSH。竖线标在压缩后首个有用量记录的请求上。同一请求间隔内多次压缩共用一条竖线。点击序号、竖线或标记可查看对应记录。切换范围或筛选来源时，全会话序号保持不变。
- 记录中可以区分 ACP 工具、手动命令、溢出恢复和 DSH 原生压缩。展开一行可查看每条摘要的时间、来源和估算节省量。相邻请求的输入变化还包括新增内容。
- 可见内容组成只估算当前可见文本，排除已经折叠的原文。该值没有计入媒体和请求开销。无活动 Agent 时，面板可通过宿主只读接口查看当前会话的历史。

这个页签只在本地读取数据，不调用模型、不消耗 Token，也不写入对话或改变压缩策略。

## 配置

窗口大小默认自动探测：先读宿主会话投影，没有就从模型 API 探测，都失败回退 128000。一般不需要设 `modelContextLimit`。

nudge 的触发时机由三个用量占比阈值决定，默认 0.45 / 0.70 / 0.85。也可以用一个词选档：

| `preset` | min / max / emergency | 效果 |
| --- | --- | --- |
| `preserve` | 0.55 / 0.78 / 0.93 | 尽量保留上下文，接近上限才提醒 |
| `relaxed` | 0.50 / 0.75 / 0.90 | 比 preserve 稍早提醒 |
| `balanced` | 0.45 / 0.70 / 0.85 | 与默认值相同，选它等于不改 |
| `efficient` | 0.40 / 0.60 / 0.78 | 更勤快地修剪 |
| `aggressive` | 0.30 / 0.50 / 0.70 | 更早更频繁 |

`preset` 只填你没显式设置的阈值，显式值优先；拼错名字或三个阈值顺序颠倒会在引擎启动时报错。

下面九个键可以运行时热改，编辑 `~/.dsh/settings.yaml` 或用 `/acp-prune config`：

```bash
/acp-prune config set nudgeMaxContextLimitPct 0.72
/acp-prune config reset nudgeMaxContextLimitPct
```

`modelContextLimit`、`autoModelContextLimit`、`nudgeMinContextLimitPct`、`nudgeMaxContextLimitPct`、`nudgeEmergencyThresholdPct`、`autoNudge`、`forceCompressPlugins`、`acpStatusProtectFlags`、`acpStatusCompressibleOnly`。

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `acpStatusProtectFlags` | `true` | `acp_status` 区间表按压缩时的同一套规则筛查，把会被整批拒绝的行（用户提问、注入帧、工具调用/结果配对）标上 ⚠ 不可压。关闭则回到不带标注的旧版列表。 |
| `acpStatusCompressibleOnly` | `true` | 默认打开：`acp_status` 只列“照着压就行”的可压区间——受保护的用户提问、注入帧直接从列表消失（不是标注，而是看不见），不会再选到压不动的区间。**什么时候关闭**：若你需要观察上下文里到底有多少内容被保护、占了多大空间，可关掉回到完整列表。只影响 `acp_status` 的区间列表，不影响 nudge、压缩本身和“每页消息”视图。 |

其余配置写在组合行的 `config:` 里，用同 id 的 `compaction-acp` 行覆盖 bundle 默认行：

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `autoTools` / `autoCommand` / `autoNudge` | `true` | 是否注册工具、命令、nudge |
| `forceCompress` | `off` | `tools-only` 在 nudge 后追加一条要求压缩的强指令，不改工具列表 |
| `maxOverflowRetries` | `1` | 超窗自动抢救次数 |
| `settingsEnabled` | `true` | 是否接入运行时设置 |
| `prompts` | — | 覆盖 nudge、范围表、系统提示段、工具描述的文案模板，构造期校验占位符 |
| `coreOverrides` | — | 直接覆盖内核 `Config`，同名键最后生效 |
| `ambient` | 开启，正文上限 600 字符 | 每轮注入一条宿主状态帧（当前是后台任务清单），只在当前回合受保护 |
| `ambientProvider` | 读 `ctx.jobs` | 自定义状态帧正文；返回 null 表示本轮不注入 |

各项的设计背景和完整说明见 [docs/](docs/)。

## 开发

```bash
npm ci --legacy-peer-deps
```

构建内核后再检查。完整测试需要 Node 22.15 或更高版本。

```bash
npm run build:kernel
```

```bash
npm run typecheck
npm test
```

`npm run build` 重建插件，`npm run build:native` 另行构建本机加速库。需要分析会话时可运行 `npm run analyze:compressibility -- <session.jsonl> --pretty`。`src/` 负责 DSH 接入；`dist/index.js` 已内联 TypeScript 内核，`@deepseek-ai/*` 由宿主提供。

## 来源与许可

MIT。压缩内核 [acp-kernel](https://github.com/ranxianglei/acp-kernel) 来自 ranxianglei，由本仓继续维护；默认行为的设计基线是 [billion-context-pi](https://github.com/ranxianglei/billion-context-pi)，ACP 思路源自 [opencode-acp](https://github.com/ranxianglei/opencode-acp)，三者均为 MIT。适配层是本仓原创。许可证原文见 [LICENSE](LICENSE)、[LICENSE-acp-kernel](LICENSE-acp-kernel) 和 [NOTICE](NOTICE)。
