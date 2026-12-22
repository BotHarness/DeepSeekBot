---
section: Fixed
---

## en

- Fixed a Bot getting the same Assignment report or Host notice again on every later turn after a turn that had already sent a message or started work failed or was stopped. The Bot could act on it twice. Such an item now stays marked as needing repair, as messages already did ([#6329](https://github.com/BotHarness/DeepSeekBot/issues/6329)).

## zh

- 修复了 Bot 的一轮工作在已经发出消息或开始执行后失败或被停止时，同一份任务报告或 Host 通知会在之后每一轮再次交给 Bot 的问题，Bot 可能因此重复处理。现在这类条目会保持「需要修复」状态，与普通消息的行为一致（[#6329](https://github.com/BotHarness/DeepSeekBot/issues/6329)）。
