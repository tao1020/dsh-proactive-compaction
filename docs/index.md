# dsh-proactive-compaction

> **Fork** — [tao1020/dsh-proactive-compaction](https://github.com/tao1020/dsh-proactive-compaction) stores source and tags only from v0.15.0. [Build locally and link the checkout](INSTALL.md). The npm package belongs to [upstream](https://github.com/JiewiW/dsh-proactive-compaction).

> **⚠️ Beta notice** — this project (v0.15.0) and the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) are both in **public beta**: do not use in engineering / production environments.

**Model-driven context management (Active Context Pruning / ACP) for the DeepSeek Harness.** The model decides *when* and *what* to compress — not a hard limit. Its design derives from [billion-context-pi](https://github.com/ranxianglei/billion-context-pi) (by [ranxianglei](https://github.com/ranxianglei), MIT). The core is based on [acp-kernel](https://github.com/ranxianglei/acp-kernel) and maintained here. [Optional Rust acceleration](native-core-design.md) is available for search and long sessions.

## 📚 Documentation

**[→ Documentation Index](README.md)** — installation guide, porting analysis, verification report (incl. the v0.1.1 long-session battle report), and video production guide.

[Compression payback](payback-design.md) explains when reminders are deferred and how to interpret the estimates.

## 🎬 Video — ACP 原理与哲学

*视频原作者：[裘香莲](https://space.bilibili.com/)（B 站 UP 主），非本项目制作。*

<iframe src="//player.bilibili.com/player.html?isOutside=true&aid=117032389444915&bvid=BV1qAMR6MEA4&cid=40568295167&p=1" scrolling="no" border="0" frameborder="no" framespacing="0" allowfullscreen="true" style="width:100%;aspect-ratio:16/9;border:0"></iframe>

[在 B 站打开原视频](https://www.bilibili.com/video/BV1qAMR6MEA4/) — 主动上下文压缩插件 opencode-acp 与 billion-context-pi（本项目理念的源头）。

## 🔗 Quick links

- **Repository**: [github.com/tao1020/dsh-proactive-compaction](https://github.com/tao1020/dsh-proactive-compaction)
- **npm**: [dsh-proactive-compaction (upstream)](https://www.npmjs.com/package/dsh-proactive-compaction)
- **Source tags**: [Git tags](https://github.com/tao1020/dsh-proactive-compaction/tags)
- **Upstream**: [billion-context-pi](https://github.com/ranxianglei/billion-context-pi) · [acp-kernel](https://github.com/ranxianglei/acp-kernel) · [opencode-acp](https://github.com/ranxianglei/opencode-acp) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
