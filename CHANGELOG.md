# 更新日志 / Changelog

本文件汇总 `dsh-mobile` 历次正式发布记录，完整安装包与附件见 [GitHub Releases](https://github.com/OrderG-X/dsh-mobile/releases)。

## v0.6.2 — DSH 0.4 系列兼容

- 修复 DSH 0.4 Cordis 监听选项变更导致的手机批准和提问提醒遗漏，原生批准和回答流程不变。
- 安装兼容声明允许至 0.4.x（含预览版与后续补丁版），不增加旧版下限；0.5.x 尚未纳入支持。
- DSH 0.3.0-rc.4、0.3.0-rc.5、0.4.0-alpha.1 已用本地合成手机浏览器验证配对、重启、会话收发及批准提示。

Preserves the approval and question notification order on DSH 0.4 without changing the host decision flow. The installation requirement accepts 0.4.x (including prereleases and later patch releases) and retains earlier-version installation eligibility. DSH 0.5.x and later are not yet supported. Tested hosts: 0.3.0-rc.4, 0.3.0-rc.5 and 0.4.0-alpha.1.

## [v0.6.1](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.6.1) — 支持从子路径打开 DSH（2026-12-19）

- 电脑上从带路径的反向代理打开 DSH 时（比如 NAS 的 `/app/Harness/dsh/`），手机端的设置页和顶栏按钮能正常读到状态。
- 手机扫码配对和访问方式不变。

When DSH on your computer is opened behind a reverse proxy with a path prefix (for example `/app/Harness/dsh/` on a NAS), the settings page and header button now load their status. Phone pairing and access are unchanged.

## [v0.6.0](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.6.0) — 零依赖原生浏览器推送、iOS 主屏交接码与旗舰双端界面改版（2026-12-08）

- **零依赖原生浏览器 Web Push**：基于 Node 24+ 原生 `node:crypto` 实现 VAPID ES256（RFC 8292）与 `aes128gcm` 内容加密（RFC 8291），iPhone 主屏 PWA / Android Chrome / 桌面浏览器无需 Bark 或飞书即可直收任务完成、出错、等批准、等回答的系统通知；独立 `/__dshm/` 作用域 Service Worker（不监听 `fetch`、不建缓存，与 DSH 官方隔离），新增同作用域 `/__dshm/go?s=` 跳转路由保障 iOS 主屏冷启动点通知直达对应会话；仅放行 Apple / FCM / Mozilla / WNS 四家官方推送域名防 SSRF，与现有 8 家 Webhook 推送共用开关与独立额度并存。
- **iOS 主屏 6 位一次性交接码**：解决 iPhone 添加到主屏幕后 Cookie 不继承 Safari 导致的配对卡死——Safari 标签页可生成 2 分钟有效的 6 位数字交接码，主屏独立窗口粘贴即可配对（错 5 次自动作废，严格限定同通道同域名）。
- **旗舰级设置页、配对页与手机端体验**：
  - 桌面设置页重构为四张卡片（状态总览 + 200px 倒计时环二维码、双通道通知中心、带推送徽标的已配对设备卡、默认折叠的连接与防休眠），同步升级 320px 会话顶栏弹窗，修复旧版 `--dsw-alias-border-l` 边框缺失并满足浅色 4.5:1 无障碍对比度与单选键盘导航。
  - 手机配对页全新视觉与状态机（5xx 保留配对码一键重试、按环境折叠排查、配对成功引导开通知）；手机端新增两张管理卡（本机推送开关 / 测试 / iOS 三步加主屏引导）与顶部安全区 Shadow DOM 断线重连小胶囊，严守不碰 DSH 原生抽屉与输入框的边界。

v0.6.0 introduces zero-dependency native browser Web Push (pure Node `node:crypto` VAPID ES256 + RFC 8291 `aes128gcm`, isolated `/__dshm/` Service Worker with zero `fetch` interception or caching, `/__dshm/go` session deep-linking for iOS PWA cold starts, strict 4-provider SSRF allowlist, coexisting with all 8 webhook providers), a 6-digit one-time iOS Home Screen handoff code, and a flagship UI redesign across the desktop 4-card settings page, 320px header popover, phone pairing page, mobile status pill, and dual-card phone panel.

安装 / 更新：DSH 0.2.2 起在「插件」页点开它，点「更新到 …」；更老的 DSH 先卸载，再按包名添加一次（新版发布大约一天后才装得到）。包名 `@orderg-x/dsh-mobile`。

## [v0.5.0](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.5.0) — 兼容 DSH 0.2.3、跑任务防休眠、固定域名通道、点通知直达会话（2026-12-04）

- **兼容 DSH 0.2.3+ 与 0.2.2**：同时支持新版 `connection.authentication` / owner Peer 认证、Cordis 4.2 卸载清理，以及旧版启动口令换 Cookie。
- **跑任务时防休眠**：默认在有主任务运行时防止电脑空闲休眠（macOS `caffeinate` / Linux `systemd-inhibit` / Windows `SetThreadExecutionState`，零新增依赖；合盖仍会休眠），可在设置页切「跑任务时 / 一直保持 / 关闭」。
- **固定域名与自有反代通道**：设置页新增折叠式「外网通道」，保留默认的 Cloudflare 免费临时隧道，也支持 **Cloudflare 固定域名（Named Tunnel）**、**自有 HTTPS 网址（Tailscale / Caddy / 反代）** 和 **仅同一 Wi-Fi**，电脑重启不用再重扫。
- **通知直达会话与推送修复**：点手机通知直接跳到对应会话（已配对手机从外部网页点通知也能自动直进）；修复手动取消超 30 秒任务误报「完成」和推送失败扣额度的问题。
- **设置页瘦身与手机端独立卡片**：支持给已配对手机改名；手机上打开「手机端」页显示当前连接状态、重新连接和二次确认退出登录；顶栏收起状态改用轻量摘要轮询。
- **网关与隧道安全加固**：严格校验和规范化内部路由隔离、切回仅 Wi-Fi 立即拦截并断开外网连接、固定端口冲突时暂停命名隧道防暴露本机其他服务、撤销先踢下线再写盘、修复 WS 握手与 SSE 背压及断网误重建快速隧道。

v0.5.0 brings full DSH 0.2.3+ compatibility alongside 0.2.2, built-in cross-platform idle keep-awake while tasks run (macOS / Linux / Windows, zero runtime dependencies), optional fixed-domain access (Cloudflare Named Tunnel or your own HTTPS reverse proxy such as Tailscale Serve / Caddy), notification deep-linking straight to the target session, inline device renaming, a dedicated phone-side connection/sign-out card, and comprehensive gateway & tunnel security hardening.

安装 / 更新：DSH 0.2.2 起在「插件」页点开它，点「更新到 …」；更老的 DSH 先卸载，再按包名添加一次（新版发布大约一天后才装得到）。包名 `@orderg-x/dsh-mobile`。

## [v0.4.6](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.4.6) — 桌面图标能换成自己的图；默认图标换了新样子（2026-11-08）

- 能换桌面图标了：把一张 PNG 存成电脑上的 `~/.dsh/dsh-mobile/icon.png`，「添加到主屏幕」就用它（issue #2）。不用重启 DSH，插件升级也不会丢。建议 1024×1024、不透明，不超过 2 MB。
- 默认图标换了新样子：手机里有几条对话气泡，配对页的图标也一起换了。
- 图标地址带上版本号，换了图不会再拿到缓存里的旧图。iPhone 已经加到桌面的图标，要删掉再加一次才会变。

You can now use your own home screen icon: save a PNG on the computer as `~/.dsh/dsh-mobile/icon.png` (issue #2). No restart needed, and plugin updates leave it alone; 1024×1024, opaque, up to 2 MB. The default icon got a refresh (a phone with chat bubbles), and icon URLs are now versioned so a changed icon isn't served from cache. On iPhone, remove and re-add the home screen icon to pick up a new one.

安装 / 更新：DSH 0.2.2 起在「插件」页点开它，点「更新到 …」；更老的 DSH 先卸载，再按包名添加一次（新版发布大约一天后才装得到）。包名 `@orderg-x/dsh-mobile`。

## [v0.4.5](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.4.5) — 修 DSH 0.2.2 手机竖屏侧栏发灰、点不动（2026-11-08）

- DSH 0.2.2 起手机竖屏自带侧栏抽屉，手机端插件原来的排版叠在上面，侧栏被压在遮罩下面，点什么都没反应（issue #1）。现在有原生抽屉时插件不再插手；老版本 DSH 照旧。
- 顺带修了点会话后侧栏收起又弹回来的问题。

On DSH 0.2.2+ in portrait on a phone, the sidebar was greyed out and unclickable because the plugin's own mobile layout sat under DSH's new native drawer mask (issue #1). The plugin now leaves the native drawer alone; older DSH keeps the old layout.

安装 / 更新：DSH 0.2.2 起在「插件」页点开它，点「更新到 …」；更老的 DSH 先卸载，再按包名添加一次（新版发布大约一天后才装得到）。包名 `@orderg-x/dsh-mobile`。

## [v0.4.4](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.4.4) — DSH 插件页的详情能看到图了（2026-11-06）

- DSH 0.2.2 起，「插件」页点开插件能看详细介绍。以前这里一张图都不显示，现在介绍图、演示动画、原理图都能看到。
- 英文界面看英文介绍和英文演示动画。
- 说明里写明 macOS、Windows、Linux 都能用（每天自动实测），也写上新版 DSH 怎么更新。
- 代码没有改动，已经装好的不用急着更新。

The plugin detail page in DSH 0.2.2+ now shows the images (hero, demo animation, how-it-works diagram); before, none of them appeared. With DSH in English you get the English README and demo. The README now says it works on macOS, Windows and Linux, and explains updating with the Update button on DSH 0.2.2+. No code changes.

安装 / 更新：DSH 0.2.2 起在「插件」页点开它，点「更新到 …」；更老的 DSH 先卸载，再按包名添加一次（新版发布大约一天后才装得到）。包名 `@orderg-x/dsh-mobile`。

## [v0.4.3](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.4.3) — npm 页带上「怎么更新」（2026-10-31）

- 说明里写上怎么更新：「插件」页卸载后再添加。DSH 用 pnpm 安装插件，而 pnpm 默认不装刚发布的版本，所以新版大约发布一天后，按包名才能装到；急的话填发布包地址。
- 代码没有改动，已经装好的不用更新。

The README now explains updating: uninstall on the Plugins page and add it again. A new version can be installed by package name about a day after release, because the pnpm that DSH uses skips brand-new versions by default. No code changes.

## [v0.4.2](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.4.2) — 安装说明更新（2026-10-31）

- 安装改成：DSH「插件」页 →「添加插件」，填 `@orderg-x/dsh-mobile`。新版 DSH 的 `dsh plugin add` 要带 `--profile`，桌面版的 profile 又不让命令行装，以前 README 里的写法照着做会报错。
- 按包名装时，DSH 连不上 npm 官方源会自动改用国内镜像（npmmirror），不用连 GitHub。
- 代码没有改动，已经装好的不用更新。

Install instructions now say: DSH Plugins page → Add plugin → enter `@orderg-x/dsh-mobile`. The old `dsh plugin add` line fails on current DSH (it needs `--profile`, and the desktop profile is app-managed). By package name, DSH falls back to the npmmirror mirror when npm is unreachable. No code changes.

## [v0.4.1](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.4.1) — 推送跟着设置页语言；手机上对话区不再被切掉（2026-10-26）

- **推送语言**：跟着「手机端」设置页的语言走。以前跟着 DSH 后台，中文界面也可能收到英文通知。
- **手机排版**：手机上开关一次右侧栏后，对话区不再被切掉半边。
- **扫码提示**：没配对时的提示补上了入口：在电脑上点会话顶部的手机图标，就能看到二维码。
- 每日自动测试更稳（只改了测试脚本）。

Push notifications now follow the language of the Mobile settings page; the chat no longer gets cut off on phones after toggling the right panel; the pairing hint mentions the phone icon at the top of a session.

更新：`dsh plugin add @orderg-x/dsh-mobile`

## [v0.4.0](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.4.0) — 跑完、要批准时推到手机；手机上排版更顺手（2026-10-26）

- **推送到手机**：在「手机端」页填一个地址（Bark、ntfy、Server酱、飞书 / 企业微信 / 钉钉群机器人、Telegram，或任意 Webhook），任务跑完（30 秒以上的）、出错停下、等你批准或回答时，手机响一下，点通知直接打开 DSH。通知里只有会话标题和状态，不带对话内容。推送不替你做决定，批准照常在 DSH 里点。
- **手机排版**：左右两栏改成盖在页面上，点外面或点开会话就收起，中间的对话区占满屏幕；iPhone 上点输入框不再自动放大。
- **添加到主屏幕**：带了图标，从桌面打开全屏、没有地址栏。

Push notifications (Bark, ntfy, ServerChan, Feishu / WeCom / DingTalk bots, Telegram or any webhook) when a task finishes or waits for your approval; a phone-friendly layout with slide-over side panels; Add to Home Screen with a proper icon.

更新：`dsh plugin add @orderg-x/dsh-mobile`

## [v0.3.0](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.3.0) — · 包名改为 @orderg-x/dsh-mobile（2026-10-23）

包名改成 `@orderg-x/dsh-mobile`，现在可以从 npm 安装，以后插件市场也能提示更新（npm 上的 `dsh-mobile` 是别人的包）。功能没变。

**从 0.2.x 升级**：装上新版后，到 DSH「插件」页把旧的「dsh-mobile」移除，再重启 DSH。旧版还在时新版不会启动，只提示你移除旧版。设置都会保留；外网地址会换一个，手机重扫一次就好。

The package is now `@orderg-x/dsh-mobile` on npm (`dsh-mobile` on npm is someone else's package). Nothing else changed. Upgrading from 0.2.x: install it, remove the old "dsh-mobile" on the Plugins page and restart DSH. Settings are kept; the internet address changes once, so scan the QR code again on the phone.

### 安装 / 升级
```sh
dsh plugin add @orderg-x/dsh-mobile
```
也可以装发布包：`dsh plugin add https://github.com/OrderG-X/dsh-mobile/releases/latest/download/dsh-mobile.tgz`。装完重启 DSH。

## [v0.2.1](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.2.1) — · 配对和隧道的安全修复（2026-10-21）

安全修复，建议升级。

- **配对更严**：已经配上的手机拿不到配对码，偷偷再配一台不行了；移除设备时换新码，并断开它的连接。
- **Wi-Fi 里配的手机只在 Wi-Fi 用**：同一 Wi-Fi 下配对的凭证，拿到外网地址上用不了，被人抓到也没用。之前配的设备按配对时的地址自动归类。
- **隧道**：停用或卸载插件时关掉外网隧道；停隧道前核对是不是自己起的那个；下载 cloudflared 出错不会卡住，也不会让 DSH 退出。
- **更稳**：开关来回点不会出现「显示已关、其实还开着」；DSH 刚启动时手机不会一直进不去；大页面原样透传。

Security fixes — please update. A paired phone can no longer read the pairing code; removing a device rotates the code and drops its connection. Credentials paired on Wi-Fi do not work through the outside tunnel. The tunnel stops when the plugin is disabled or removed.

### 安装 / 升级
```sh
dsh plugin add https://github.com/OrderG-X/dsh-mobile/releases/latest/download/dsh-mobile.tgz
```
装完重启 DSH。

## [v0.2.0](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.2.0) — · 一个二维码，外网也能扫（2026-10-20）

一个二维码，在家连 Wi-Fi、出门用流量都能扫；DSH 重启后不用重扫。

### 新功能
- **一个二维码走天下**：打开「允许手机访问」就自动备好外网（Cloudflare 免费隧道，不用注册，第一次自动下载 cloudflared）。准备好之前先给同一 Wi-Fi 能扫的码，好了自动换成流量也能扫的
- **地址不变，不用重扫**：DSH 退出时隧道留在后台，下次打开接着用同一个地址，手机直接打开就行；关掉「允许手机访问」就停掉它
- **会话顶栏手机按钮**：点开就是开关、二维码、连接状态；手机连着时亮绿点
- **复制链接**：扫不了码时复制链接发到手机上打开（10 分钟内有效、只能用一次）
- 设备列表显示哪台手机在线

### 安装 / 升级
```sh
dsh plugin add https://github.com/OrderG-X/dsh-mobile/releases/latest/download/dsh-mobile.tgz
```
装完重启 DSH。电脑重启后外网地址会换，手机重扫一次即可。

---

One QR code for Wi-Fi and mobile data, and no rescanning after DSH restarts.

- Turning on phone access sets up a free Cloudflare tunnel automatically (cloudflared is downloaded the first time); a same-Wi-Fi code shows until it is ready, then swaps itself
- The outside address survives DSH restarts: the tunnel keeps running when DSH quits and is picked up next time; turning phone access off stops it
- New phone button in the session header with the QR code, connection status and a green dot while a phone is connected
- "Copy link" for when you cannot scan (valid 10 minutes, works once)
- The device list shows which phone is online

## [v0.1.0](https://github.com/OrderG-X/dsh-mobile/releases/tag/v0.1.0)（2026-10-19）

第一个公开版本。电脑上 DSH 的插件页亮出二维码，手机相机一扫，手机浏览器里就是电脑上的 DSH：同一批会话、实时同步。人走开了任务还在跑，在手机上接着看、回消息、点批准。

### 能做什么
- **同一个 Wi-Fi**：手机直连电脑，打开就能用
- **出门在外**：一键开 Cloudflare 免费隧道（不用注册），流量也能连；第一次点一下自动下载 cloudflared
- **扫码配对**：二维码只能用一次、10 分钟过期；每台手机一张凭证，随时移除，移除后立刻断开
- **不用装 App**：手机上就是 DSH 官方网页界面，会话、审批、设置和电脑上一样
- 空闲连接自动保活，隧道和运营商不会悄悄断掉

### 安装
```sh
dsh plugin add https://github.com/OrderG-X/dsh-mobile/releases/latest/download/dsh-mobile.tgz
```
装完重启 DSH。DSH「插件」页里显示为「手机端」，打开「允许手机访问」就出二维码。

---

First public release. DSH shows a QR code on its Plugins page; scan it with your phone and your phone browser opens the same DSH, live. Same Wi-Fi works out of the box; turn on a free Cloudflare tunnel to use it anywhere. One-time QR pairing, per-phone access you can revoke at any time. Tested with DSH desktop on macOS.
