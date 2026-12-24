# 更新 DeepSeekBot

DeepSeekBot 会在 **设置 → Bot 设置 → DeepSeekBot 版本** 里显示当前版本，并检查 npm 上有没有新版本。有新版本时，可以直接在这里安装，再一键重启 DSH，不需要打开终端。

> 一键更新和一键重启从 DeepSeekBot 1.0.2 之后的版本开始提供。还在用 1.0.2 或更早版本时，先按下面的「手动更新」升级一次，以后就可以在设置里完成。

## 自动提醒兼容更新

[#2173](https://github.com/BotHarness/DeepSeekBot/issues/2173) 的升级提醒改动会在进入 Bot 模式时检查兼容版本。弹窗分别显示正在运行的 DeepSeekBot 版本、DSH 版本和准确的目标版本，并等待新手引导与当前版本更新说明结束。关闭后，该本地 Profile 不再自动重复提醒同一目标；**Bot 设置 → 关于** 仍保留升级入口，更高目标版本可以再次提醒。网络失败或信息不完整不代表「已经是最新版」。

已发布的 1.3.1 及更早 Client 不会因为 npm 出现新版本而自动获得这段代码。第一次升级仍需使用原有的 **Bot 设置 → DeepSeekBot 版本 → 检查更新**，或下方手动命令。尚未发布的 1.4.0 测试数据不代表线上已有 1.4.0。DSH Desktop 自身的更新标记指向 DSH，不是 DeepSeekBot。

## 查看版本

打开 **设置 → Bot 设置**，滚动到 **DeepSeekBot 版本**。这里会显示正在运行的版本；点击 **检查更新** 会重新查询 npm，点击 **更新日志** 会打开官网的[更新日志](https://deepseekbot.botharness.ai/changelog/)。

![Bot 设置里的 DeepSeekBot 版本](/guides/update/01-settings-zh.webp)

## 一键更新

1. 有新版本时会出现 **可以更新到 x.y.z** 卡片。想先看改了什么，点 **查看新版本内容**。
2. 点 **立即更新**。DeepSeekBot 会通过 DSH 的插件管理下载并安装新版本，期间不要关闭 DSH。安装完成后页面可能会自动刷新一次，这是正常的。

![可以更新时的卡片和「立即更新」按钮](/guides/update/02-update-now-zh.webp)

3. 安装好后，卡片会变成 **已更新到 x.y.z，重启 DSH 后生效**。新版本要等 DSH 重启后才会加载，在这之前运行的仍是旧版本。

## 重启 DSH

### Web（dsh web）

点 **立即重启**。DSH 会停止当前进程，并在同一个终端里用同样的参数重新启动，页面几秒后会自动刷新并重新连接，不需要重新登录。

![安装完成后的「立即重启」按钮](/guides/update/03-restart-now-zh.webp)

![重启过程中，页面会自动重新连接](/guides/update/04-restarting-zh.webp)

- 重启会中断正在运行的任务和会话，最好在没有 Bot 正在工作时再点。
- 重启后终端里会再打印一个新的登录链接；已经打开的页面不用理会它。
- 停止 DSH 的方式不变：在运行 `dsh web` 的终端按 Ctrl+C。

### DSH Desktop

桌面版里没有 **立即重启** 按钮。请完全退出 DSH Desktop（macOS 上按 ⌘Q；只关闭窗口可能不会退出），再重新打开。

### 确认更新成功

重启后回到 **Bot 设置**，版本一行会显示 **当前版本 x.y.z，已是最新版本**。进入 Bot 模式时，还会弹出这次更新的内容。

![重启后显示已是最新版本](/guides/update/05-current-zh.webp)

## 手动更新

没有 **立即更新** 按钮，或者一键更新失败时，可以在运行 DSH 的电脑上用终端更新。

Tobs 有两个包名，先查看你装的是哪一个。桌面版请把本节所有命令里的 `web` 换成 `desktop`：

```bash
dsh plugin --profile web list
```

列表里有 `@botharness/tobs`（安装指南使用的包）时，运行：

```bash
dsh plugin --profile web add @botharness/tobs@<版本号>
```

只有 `deepseekbot`（较早安装时使用的包）时，运行：

```bash
dsh plugin --profile web add deepseekbot@<版本号>
```

把 `<版本号>` 换成要安装的版本；设置页的更新卡片会显示它，[安装指南](https://tobs.app/docs/installation/)也会给出当前已验证的版本。请始终更新已经安装的那个包。装上另一个包，Profile 里就会有两份 Tobs；如果已经这样了，见[修复装了两个 Tobs 包的 Profile](#修复装了两个-tobs-包的-profile)。

> 在 1.8.1 及更早版本里，更新卡片给出的命令总是 `deepseekbot`；如果你装的是 `@botharness/tobs`，也不会出现 **立即更新** 按钮（[#6407](https://github.com/BotHarness/DeepSeekBot/issues/6407)）。这种情况下不要复制卡片里的命令，请用上面的 `@botharness/tobs` 命令。之后的版本会更新你实际安装的包，卡片里也是它的命令。

命令完成后重启 DSH：Web 版在终端按 Ctrl+C，再用原来的命令运行一次 `dsh web`（保留启动时带的参数，例如 `--port`）；桌面版完全退出后重新打开。

DSH 自带的插件页目前不能升级已经安装的插件。桌面版需要手动更新时，同样用上面的命令，把 `web` 换成桌面版使用的 Profile 名（通常是 `desktop`），也就是 DSH 数据目录（默认 `~/.dsh`）下 `profiles/` 里的文件夹名。

在 DSH 0.2.1 上，DeepSeekBot 1.4.1 及更早版本的 **立即更新** 会提示「更新失败」：DSH 的插件管理拒绝覆盖已经安装的包。之后的版本会改用 npm 的安装包地址原地升级，装好后页面自动刷新、无需重启。还在 1.4.1 或更早版本时，先按本节命令手动更新一次；桌面版要先完全退出 DSH，命令里的 Profile 用 `desktop`。

### 修复装了两个 Tobs 包的 Profile

如果 Profile 里已经有一个 Tobs 包，又装上了另一个，两个包会同时启用。之后 Tobs 的版本显示为 `unknown`，也不能再检查或安装更新。1.8.1 之后的版本会在 **Bot 设置 → 关于** 里说明这种情况，并给出下面的命令。聊天和记忆不受影响。

1. 运行 `dsh plugin --profile web list`，记下两个包的版本。退出 DSH，把 DSH 数据目录（默认 `~/.dsh`）复制一份到安全的地方。里面有你的聊天内容，注意保密。
2. 保留 `@botharness/tobs`，移除 `deepseekbot`。和上面一样，Profile 名不是 `web` 时请换成你的：

```bash
dsh plugin --profile web remove deepseekbot
dsh plugin --profile web add @botharness/tobs@<版本号>
```

3. 重新启动 DSH。**设置 → Bot 设置** 会显示版本号，`dsh plugin --profile web list` 里只剩 `@botharness/tobs`。如果你平时在终端用 `deepseekbot` 命令，以后改用 `tobs`。

`<版本号>` 用刚才记下的两个版本中较新的那个，或者更新的版本。新版本升级过的数据库，旧版本打不开。

## 使用 Nightly 版本

**Bot 设置 → 关于 → 更新通道** 可以选 **稳定版** 或 **Nightly**。默认是稳定版，只接收正式发布的版本。Nightly 跟随每晚用最新代码构建的版本，可能不稳定。运行 Nightly 时，版本号旁边会有 **Nightly** 标记。1.8.1 之后的版本不会推荐打不开当前数据库的 Nightly，通常等下一个 Nightly 发布就能收到。

从稳定版切换到 Nightly 时，Tobs 会先把当前环境备份到 DSH 数据目录的 `botharness/release-backups/`。备份失败就继续留在稳定版。备份里有你的聊天内容，注意保密。Tobs 不会删除旧的备份。

想离开 Nightly，选 **稳定版** 即可。Tobs 会继续运行当前的 Nightly，等有比它更新的稳定版时再提示升级，不需要恢复备份。

想马上退回旧的稳定版，就需要这份备份，因为新版本升级过的数据库，旧版本打不开。先手动安装那个稳定版，再把备份恢复到一个新文件夹。「关于」页会给出命令：

```bash
tobs profile-backup-restore --file "<备份文件>" --new-home "<新文件夹>" --confirm
```

切换之后新增的内容不在备份里。备份包含什么、恢复后怎么启动，见[完整环境备份与恢复](/zh/docs/settings#完整环境备份与恢复)。

在终端里，`tobs release-channel` 查看当前通道和备份，`tobs release-channel-set nightly --confirm` 或 `tobs release-channel-set stable` 切换通道。

## 更新其他 BotHarness 插件

VRM 伴侣等其他 BotHarness 插件会列在 **Bot 设置 → 插件** 里，显示当前安装的版本。有与当前 DSH 兼容的新版本时，这一行会出现 **立即更新**。有些更新装好后马上生效，页面会自动刷新。需要重启的更新，页面会提示重启：DSH 能自己重启时（Web 版）会出现 **立即重启** 按钮，否则按上面的方式手动重启。如果当前 DSH 不能在页面里安装，或者安装失败，这一行会改为给出手动更新的终端命令，例如 `dsh plugin --profile web add @botharness/vrm-companion@<版本号>`。

## 常见问题

| 提示                         | 处理方式                                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 无法从 npm 下载新版本        | 检查网络后重试。DeepSeekBot 会先试 npm 官方源，失败后自动换 npmmirror。仍然失败时用手动更新。                                      |
| 新版本与当前 DSH 版本不兼容  | 先升级 DSH，再更新 DeepSeekBot。                                                                                                   |
| 安装需要批准依赖的构建脚本   | 到 DSH 的插件页批准，或用手动更新。                                                                                                |
| 更新失败                     | 卡片里会显示错误信息和完整日志的路径。把日志发给我们排查前，请先检查并删除其中的 API Key、Token 等敏感信息；同时可以先用手动更新。 |
| 没能自动重启                 | 按卡片里的说明手动重启：在终端按 Ctrl+C，再用原来的命令和参数运行一次 `dsh web`。                                                  |
| 手动更新后版本显示 `unknown` | Profile 里可能有两个 Tobs 包，按[修复装了两个 Tobs 包的 Profile](#修复装了两个-tobs-包的-profile)处理。                            |
| 重启后页面一直没有恢复       | 手动刷新页面。如果提示需要登录，打开终端里最新打印的登录链接。                                                                     |
