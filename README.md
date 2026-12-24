<div align="center">

![dsh-mobile — 手机端：手机扫码，在手机浏览器里看电脑上的 DSH 任务](assets/hero.svg)

<p>
  <a href="https://github.com/OrderG-X/dsh-mobile/releases"><img src="https://img.shields.io/github/v/release/OrderG-X/dsh-mobile?label=release&color=4D6BFE" alt="release" /></a>
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT" />
  <a href="https://github.com/awesome-dsh-plugin/awesome-dsh-plugin"><img src="https://img.shields.io/badge/DSH-plugin-4D6BFE" alt="DSH plugin" /></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-000000" alt="macOS | Windows | Linux" />
  <img src="https://img.shields.io/badge/不用装%20App-不用注册-3fb950" alt="不用装 App，不用注册" />
</p>

<p>
  <a href="README.md"><b>简体中文</b></a> ·
  <a href="README.en.md">English</a>
</p>

**电脑上的 DSH 跑着任务，人出门了？手机扫一下，接着看、接着发消息。**

</div>

> **一句话**：DeepSeek Harness（DSH）插件，在手机浏览器里用电脑上的 DSH：扫码后看任务进度、回消息、点批准。走免费的 Cloudflare 隧道，在外面用流量也能连，不用装 App。
>
> **什么时候用**：「出门了想在手机上看任务」「人不在电脑前也想回消息、点批准」。
>
> **安装**：DSH「插件」页 →「添加插件」，填 `@orderg-x/dsh-mobile`（npm 包，连不上 npm 会自动换国内镜像），重启 DSH。macOS、Windows、Linux 都能用。

<p align="center">

![电脑上打开手机访问，手机扫码，手机上发消息，两边实时同步](assets/demo.gif)

</p>
<p align="center"><sub>演示动画，内容是示例数据。</sub></p>

## 有什么好

| | |
|---|---|
| 📱 **扫一下就能用** | 不用装 App、不用注册账号。手机相机扫码，手机浏览器里就是电脑上那个 DSH。 |
| 🔄 **同一批会话，实时同步** | 手机上发的消息，电脑上同时出现；模型干到哪，手机上实时看得到。 |
| 🌍 **在哪都能连** | 默认走 Cloudflare 免费隧道（HTTPS），打开开关就自动准备好；也支持在「外网通道」里换用 Cloudflare 固定域名或自有 HTTPS 网址，电脑重启也不用重扫。 |
| 🔔 **免装 App 原生推送** | 手机上点一下开启浏览器原生系统通知（支持 iPhone 主屏 / Android Chrome / 桌面浏览器），也可叠加 Bark / ntfy / Server酱 / 群机器人，点通知直达对应会话。 |
| ☕ **跑任务时防休眠** | 默认在有任务跑着的时候阻止电脑空闲休眠（macOS / Windows / Linux 均支持），出门不容易断连；合上笔记本盖子仍会休眠。 |
| 🔐 **只认你配过的手机** | 二维码只能用一次、10 分钟过期；每台手机一张凭证，可改名、随时移除，手机上也能主动退出登录。 |

## 安装

在 DSH「插件」页点「添加插件」，填包名：

```
@orderg-x/dsh-mobile
```

这是 npm 包：按包名装时，DSH 连不上 npm 官方源会自动改用国内镜像（npmmirror），不经过 GitHub。也可以填发布包地址 `https://github.com/OrderG-X/dsh-mobile/releases/latest/download/dsh-mobile.tgz`，那样要能连上 GitHub。

装完**重启 DSH**。DSH「插件」页里显示为「手机端」。

**DSH 版本兼容性**：安装声明允许 0.3.x 和 0.4.x（包括同系列 alpha、rc 与正式补丁版），同时保留此前旧版的安装资格，不设新的版本下限。macOS / Windows 已用 0.3.0-rc.4、0.3.0-rc.5、0.4.0-alpha.1 实测手机浏览器配对、宿主重启、收发消息与批准通知；这些是实际测试版本。以后同系列的新版本无需因为版本号申请豁免，但仍需通过回归测试才确认实际兼容。0.5.x 及以后不在本次支持范围内。


**更新**：DSH 0.2.2 起，在「插件」页点开它，点「更新到 …」；更老的 DSH 先卸载，再按上面添加一次。新版发布后大约一天才装得到（DSH 装插件用的 pnpm 默认不装刚发布的版本）；急的话卸载后填发布包地址，不过这样装的以后不能点更新。

> **从 0.2.x 升级**：0.3.0 起包名改成 `@orderg-x/dsh-mobile`（npm 上的 `dsh-mobile` 是别人的包）。装上新版后，到「插件」页把旧的「dsh-mobile」移除，再重启 DSH。旧版还在时新版不会启动，只提示你移除旧版。设置都会保留；外网地址会换一个，手机重扫一次就好。

## 怎么用

1. **电脑上**：点会话顶栏的手机按钮（或 DSH →「插件」→「手机端」），打开「允许手机访问」。
2. **手机上**：用相机扫出现的二维码，在家在外都能用。
3. **以后**：直接在手机上打开那个地址就行，建议「添加到主屏幕」（见常见问题）。DSH 重启后地址不变，不用重扫。
4. **想让手机响**：填一个推送地址，见下面的「手机推送」。

手机连着时，顶栏的手机按钮会亮绿点。扫不了码就点「复制链接」，发到手机上打开（10 分钟内有效、只能用一次）。

## 手机推送（原生推送 + 第三方可选）

不想一直盯着手机？现在支持**浏览器原生推送（推荐，免装第三方 App）**和 **8 家第三方推送**，两者可以单独用也可以同时开：

- **浏览器原生推送**：手机经外网（HTTPS）配对后，配对成功页或手机端「插件 → 手机端」里点一下即可开启（iPhone 需先点 Safari 底部分享 →「添加到主屏幕」，主屏独立打开时支持用 Safari 生成的 **6 位交接码**直接连接；长期使用建议配固定域名）。
- **第三方推送**：在电脑端「通知」卡里贴一个 Bark / ntfy / Server酱 / 群机器人 / Telegram / Webhook 地址即可。

DSH 会在这两种时候推一条（通知只含会话标题和状态，不带对话内容；点通知直达对应会话）：

- **任务跑完**（跑了 30 秒以上的才推，来回几句和手动取消的不打扰；出错停下也推）
- **等你批准 / 等你回答**（推完照常在 DSH 里弹卡片，推送不替你做决定）

填完点「发一条试试」，手机响了就好了。两种通知可以分别关。通知里只有会话标题和状态，不带对话内容；点通知会直接打开对应会话。

| 用什么 | 怎么拿地址 |
|---|---|
| **Bark**（iPhone） | App Store 装 Bark，打开就有一行 `https://api.day.app/…`，整行复制过来 |
| **ntfy**（安卓 / iPhone） | 装 ntfy，订阅一个别人猜不到的主题名，填 `https://ntfy.sh/你的主题名` |
| **Server酱**（微信） | 在 sct.ftqq.com 用微信登录，复制 SendKey（`SCT…` 开头）填进来 |
| **飞书 / 企业微信 / 钉钉** | 在群里加一个「自定义机器人」，复制它的 Webhook 地址 |
| **Telegram** | `https://api.telegram.org/bot<机器人 token>/sendMessage?chat_id=<你的 chat id>` |

别的地址按通用 Webhook 处理：POST 一个 JSON（`title`、`body`、`url`）。

> 第一次打开外网时会自动下载 Cloudflare 的官方程序 cloudflared（约 20 MB），大约半分钟。这期间先显示一个临时的码，好了自动换掉。

## 原理

<p align="center">

![手机经 Cloudflare 隧道连到电脑上的手机端网关，网关验过配对再转给 DSH 网页端](assets/how-it-works.svg)

</p>

插件在 DSH 里起一个小网关（默认端口 18765），把手机的请求转给本机的 DSH 网页端。手机上跑的就是 DSH 官方网页界面，会话、设置都和电脑上一样。

<details>
<summary><b>技术细节</b></summary>

- DSH 桌面版的网页端要登录：兼容 DSH 0.2.2（用启动口令换登录 Cookie）和 DSH 0.2.3+（注册插件自己的认证提供者与 owner Peer），电脑端凭证不会发到手机上。
- 手机自己的凭证由网关发（HttpOnly、SameSite=Strict），盘上只存哈希。凭证只在配对时走的那条路上有效：Wi-Fi（明文）配的拿到外网隧道上用不了。
- 「手机端」的设置（开关、二维码、外网通道、已配对的手机）只能在电脑上的 DSH 里管理，手机上读不到配对码；手机上打开「手机端」页只显示当前手机连接状态、重新连接和退出按钮。
- 局域网是明文 HTTP，浏览器少了一些「安全上下文」才有的接口，网关会给页面补上 DSH 需要的那个。
- 长连接空闲时，网关往手机方向发保活包，免得被隧道或运营商当成死连接掐断。
- 外网默认用 `cloudflared tunnel --url`（trycloudflare.com 快速隧道）；也可切换为 Cloudflare 命名隧道（通过 0600 临时 token 文件启动，退出即清理）或自有 HTTPS 反代（如 Tailscale Serve / Caddy），门禁照旧是网关的配对。
- 快速隧道模式下，DSH 退出时隧道程序留在后台（几乎不占资源），下次打开 DSH 接着用；关掉「允许手机访问」就会停掉它。命名隧道模式随 DSH 退出一并停止。
- 防休眠只调系统自带机制（macOS `caffeinate`、Linux `systemd-inhibit`、Windows `SetThreadExecutionState`），不引入额外依赖。

</details>

## 安全

扫过码的手机能让 DSH 在这台电脑上干活，跟你坐在电脑前一样。所以：

| 情况 | 怎么做 |
|---|---|
| 二维码 | 只用自己的手机扫，别发给别人、别截图到群里 |
| 手机丢了 | 在「已配对的手机」里移除它，立刻断开 |
| 公共 Wi-Fi | 局域网模式是明文 HTTP，别用；用外网（HTTPS） |
| 不用的时候 | 关掉「允许手机访问」，网关就不再监听 |

数据都在 `~/.dsh/dsh-mobile/`：`state.json`（开关与通道设置，0600）、`devices.json`（已配对的手机，0600）、`vapid.json`（原生推送签名密钥，0600）、`push-subs.json`（原生推送订阅，0600）、`mobile.log`、`tunnel.json` 和 `cloudflared.log`（外网隧道）、`bin/cloudflared`（下载的话）。

## 常见问题

<details>
<summary><b>要装 App 吗？</b></summary>

不用装。用手机相机扫码，在手机浏览器里打开就是。

</details>

<details>
<summary><b>换了地方 / 电脑重启了，要重新扫吗？</b></summary>

DSH 重启不用。免费临时隧道在电脑重启、关掉「允许手机访问」、停用或卸载插件后地址会换，需要重扫一次。如果希望地址永远不变，在设置页展开「外网通道」换成 **Cloudflare 固定域名** 或 **自有 HTTPS 网址** 即可（按设置页显示的本机转发目标 `http://127.0.0.1:<端口>` 指向网关，自有反代需保留原 `Host` 并透传 `X-Forwarded-Proto: https`）。

</details>

<details>
<summary><b>在中国大陆用流量快吗？</b></summary>

够用。Cloudflare 的免费线路在大陆没有节点，请求会先绕到国外再回来，所以第一次打开要等一两秒；之后看任务、发消息都顺。信号差的时候会明显变慢。

</details>

<details>
<summary><b>别人捡到我的二维码能连吗？</b></summary>

二维码只能用一次、10 分钟过期。已经被你扫过的码再扫就失效。真被别人先扫了，在「已配对的手机」里能看到，移除就行。

</details>

<details>
<summary><b>能像 App 一样从桌面打开吗？</b></summary>

能。iPhone 用 Safari 打开那个地址，点「分享」→「添加到主屏幕」；安卓用 Chrome 打开，菜单里点「添加到主屏幕」或「安装应用」。之后从桌面图标打开，全屏、没有地址栏。

</details>

<details>
<summary><b>桌面图标能换成自己的图吗？</b></summary>

能。把一张 PNG 存成电脑上的 `~/.dsh/dsh-mobile/icon.png`（Windows 是 `%USERPROFILE%\.dsh\dsh-mobile\icon.png`；设过 `DSH_HOME` 的话在它下面的 `dsh-mobile` 里），不用重启 DSH。

- 建议 1024×1024、不透明，iPhone 会把透明的地方填成黑色。文件不超过 2 MB。
- 手机上已经加过的图标不会自己变：iPhone 只在「添加到主屏幕」那一刻取图标，要先删掉桌面图标再加一次。
- 删掉这个文件就回到默认图标。插件升级不会动这个文件。

</details>

<details>
<summary><b>电脑睡着了还能连吗？</b></summary>

不能。电脑真的进入睡眠或 DSH 关着时连不上。插件默认开启「跑任务时防止电脑休眠」（也可以在设置页切到「一直保持」），能防止电脑空闲自动休眠，但合上笔记本盖子仍会休眠。

</details>

## 限制

- 手机上的界面就是 DSH 网页版：左右两栏改成了盖在上面、点外面收起，别的地方没有重新排版。
- 外网用的是 Cloudflare 免费快速隧道，没有可用性保证。
- macOS、Windows、Linux 每天都有自动实测（装 DSH → 扫码配对 → 自动下载 cloudflared 开隧道 → 重启后地址不变）；平时主要在 macOS 桌面版上用。

## 开发

```sh
npm test   # 网关、配对、长连接、保活的脚本测试
```

## 反馈

遇到问题或想要新功能，[提一个 issue](https://github.com/OrderG-X/dsh-mobile/issues/new/choose)。报问题时写上 DSH 版本和插件版本，修起来最快。

## License

MIT
