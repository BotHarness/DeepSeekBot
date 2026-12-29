---
section: Fixed
---

## en

- Speech to text with OpenAI now uses `gpt-transcribe`. OpenAI stops `whisper-1`, `gpt-4o-transcribe` and `gpt-4o-mini-transcribe` on February 26, 2027; speech services that still name one of them switch by themselves. Services with their own request template keep their model, so change it there ([#6455](https://github.com/BotHarness/DeepSeekBot/issues/6455)).

## zh

- 使用 OpenAI 的语音识别现在改用 `gpt-transcribe`。OpenAI 会在 2027 年 2 月 26 日停用 `whisper-1`、`gpt-4o-transcribe` 和 `gpt-4o-mini-transcribe`；仍填写这些模型的语音服务会自动切换。使用自定义请求模板的服务不会自动切换，请在模板服务里改模型（[#6455](https://github.com/BotHarness/DeepSeekBot/issues/6455)）。
