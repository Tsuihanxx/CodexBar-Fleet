# CodexBar Fleet（macOS 0.2.2 / Windows 0.1.3）

Mac 版直接使用原项目的 AppKit 菜单、SwiftUI 图表和设置窗口。Windows 版使用 Electron 托盘，两个客户端共用统计与同步逻辑。只统计 ChatGPT 订阅在 Codex 中产生、且能从所选设备的日志辨认的请求。五小时和每周额度来自同一订阅的服务端，费用按 API 定价折算，不是信用卡账单。

## 使用

从 [Fleet 发布页](https://github.com/Tsuihanxx/CodexBar-Fleet/releases/latest) 下载系统对应的 ZIP。两个平台版本号不同，使用同一套同步协议。发布页的 `SHA256SUMS` 可用于核对下载文件。

Mac 请解压 Apple Silicon 版，放到「应用程序」后打开。Windows x64 请完整解压，运行文件夹里的 `CodexBarFleet.exe`。Mac 包只有本地签名，未做 Apple 公证，Windows 包未签名。两个包都不含个人数据、配对密钥或运行数据库。

Mac 需要 macOS 14 或更高版本及 M 系列芯片。如系统提示无法验证开发者，请先核对下载来源和校验值，再参考 [Apple 的首次打开说明](https://support.apple.com/zh-cn/102445)。

先在每台机器上用同一 ChatGPT 订阅登录 Codex。客户端需要能读取本机 Codex 数据目录中的 `auth.json` 和会话文件。如果凭据只保存在系统钥匙串，当前版本会提示登录。账号凭据只在本机用于查询 OpenAI 额度，不进入用量同步。首次索引会读取历史会话，包括压缩归档。之后只处理变化的文件。

- 点击菜单栏或托盘里的额度图标。Windows 有单个额度窗口时直接显示剩余百分比，有两个时分行显示 S（5 小时）和 W（每周）。悬停图标可看完整数值。主菜单和侧栏会为底部任务栏预留空间，包括自动隐藏的任务栏。
- 悬停「Codex」或「费用」看逐日用量、模型和项目。可在 Token 与费用之间切换，也可更改天数和搜索会话。
- 「套餐用量」显示本机观测到的额度曲线和历史窗口。历史窗口的峰值仅反映已观测的数据。切换设备不改变服务端额度。
- 点击「全部设备」可选择单台，检查同步情况和统计覆盖。远端项目按摘要识别，完整路径只在采集端保留。窗口按请求发生时间统计，离线补传会修正原日期。
- 「设置」可开启登录启动。Windows 如需包含 WSL，在额外目录中选择或填写对应的 Codex 根目录，例如 `\\wsl.localhost\Ubuntu\home\用户名\.codex`，不要选 sessions 子目录。
- 默认只计有账号标识的请求。只有确认所选目录一直专供该订阅使用时才勾选旧记录归属。显式的其他账号和 API Key 记录会排除。缺少可靠请求 ID 的旧事件单列，不能从额度反推实际 Token。关闭旧记录选项不会撤回已经交给其他设备的历史。

## 两台 Mac 使用 iCloud Drive

1. 两台电脑使用同一个 Apple 账户和同一个 Codex 订阅。先在第一台的 iCloud Drive 新建一个专用文件夹，等它出现在另一台电脑上。建议在 Finder 中为该文件夹选择「保留下载」。
2. 在第一台的「全部设备 → 同步设置…」选择 iCloud Drive，点「保存」后选取该文件夹。无需填写中心地址或密钥。看到第一台生成的 `CodexBar Fleet` 子文件夹同步到第二台后，在第二台选择同一个上层文件夹。两台 Mac 会自动生成不同设备名。
3. 在「全部设备」查看两台的记录。每台独立写入自己的增量批次。不要手工编辑这些批次，也不要共享正在运行的 SQLite 数据库。文件由 iCloud Drive 负责传输，速度取决于系统同步状态。批次中有设备名、请求摘要、时间、模型和 Token 等统计字段，不含聊天原文和登录凭据。请选择私人目录。

## 自建中心

仅自建服务器时才需要这一步。中心使用 Node.js 24.19 或同系列更新版本，客户端已自带运行时。在已登录 Codex 的中心机器上，从仓库根目录运行以下命令。把示例的回环地址替换为中心的 Tailscale IPv4 地址。服务默认端口为 47361。

```sh
node Fleet/hub.cjs "$HOME/Library/Application Support/CodexBarFleet-Hub" init 127.0.0.1 MacBook Windows
node Fleet/hub.cjs "$HOME/Library/Application Support/CodexBarFleet-Hub"
```

初始化只执行一次。中心在数据目录中生成 `server.json`。初始化时按「全部设备 → 同步设置…」内的实际设备名替换示例中的设备名。为每台客户端分别配置对应的独立密钥和中心地址，如 `http://127.0.0.1:47361`。请求和响应以 AES-256-GCM 加密并校验。删除一台设备的密钥后重启中心，可停止该设备后续访问。保留配置和数据库，避免重复初始化。中心默认采集自己的 Codex 记录；不需要时把 collect 改为 false。中心旧记录归属由 trustHome 控制。

客户端默认每轮完成后间隔 6 秒同步。iCloud 的实际传输时间由系统决定。离线时显示最后收到的记录和本机新增请求，重连后自动续传。中心模式的日期按服务器时区，iCloud 按该组的 timezone.txt。价格表随客户端版本更新，组内建议使用同一发布页的配套版本。

个人中心模式下，中心和两端都更新后，客户端还会交换最近的每周重置时间。两端按同一组时间统计当前和上一窗口。提前重置时，上一窗口在新窗口开始时截止，正好发生在分界点的请求只算入新窗口。窗口时间由观测记录推算，额度百分比仍来自各自的订阅查询。若通过 Tailscale 连接，看到「同步未完成」时，请检查两端和中心是否都在线。

## 构建和验证

在 macOS 上从仓库根目录执行。Mac 构建使用 SwiftPM 和校验过的 Node.js。只安装 Command Line Tools 时需同时具备 macOS 26.5 SDK；构建脚本会在临时副本中展开 SwiftUI 的环境键声明，无需改动依赖检出目录。Windows 构建校验 Electron 压缩包的 SHA-256。产物位于 `.build/fleet/`。Mac 的 `--verify-ui` 从已配对客户端检查原生菜单树和当前用量，将不含账号、项目名的诊断写到应用数据目录下的 `native-ui-check.json`。

```sh
node --test Fleet/test/*.test.cjs
python3 Fleet/build.py
open "$HOME/Applications/CodexBar Fleet.app" --args --verify-ui
```

两端都不自动安装原版更新。退出程序后替换应用包即可升级。Mac 客户端数据位于 `~/Library/Application Support/CodexBarFleet`，Windows 位于 `%LOCALAPPDATA%\CodexBarFleet\data`。停用时先在设置里取消登录启动并退出。保留数据目录可以恢复历史。

本项目基于 steipete/CodexBar 的 MIT 许可代码。定价表和去重规则分别参考上游 CostUsagePricing 和 CodexRequestLedger。
