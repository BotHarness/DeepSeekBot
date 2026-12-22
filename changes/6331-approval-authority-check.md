---
section: Fixed
---

## en

- Fixed a Channel recording "Allowed" for a request when the person who answered lost the right to approve while the answer was still being processed. The tool call itself was already refused ([#6331](https://github.com/BotHarness/DeepSeekBot/issues/6331)).

## zh

- 修复了一个审批记录错误：如果回答审批的人在处理过程中失去了审批权限，频道里仍会记录为「已允许」。工具调用本身此前就已被拒绝，不会真正执行（[#6331](https://github.com/BotHarness/DeepSeekBot/issues/6331)）。
