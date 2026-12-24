---
section: Security
---

## en

- Bot management writes now follow Auto approval even when requested in an Owner DM. Each Bot keeps its Auto approval selection. A new Routine management commands entry lets management writes you ask for in the Bot's DM, within its access, run without a card; writes started anywhere else follow Auto approval. The update turns it on for existing managers within the access they already had, and Owners can turn it off in Auto approval or with `deepseekbot bot-routine-approval-set` ([#4291](https://github.com/BotHarness/DeepSeekBot/issues/4291)).

## zh

- Bot 的管理写操作统一走自动审批，主人私聊也不例外。每个 Bot 原来的自动审批选择保持不变。新增「日常管理命令自动放行」：你在私聊里让 Bot 做的、在它权限范围内的管理写入不再出卡片；其他来源触发的仍走自动审批。升级时为已有管理权限的 Bot 打开，范围不超过原有权限，主人可在自动审批设置或用 `deepseekbot bot-routine-approval-set` 关闭（[#4291](https://github.com/BotHarness/DeepSeekBot/issues/4291)）。
