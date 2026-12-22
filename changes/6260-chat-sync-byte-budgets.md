---
section: Fixed
---

## en

- Fixed busy chats failing to load or catch up over the relay ("The Host did not answer in time"). Chat history, the Files view and reconnect catch-up now arrive in pages of at most about 256 KB, so a DM with long Bot replies or a Bot-heavy group loads in steps instead of one oversized answer. Phones on 1.8.0 already follow these pages ([#6260](https://github.com/BotHarness/DeepSeekBot/issues/6260)).

## zh

- 修复了通过中继打开繁忙聊天、或重新连接后补齐消息时失败（显示“Host 未及时响应”）的问题。聊天记录、文件视图和重连补齐现在按每页最多约 256 KB 分页传输，长 Bot 回复的私聊或 Bot 很多的群聊会分步加载，不再一次返回过大的回复。1.8.0 版手机已经支持这种分页（[#6260](https://github.com/BotHarness/DeepSeekBot/issues/6260)）。
