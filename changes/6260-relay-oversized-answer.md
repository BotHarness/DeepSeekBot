---
section: Fixed
---

## en

- Fixed one large answer over the relay disconnecting the phone ("The Host could not be reached"). The phone now gets a clear "too large" error for that one request, and the rest of the app keeps working. A single very large chat message still syncs over the relay ([#6260](https://github.com/BotHarness/DeepSeekBot/issues/6260)).

## zh

- 修复了通过中继传输的单个过大回复会让手机断开连接（显示“无法连接到 Host”）的问题。现在手机只会在这一个请求上收到明确的“过大”错误，App 的其他部分照常工作。单条很大的聊天消息仍可通过中继同步（[#6260](https://github.com/BotHarness/DeepSeekBot/issues/6260)）。
