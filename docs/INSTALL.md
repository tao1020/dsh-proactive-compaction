# 安装与验证指南

> 执行前先看命令的第一个词和小节标记，分清只读检查与变更操作。构建请用独立副本，不要在 DSH 正在加载的目录中试验。

## 1. 安装包

运行需要 Node.js 20 或更高版本。DSH 相关 peer 依赖范围为 `>=0.4.0-alpha.1 <0.5.0-0`，具体依赖见 [package.json](../package.json)。完整测试需要 Node.js 22.15 或更高版本，才能用发布版 JSONL 编解码器验证磁盘读写。

### 普通安装（变更）

以下命令会给 `web` 配置安装本仓库的 `v0.13.0`。**Git 安装使用 TypeScript，不含原生库，也不需要本地编译。** 要撤销安装，请用 DSH 插件管理器移除该包。npm 上的同名包由上游维护。

```bash
dsh plugin --profile web add github:tao1020/dsh-proactive-compaction#v0.13.0
```

重启 DSH，然后在新会话里运行 `/acp-prune status`。能看见块账本说明插件已挂载，不代表已加载 Rust。插件自带[组合补丁](../cordis.patch.yml)，会禁用同一作用域的 `compaction-basic` 并挂载 ACP，不需要手写组合行。要调整提醒阈值，请用 `/acp-prune config`。

### 可选：试用 Rust 加速

只能使用可信来源的原生库。它与 DSH 在同一进程内运行。插件代码和原生库必须来自同一提交，平台、架构和系统运行库也要与 DSH 使用的 Node.js 匹配。普通 Git 安装不会下载或编译原生库。

**方式 A：使用预编译包。** 在 [GitHub Release](https://github.com/tao1020/dsh-proactive-compaction/releases/tag/v0.13.0) 下载与平台和架构匹配的 `.tgz` 和 `SHA256SUMS`。不带平台名的是普通包。也可从已审核提交的 GitHub Actions 下载 `acp-native-<OS>-<ARCH>` 并解压。校验和只能发现内容变化，不能证明发布者可信。

在下载目录中核对校验和（只读，以下命令适用于 macOS 或装有 `shasum` 的系统）。从 Release 只下载一个包时，确认输出中该文件名后为 `OK`；下例以 macOS arm64 为例：

```bash
grep '  dsh-proactive-compaction-0\.13\.0-darwin-arm64\.tgz$' SHA256SUMS | shasum -a 256 -c -
```

如果下载的是完整的 Actions 产物，在解压目录里运行：

```bash
shasum -a 256 -c SHA256SUMS
```

校验通过后，将 `.tgz` 解压到新的空目录。使用里面的 `package/` 作为插件根目录，它已包含原生库。不要把单独的 `.node` 文件放到旧版本中。

**方式 B：从含此功能的源码构建（变更）。** 准备独立的仓库副本、Rust 工具链和本机链接器。在副本根目录依次运行以下命令。只有本地构建文件会改变，放弃该副本即可撤销，不会安装到 DSH。

按锁文件重建副本的 `node_modules/`：

```bash
npm ci --legacy-peer-deps
```

编译并自检本机原生库，写入 `native/`：

```bash
npm run build:native
```

重建内核和插件的 `dist/`。不要直接用开发分支里尚未更新的预构建文件：

```bash
npm run build
```

在临时目录打包、解包，检查加载、缺库回退和许可文件。命令会打印产物目录：

```bash
npm run verify:native
```

**检查副本（只读）。** 在可解析宿主依赖的构建目录中运行：

```bash
node --input-type=module -e "import { nativeStatus } from './dist/index.js'; console.log(nativeStatus())"
```

`engine: 'rust'` 说明这个 Node.js 进程能加载原生库。`typescript` 表示未启用，原因见[内核设计说明](native-core-design.md)。这项检查不能证明另一个正在运行的 DSH 进程也加载了它。

**启用（变更）。** 记下当前安装来源。用 DSH 插件管理器按本地目录链接插件，传入所选插件根目录的绝对路径，确保同一配置只启用一份 ACP，然后重启 DSH。保留该目录。要撤销，按第 6 节恢复。

## 2. 组合行

以下是手动集成和自定义配置的参考。使用插件包安装时，默认已全局生效。自定义时请用同一个 `compaction-acp` 标识覆盖配置，不要重复注册后端。

### 2a. 全局生效（host 平面，所有模式）——推荐

编辑 `~/.dsh/profiles/web/cordis.patch.yml`（你的 profile 的补丁文件），追加：

```yaml
# ACP 作为全局压缩后端：四个模型工具 + `/acp-prune` 命令 + nudge + ACP 提示词段，
# 对每个模式（standard / code / minimal / cordis / 自定义预设）都生效。
# 通常应禁用 host 的 compaction-basic（同一 realm 内两个后端同时
# provide `ctx.compaction` 会冲突），但注意：dsh 0.1.0-rc.6+ 上 web-app
# bundle 已自带该行的 disabled: true，此处显式禁用是冗余的（无害，保留
# 仅作兼容提醒；若 bundle 默认值跟踪变化，可省略此段）。
- id: compaction-basic
  disabled: true

- insert:
    - id: compaction-acp
      name: 'dsh-proactive-compaction'
      config:
        # 模型的真实上下文窗口！省略（推荐）时会自动从模型 API 探测
        # （agent.ctx.llm.resolveModelInfo），并自动扣除每请求输出预留
        # （defaultMaxTokens）——实际分母是「窗口 − 输出预留」；探测失败
        # 回退默认 128000。显式配置则优先、不探测也不扣减：分母完全由
        # 你定义。分母配小（如百万窗口模型配 128K）会让使用率虚高 8 倍、
        # nudge 过频。growth 触发阈值（50000）不随此值变化。
        modelContextLimit: 128000
        # （可选）一句话选择 nudge 的激进程度：preserve / relaxed / balanced /
        # efficient / aggressive。只填充你未显式设置的三个 nudge 阈值
        # （优先级 显式值 > preset > engine 默认；未知名称构造期报错）。
        # balanced == 插件开箱阈值（选它等于不改）。详见 README「预设」与
        # docs/presets-design.md。
        # preset: efficient
        # （可选）自定义提示词文案：按槽位覆盖 nudge / 范围表 / system prompt /
        # 工具描述，模板 + 命名占位符，构造期校验（拼写错误启动即抛）。未配置时
        # 用内置默认文案（逐字节不变）。槽位与占位符清单见
        # docs/configurable-prompts-design.md。
        # prompts:
        #   nudge:
        #     normal: '上下文使用率 {pct}%。这是建议而非命令——由你决定是否压缩。'
        #   tools:
        #     acpStatus: '报告 ACP 块账本：压缩块数、回收 token、当前上下文压力。'
```

作用：host 平面注册 `ctx.compaction` + 四个模型工具 + `/acp-prune` 命令 + `agent/pre-step` nudge 监听，所有模式共享一份。

注意：shipped 预设（standard / code / cordis）各自内部仍带着 realm 级 `dsh-compaction-basic` 兜底（shipped 安装不可改），所以这些模式里"自动压力压缩"仍由 basic 兜底，但 ACP 的 `compress` 工具、nudge、提示词段照常可用；minimal 与不带 compaction realm 的预设直接使用 host 的 ACP 引擎。

### 2a-2. 可选：关闭 shipped 模式的系统自动压缩（纯模型驱动）

2a 方案下，shipped 预设（standard / code / cordis）的 realm 里仍挂着一份 `dsh-compaction-basic` 兜底，其 `auto` 默认开启——上下文压力超阈值时会**自动摘要**，与 ACP 的"模型驱动"理念并存但不一致。若你希望某个模式也完全由模型决定压缩时机，可以复制该预设并关闭自动压缩（shipped 安装不可直接编辑，复制是唯一正路；`auto: false` 是 `dsh-compaction-basic` 的原生配置）：

在预设管理界面中将 `standard` 复制为 `standard-np`。只修改这个副本；切回原预设即可恢复。

```yaml
# 2) 编辑 ~/.dsh/.agent-presets/standard-np/agent.cordis.yml，
#    在 compaction realm 组的 compaction-basic 行下加：
    - id: compaction-basic
      name: '@deepseek-ai/dsh-compaction-basic'
      config:
        auto: false        # 关闭系统自动压力压缩，只保留手动 /compact
```

保存后重启（或新开会话），GUI 里选择新的 `standard-np` 模式即可。该模式不再自动摘要，ACP 的 `compress` / nudge / 提示词段照常工作。已验证：复制 + `auto: false` 后预设可正常挂载（`standingKeyFor` → `mounted OK`）。

- **standard / code**：可直接复制，无冲突。
- **cordis**：含 `tool-cordis` 行（进程全局 inspect provider），复制会与已挂载的 shipped cordis 冲突——除非同时删除该预设里的 `tool-cordis` 行（代价：失去 cordis 的插件开发工具）。要纯模型驱动的 cordis，建议保留 shipped 原版，接受其 realm 兜底，或从 standard 副本开始按需补行。

### 2b. 单模式生效（agent preset 的 `compaction` realm）

放进某个 preset 的 `compaction` isolate realm，并**用本引擎替换该 realm 的 `dsh-compaction-basic`**：先禁用（或删除）realm 内原有的 `dsh-compaction-basic` 行，再插入本引擎——同一 realm 内两个后端同时 provide `ctx.compaction` 会冲突：

```yaml
# 先禁用 realm 内默认后端（或直接删掉这一行）
- id: compaction-basic
  disabled: true

# 再插入本引擎
- id: compaction-acp
  name: 'dsh-proactive-compaction'
  config:
    # 同上：省略时自动探测模型真实窗口（并扣除每请求输出预留
    # defaultMaxTokens），显式配置优先且不扣减（默认 128000 按 128K 窗口）。
    modelContextLimit: 128000
```

只对该模式生效，不是全局。此时本引擎的 `compactIfNeeded` 成为该 agent 的自动压缩策略（返回 null = 只 nudge 不自动摘要）。

## 3. 重启

切换插件版本、原生库或 `ACP_NATIVE` 后，请完整重启 DSH 进程。只刷新网页不会重新加载原生库。验证压缩请使用临时会话，`compress` 会写入该会话的日志。

## 4. 验证清单

| 步骤 | 命令/操作 | 预期 |
|---|---|---|
| 1. 工具注册 | 新会话里要求模型列出可用工具，或观察工具目录 | 出现 `compress`、`decompress`、`search_context`、`acp_status` |
| 2. 状态可用 | 让模型调用 `acp_status`（或带钻取参数 `{"scope":"uncompressed","view":"messages","limit":5}`） | 返回 CONTEXT BREAKDOWN（tool/text/summaries 占可见总量）、压缩块列表、nudge 状态行（不含上下文窗口信息）；钻取模式逐行/逐块列出体积，行 ref 为内核 mN——可直接作为 `compress` 的 `startSeq`/`endSeq`（自动映射为 live surface seq） |
| 3. 压缩闭环 | 在一个较长会话（消息多、上下文超过窗口时），模型按 nudge 或自行调用 `compress({ content: [{ startSeq, endSeq, summary }] })` | 返回 `Compressed N block(s)`；会话上下文明显缩小；`acp_status` 的 COMPRESSED BLOCKS 增加 |
| 4. 可恢复 | 调用 `decompress({ blockId })`（大块按字符预算分页，用 `offset`/`limit` + 续页提示走完全块） | 返回被压缩范围的原文 |
| 5. 可搜索 | 调用 `search_context({ query })` | 命中被压缩块内信息 |
| 6. nudge | 持续对话到出现可压缩堆积。增长路径：某层 pending ≥ 5 万 token 且较上次检测增长 ≥ 2.25 万 token（无百分比下限，中前期就可能触发）；保证线：使用率 ≥ 70%；紧急：≥ 85% | 注入消息提示压缩，带 `seq a..b` 范围表 |
| 7. 持久性 | 重启后同一会话 | `acp_status` 仍能从日志重建块账本（block ledger 来自 `compaction/summary` 事件） |

## 5. 快速自检（不依赖真实模型）

在已构建的源码副本中运行类型检查：

```bash
npm run typecheck
```

测试使用临时会话和临时文件，不会改动已安装的插件。先验证 TypeScript 路径，再用已构建的原生库验证 Rust 路径。以下为 POSIX shell 写法：

```bash
ACP_NATIVE=off npm test
```

```bash
ACP_NATIVE=required npm test
```

## 6. 回退

只关闭加速：启动 DSH 前在其进程环境中设置 `ACP_NATIVE=off`，完整重启。恢复默认行为时移除该变量并重启。两种路径共用会话格式，不需要迁移日志。`required` 仅用于验证，原生库缺失或调用出错时会抛错。

恢复原版本：在 DSH 插件管理器中切回先前的安装来源并重启。若要停用整个 ACP，请从同一管理器禁用或移除插件，并撤销自行添加的组合覆盖。不要直接删除配置目录里的依赖或会话文件。
