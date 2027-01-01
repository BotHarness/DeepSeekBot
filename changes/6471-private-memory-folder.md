---
section: Security
---

## en

- On Linux and macOS, other accounts on the same computer can no longer read a Bot's Memory. Tobs now creates the Memory folder for your account only, and closes the folders it created earlier when it starts. A Memory folder that you linked yourself stays as it is, and so does one that you gave special permissions. The usual open permissions (755 or 775) are closed again at each start ([#6471](https://github.com/BotHarness/DeepSeekBot/issues/6471)).

## zh

- 在 Linux 和 macOS 上，同一台电脑的其他账号不能再读取 Bot 的记忆。托布现在创建的记忆文件夹只有你的账号能打开，之前由它创建的文件夹也会在启动时收紧。你自己关联的记忆文件夹，或者你设过特殊权限的文件夹，会保持原样；常见的开放权限（755 或 775）每次启动都会重新收紧（[#6471](https://github.com/BotHarness/DeepSeekBot/issues/6471)）。
