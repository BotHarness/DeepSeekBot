---
section: Changed
---

## en

- Tobs now supports DSH 0.3.0-rc.4 alongside the DSH 0.2 versions it already supported. `deepseekbot doctor` and the connection details no longer call it unsupported, and on an unsupported DSH 0.3 version they recommend 0.3.0-rc.4 instead of going back to 0.2 ([#6320](https://github.com/BotHarness/DeepSeekBot/issues/6320)).
- On DSH 0.3, the Host terminal output and `deepseekbot doctor` now warn when Node is older than DSH needs (24.22.3 or later in Node 24, or 26.13.1 or later), because DSH starts without saying so ([#6320](https://github.com/BotHarness/DeepSeekBot/issues/6320)).

## zh

- 托布现在支持 DSH 0.3.0-rc.4，原来支持的 DSH 0.2 版本不变。`deepseekbot doctor` 和连接详情不再把它判为不支持；遇到不支持的 DSH 0.3 版本时，会建议使用 0.3.0-rc.4，而不是退回 0.2（[#6320](https://github.com/BotHarness/DeepSeekBot/issues/6320)）。
- 在 DSH 0.3 上，如果 Node 版本低于 DSH 的要求（Node 24 需 24.22.3 或更高，或 26.13.1 及以上），Host 的终端输出和 `deepseekbot doctor` 会给出警告；DSH 自己启动时不会提示（[#6320](https://github.com/BotHarness/DeepSeekBot/issues/6320)）。
