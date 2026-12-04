/**
 * dsh-mobile 的网页端：DSH「插件」页里的「手机端」设置页、会话顶栏的手机按钮，
 * 以及手机上的「这台手机」连接卡和通知直达会话跳转。
 *
 * 桌面设置页四块：
 *   1 总开关 + 二维码（通道标签、在线状态、复制链接 / 换一个 / 重试、端口变更提醒）
 *   2 防止电脑休眠（跑任务时 / 一直保持 / 关闭）
 *   3 高级：外网通道（免费临时隧道 / Cloudflare 固定域名 / 自有 HTTPS 网址 / 仅同一 Wi-Fi，默认折叠）
 *   4 已配对的手机（改名、移除）+ 推送到手机
 *
 * 数据走插件挂在 DSH webServer 上的路由（lib/index.js 的 panelHandler）：
 *   GET  /dsh-mobile/panel            全量（带二维码）
 *   GET  /dsh-mobile/panel?summary=1  收起时用（不带二维码，省流量）
 *   POST /dsh-mobile/panel { action } enable / tunnelConfig / wake / newCode / download / rename / remove / removeAll / push / pushTest
 * 手机上走网关：GET /__dshm/me、POST /__dshm/logout；通知带来的 #dshm-session=<id> 交给官方界面切会话。
 *
 * 跟 dsh-chrome-bridge 一样走官方客户端插件机制：注册到 plugins.bundle.config / plugins.row.config；
 * 顶栏按钮注册到 conversation.session.header.utilities。
 */
window.__ModuleLoader__.load({
  id: '@orderg-x/dsh-mobile',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const opt = (id) => { try { return require(id) } catch (_) { return null } }
    const React = opt('react')
    if (!React) {
      exports.apply = () => {}
      exports.inject = ['slots', 'locale']
      return module.exports
    }
    const UI = opt('@deepseek-ai/dsh-client-ui-primitives') || {}
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React
    const ReactDOM = opt('react-dom')

    const PKG = '@orderg-x/dsh-mobile'
    const ROW = 'orderg-x-mobile'
    const NS = '@orderg-x/dsh-mobile'
    const ROUTE = '/dsh-mobile/panel'
    const REPO = 'https://github.com/OrderG-X/dsh-mobile'
    const MODES = ['quick', 'named', 'custom', 'lan']
    const TARGET_KEY = 'dshm.targetSession'

    const zh = {
      lang: 'zh',
      checking: '正在检查…',
      enable: '允许手机访问',
      enableHint: '手机扫码，就能在手机浏览器里用这台电脑上的 DSH。',
      summaryOff: '未开启：打开后手机扫码就能用',
      summaryOn: '已开启 · %n 台手机',
      summaryOnNone: '已开启，还没有手机配对',
      scan: '用手机相机扫码',
      scanHint: '只能用一次，还剩 %m 分钟。',
      anywhere: 'Wi-Fi 和流量',
      tagLan: '仅同一 Wi-Fi',
      tagNamed: '固定域名',
      tagCustom: '自有网址',
      preparing: '外网准备中',
      lanHint: '手机要和这台电脑连同一个 Wi-Fi。',
      prepDownload: '正在下载 cloudflared（%p）…',
      prepStart: '正在连接外网…',
      prepFailed: 'cloudflared 没下载成功：%e',
      tunnelError: '外网没连上：%e，会自动重试',
      tunnelMissing: '没找到 cloudflared，点重试重新下载',
      unsupported: '这台电脑的系统没有现成的 cloudflared，只能同一 Wi-Fi 用。',
      noLan: '没检测到局域网；外网准备好就会出现二维码。',
      starting: '正在打开…',
      newCode: '换一个',
      retry: '重试',
      copy: '复制链接',
      copied: '已复制，10 分钟内在手机上打开，只能用一次。',
      phoneOnline: '手机已连接：%s',
      phoneWaiting: '等待手机扫码',
      phonePaired: '已配对 %n 台，手机上打开页面就会连上',
      online: '在线',
      manage: '管理手机：插件 → 手机端',
      devices: '已配对的手机',
      noDevices: '还没有手机配对。',
      viaLan: 'Wi-Fi',
      viaTunnel: '外网',
      viaLocal: '本机',
      justNow: '刚刚在用',
      minutesAgo: '%n 分钟前',
      hoursAgo: '%n 小时前',
      daysAgo: '%n 天前',
      remove: '移除',
      removeAll: '全部移除',
      removed: '已移除，那台手机马上断开',
      rename: '改名',
      renamed: '已改名',
      namePlaceholder: '这台手机的名字',
      cancel: '取消',
      save: '保存',
      saved: '已保存',
      wakeTitle: '防止电脑休眠',
      wakeSub: '仅防空闲休眠，合盖仍会休眠',
      wakeRunning: '跑任务时（默认）',
      wakeAlways: '一直保持',
      wakeOff: '关闭',
      wakeActive: '生效中',
      advTitle: '外网通道',
      advMode: '外网方式：%m',
      modeQuick: '免费临时隧道',
      modeQuickHint: '零配置，电脑重启会换地址。',
      modeNamed: 'Cloudflare 固定域名',
      modeNamedHint: '地址固定，电脑重启也不用重扫。',
      modeCustom: '自有 HTTPS 网址',
      modeCustomHint: 'Tailscale / Caddy / 反代（需透传原 Host 和 X-Forwarded-Proto: https）。',
      modeLan: '仅同一 Wi-Fi',
      modeLanHint: '不走外网。',
      domainLabel: '域名',
      domainPlaceholder: 'https://dsh.example.com',
      tokenLabel: 'Tunnel Token',
      tokenPlaceholder: '粘贴 Cloudflare Tunnel Token',
      tokenSaved: '已保存（%s），留空不变',
      clearToken: '清除 Token',
      tokenCleared: 'Token 已清除',
      customLabel: '网址',
      customPlaceholder: 'https://你的网址',
      forwardTarget: '本机转发目标：%t',
      plugin: '插件 v%v',
      guide: '使用说明',
      failed: '操作没成功：%e',
      unreachable: '读不到插件状态，重启 DSH 后再试',
      oldCopy: '旧版「dsh-mobile」还装着，这个新版先不启动。到插件页把旧版移除，再重启 DSH 就好，设置都会保留。',
      oldCopyShort: '旧版还装着，请先移除旧版',
      push: '推送到手机',
      pushHint: '任务跑完或等你批准时，发一条通知到手机。',
      pushPlaceholder: '例如 https://api.day.app/你的key',
      pushTest: '发一条试试',
      pushSaveFirst: '先保存再试',
      pushSaved: '已保存',
      pushSent: '已发出，看看手机收到没有',
      pushDone: '任务跑完时（跑了 30 秒以上的）',
      pushApproval: '等你批准或回答时',
      pushLink: '点通知直接打开对应会话。',
      pushLastFail: '上次没发出去：%e',
      kind_bark: 'Bark',
      kind_serverchan: 'Server酱',
      kind_ntfy: 'ntfy',
      kind_feishu: '飞书机器人',
      kind_wecom: '企业微信机器人',
      kind_dingtalk: '钉钉机器人',
      kind_telegram: 'Telegram',
      kind_webhook: '通用 Webhook',
      headTip: '手机访问',
      phoneCardTitle: '这台手机',
      phoneConnected: '已连接',
      phoneSummary: '这台手机已连接',
      phoneReconnect: '重新连接',
      phoneLogout: '退出这台手机',
      phoneLogoutConfirm: '再点一次确认退出',
      phoneLeaving: '正在退出…',
      phoneLogoutFailed: '退出没成功，请重试',
      phoneLogoutNotSaved: '已退出当前连接，但电脑写盘失败，请回电脑端确认移除。',
      phoneFoot: '添加新手机、改外网通道或推送，请回电脑端操作。',
      meFailed: '读不到这台手机的连接信息',
    }
    const en = {
      lang: 'en',
      checking: 'Checking…',
      enable: 'Allow phone access',
      enableHint: 'Scan the code with your phone to use this computer\'s DSH in the phone browser.',
      summaryOff: 'Off: turn it on and scan with your phone',
      summaryOn: 'On · %n phone(s)',
      summaryOnNone: 'On, no phone paired yet',
      scan: 'Scan with your phone camera',
      scanHint: 'Works once, %m min left.',
      anywhere: 'Wi-Fi or mobile data',
      tagLan: 'Same Wi-Fi only',
      tagNamed: 'Fixed domain',
      tagCustom: 'Your own URL',
      preparing: 'Setting up outside access',
      lanHint: 'The phone must be on the same Wi-Fi as this computer.',
      prepDownload: 'Downloading cloudflared (%p)…',
      prepStart: 'Connecting…',
      prepFailed: 'Could not download cloudflared: %e',
      tunnelError: 'Outside access not connected: %e. Retrying.',
      tunnelMissing: 'cloudflared not found; retry to download it',
      unsupported: 'There is no cloudflared build for this system, so only the same Wi-Fi works.',
      noLan: 'No local network found; the code appears once outside access is ready.',
      starting: 'Starting…',
      newCode: 'New code',
      retry: 'Retry',
      copy: 'Copy link',
      copied: 'Copied. Open it on your phone within 10 minutes; it works once.',
      phoneOnline: 'Phone connected: %s',
      phoneWaiting: 'Waiting for a phone to scan',
      phonePaired: '%n phone(s) paired; they connect when the page is opened',
      online: 'Online',
      manage: 'Manage phones: Plugins → Mobile',
      devices: 'Paired phones',
      noDevices: 'No phone paired yet.',
      viaLan: 'Wi-Fi',
      viaTunnel: 'Anywhere',
      viaLocal: 'Local',
      justNow: 'Active now',
      minutesAgo: '%n min ago',
      hoursAgo: '%n h ago',
      daysAgo: '%n d ago',
      remove: 'Remove',
      removeAll: 'Remove all',
      removed: 'Removed; that phone is disconnected now',
      rename: 'Rename',
      renamed: 'Renamed',
      namePlaceholder: 'Name of this phone',
      cancel: 'Cancel',
      save: 'Save',
      saved: 'Saved',
      wakeTitle: 'Keep the computer awake',
      wakeSub: 'Only prevents idle sleep; closing the lid still sleeps',
      wakeRunning: 'While tasks run (default)',
      wakeAlways: 'Always',
      wakeOff: 'Off',
      wakeActive: 'Active',
      advTitle: 'Outside access',
      advMode: 'Mode: %m',
      modeQuick: 'Free temporary tunnel',
      modeQuickHint: 'No setup; the address changes when the computer restarts.',
      modeNamed: 'Cloudflare fixed domain',
      modeNamedHint: 'The address stays the same, so no rescanning after a restart.',
      modeCustom: 'Your own HTTPS URL',
      modeCustomHint: 'Tailscale / Caddy / reverse proxy (forward Host & X-Forwarded-Proto: https).',
      modeLan: 'Same Wi-Fi only',
      modeLanHint: 'No outside access.',
      domainLabel: 'Domain',
      domainPlaceholder: 'https://dsh.example.com',
      tokenLabel: 'Tunnel Token',
      tokenPlaceholder: 'Paste the Cloudflare Tunnel Token',
      tokenSaved: 'Saved (%s); leave empty to keep',
      clearToken: 'Clear token',
      tokenCleared: 'Token cleared',
      customLabel: 'URL',
      customPlaceholder: 'https://your-url',
      forwardTarget: 'Forward traffic to: %t',
      plugin: 'Plugin v%v',
      guide: 'Guide',
      failed: 'That did not work: %e',
      unreachable: 'Could not read the plugin status; restart DSH and try again',
      oldCopy: 'The old "dsh-mobile" package is still installed, so this new one stays off. Remove the old one on the Plugins page and restart DSH; your settings are kept.',
      oldCopyShort: 'Old version still installed; remove it first',
      push: 'Push to phone',
      pushHint: 'A notification goes to your phone when a task finishes or waits for you.',
      pushPlaceholder: 'e.g. https://ntfy.sh/your-topic',
      pushTest: 'Send a test',
      pushSaveFirst: 'Save before testing',
      pushSaved: 'Saved',
      pushSent: 'Sent — check your phone',
      pushDone: 'When a task finishes (ran 30 s or more)',
      pushApproval: 'When it waits for your approval or answer',
      pushLink: 'Tapping the notification opens that session.',
      pushLastFail: 'Last one was not delivered: %e',
      kind_bark: 'Bark',
      kind_serverchan: 'ServerChan',
      kind_ntfy: 'ntfy',
      kind_feishu: 'Feishu bot',
      kind_wecom: 'WeCom bot',
      kind_dingtalk: 'DingTalk bot',
      kind_telegram: 'Telegram',
      kind_webhook: 'Webhook',
      headTip: 'Phone access',
      phoneCardTitle: 'This phone',
      phoneConnected: 'Connected',
      phoneSummary: 'Connected on this phone',
      phoneReconnect: 'Reconnect',
      phoneLogout: 'Sign this phone out',
      phoneLogoutConfirm: 'Tap again to confirm',
      phoneLeaving: 'Signing out…',
      phoneLogoutFailed: 'Sign-out failed; try again',
      phoneLogoutNotSaved: 'Signed out here, but the computer could not save the change; remove this phone on your computer.',
      phoneFoot: 'To add a phone or change outside access and push, use DSH on the computer.',
      meFailed: 'Could not read this phone\'s connection',
    }

    const fmt = (s, vars) => String(s).replace(/%([a-z])/g, (m, k) => (vars && k in vars ? String(vars[k]) : m))
    // 手机上打开的页面（网关插的 boot.js 打的标记）：设置接口网关不给手机用，这里也就不去读
    const onPhone = () => typeof document !== 'undefined' && !!document.documentElement && document.documentElement.hasAttribute('data-dsh-mobile')

    const CSS = `
.dmb{display:grid;gap:12px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
.dmb-card{border:1px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l));background:var(--dsw-alias-settings-card-fill,transparent);border-radius:12px;overflow:hidden}
.dmb-row{display:flex;align-items:flex-start;gap:12px;padding:12px 14px}
.dmb-row+.dmb-row{border-top:1px solid var(--dsw-alias-border-l)}
.dmb-main{flex:1;min-width:0;display:grid;gap:2px}
.dmb-title{font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dmb-sub{color:var(--dsw-alias-label-secondary);font-size:12px}
.dmb-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;margin:0}
.dmb-chip{font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.dmb-chip[data-tone=ok]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#34c759) 16%,transparent);color:var(--dsw-alias-state-success-primary,#34c759)}
.dmb-chip[data-tone=wait]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#ff9f0a) 16%,transparent);color:var(--dsw-alias-state-warn-primary,#ff9f0a)}
.dmb-qrwrap{display:flex;gap:16px;align-items:center;flex-wrap:wrap}
.dmb-qr{width:176px;height:176px;flex:none;border-radius:12px;background:#fff;padding:6px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l)}
.dmb-qr svg{display:block;width:100%;height:100%}
.dmb-qrside{flex:1;min-width:180px;display:grid;gap:6px}
.dmb-url{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--dsw-alias-label-secondary);word-break:break-all;user-select:all}
.dmb-dev{display:flex;align-items:center;gap:10px;padding:8px 14px}
.dmb-dev+.dmb-dev{border-top:1px solid var(--dsw-alias-border-l)}
.dmb-dev .dmb-inrow{flex:1;min-width:0}
.dmb-tag{font-size:11px;font-weight:500;padding:0 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l);color:var(--dsw-alias-label-secondary)}
.dmb-note{font-size:12px;padding:8px 12px;border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#ff9f0a) 12%,transparent);color:var(--dsw-alias-label-primary)}
.dmb-note[data-tone=ok]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#34c759) 12%,transparent)}
.dmb-note[data-tone=err]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ff453a) 12%,transparent)}
.dmb-foot{display:flex;gap:10px;align-items:center;color:var(--dsw-alias-label-tertiary);font-size:12px}
.dmb-foot a{color:var(--dsw-alias-link);text-decoration:none}
.dmb-foot a:hover{text-decoration:underline}
.dmb-btn{font:inherit;font-size:12px;padding:4px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;white-space:nowrap}
.dmb-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dmb-btn:disabled{opacity:.45;cursor:default}
.dmb-switch{flex:none;margin-top:2px}
.dmb-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary)}
.dmb-dot[data-s=on]{background:var(--dsw-alias-state-success-primary,#34c759)}
.dmb-dot[data-s=wait]{background:var(--dsw-alias-state-warn-primary,#ff9f0a)}
.dmb-live{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dmb-btns{display:flex;gap:8px;flex-wrap:wrap}
.dmb-head{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;position:relative;padding:0}
.dmb-head:hover,.dmb-head[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary)}
.dmb-head svg{width:16px;height:16px}
.dmb-head[data-s]::after{content:"";position:absolute;right:5px;top:5px;width:6px;height:6px;border-radius:50%;box-shadow:0 0 0 1.5px var(--dsw-alias-bg-base,transparent)}
.dmb-head[data-s=on]::after{background:var(--dsw-alias-state-success-primary,#34c759)}
.dmb-head[data-s=wait]::after{background:var(--dsw-alias-state-warn-primary,#ff9f0a)}
.dmb-pop{position:fixed;z-index:1100;width:300px;max-width:calc(100vw - 16px);overflow:auto;box-sizing:border-box;padding:14px;border:0;border-radius:var(--dsw-radius-panel,14px);background:var(--dsw-alias-bg-layer-2,#2c2c2e);--dsw-elevation-stroke-color:var(--dsw-alias-border-l2);box-shadow:var(--dsw-elevation-prominent,0 12px 40px rgba(0,0,0,.3));display:grid;gap:12px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
.dmb-pop .dmb-qrwrap{flex-direction:column;align-items:stretch;gap:10px}
.dmb-pop .dmb-qr{width:200px;height:200px;align-self:center}
.dmb-pop .dmb-qrside{min-width:0}
.dmb-pophead{display:flex;align-items:center;gap:10px}
.dmb-pophead .dmb-title{flex:1}
.dmb-inrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dmb-input{flex:1;min-width:180px;box-sizing:border-box;font:inherit;font-size:12px;padding:5px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l);background:transparent;color:var(--dsw-alias-label-primary);outline:none}
.dmb-input:focus{border-color:var(--dsw-alias-link,#4D6BFE)}
.dmb-seg{flex:none;display:inline-flex;border:1px solid var(--dsw-alias-border-l);border-radius:8px;overflow:hidden}
.dmb-segbtn{font:inherit;font-size:12px;padding:4px 10px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap}
.dmb-segbtn+.dmb-segbtn{border-left:1px solid var(--dsw-alias-border-l)}
.dmb-segbtn[data-on]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:600}
.dmb-segbtn:disabled{opacity:.45;cursor:default}
.dmb-adv>summary{list-style:none;cursor:pointer;position:relative}
.dmb-adv>summary::-webkit-details-marker{display:none}
.dmb-adv>summary::after{content:"";position:absolute;right:16px;top:50%;width:6px;height:6px;margin-top:-5px;border-right:1.5px solid var(--dsw-alias-label-tertiary);border-bottom:1.5px solid var(--dsw-alias-label-tertiary);transform:rotate(45deg)}
.dmb-adv[open]>summary::after{margin-top:-1px;transform:rotate(-135deg)}
.dmb-adv>summary .dmb-main{padding-right:18px}
.dmb-modes{border-top:1px solid var(--dsw-alias-border-l)}
.dmb-mode{padding:10px 14px}
.dmb-mode+.dmb-mode{border-top:1px solid var(--dsw-alias-border-l)}
.dmb-modehead{display:flex;align-items:center;gap:8px;width:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;font-size:13px;font-weight:600;text-align:left;cursor:pointer}
.dmb-modehead:disabled{opacity:.5;cursor:default}
.dmb-radio{width:12px;height:12px;flex:none;box-sizing:border-box;border-radius:50%;border:1.5px solid var(--dsw-alias-label-tertiary)}
.dmb-radio[data-on]{border-color:var(--dsw-alias-link,#4D6BFE);background:radial-gradient(circle,var(--dsw-alias-link,#4D6BFE) 0 3px,transparent 3.5px)}
.dmb-mode .dmb-hint{margin:2px 0 0 20px}
.dmb-mode .dmb-inrow{margin:8px 0 0 20px}
.dmb-mode .dmb-input{min-width:140px}`
    function ensureCss() {
      if (typeof document === 'undefined' || document.querySelector('style[data-plugin-css="dsh-mobile"]')) return
      const tag = document.createElement('style')
      tag.dataset.plugin = PKG
      tag.dataset.pluginCss = 'dsh-mobile'
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    function Toggle({ checked, disabled, label, onChange }) {
      if (UI.Switch) return h('span', { className: 'dmb-switch' }, h(UI.Switch, { checked, disabled, label, onChange }))
      return h('input', { className: 'dmb-switch', type: 'checkbox', role: 'switch', 'aria-label': label, checked, disabled, onChange: (e) => onChange(e.target.checked) })
    }
    function Btn({ onClick, disabled, children, primary }) {
      if (UI.Button) return h(UI.Button, { variant: primary ? 'primary' : 'outline', size: 'sm', disabled, onClick }, children)
      return h('button', { type: 'button', className: 'dmb-btn', disabled, onClick }, children)
    }
    function Qr({ qr, label }) {
      return h('div', { className: 'dmb-qr', role: 'img', 'aria-label': label },
        h('svg', { viewBox: `0 0 ${qr.size} ${qr.size}`, shapeRendering: 'crispEdges' },
          h('rect', { width: qr.size, height: qr.size, fill: '#fff' }),
          h('path', { d: qr.path, fill: '#000' })))
    }

    async function fetchState(action, summary) {
      const url = !action && summary ? `${ROUTE}?summary=1` : ROUTE // 操作永远拿全量
      const res = await fetch(url, action
        ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action), credentials: 'same-origin' }
        : { credentials: 'same-origin', cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    }

    /** summary：只要状态、不要二维码（顶栏按钮收起时、插件列表里那行摘要用，省掉每几秒 17KB 的 SVG） */
    function useMobileState(interval = 2500, summary = false) {
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [full, setFull] = useState(!summary)
      const alive = useRef(true)
      const load = useCallback(async () => {
        try {
          const s = await fetchState(null, summary)
          if (alive.current) { setState(s); setFull(!summary); setError('') }
        } catch (e) {
          if (alive.current) setError(String((e && e.message) || e))
        }
      }, [summary])
      useEffect(() => {
        alive.current = true
        load()
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') load()
        }, interval)
        return () => { alive.current = false; clearInterval(timer) }
      }, [load, interval])
      const act = useCallback(async (action) => {
        const s = await fetchState(action)
        if (alive.current) { setState(s); setFull(true) }
        return s
      }, [])
      return { state, error, act, full }
    }

    function ago(t, ts) {
      const m = Math.floor((Date.now() - ts) / 60000)
      if (m < 2) return t('justNow')
      if (m < 60) return fmt(t('minutesAgo'), { n: m })
      if (m < 48 * 60) return fmt(t('hoursAgo'), { n: Math.floor(m / 60) })
      return fmt(t('daysAgo'), { n: Math.floor(m / 1440) })
    }

    const viaTag = (t, via) => (via === 'tunnel' ? t('viaTunnel') : via === 'local' ? t('viaLocal') : t('viaLan'))

    /** 现在该给哪个码、配什么标签和说明：设置页和顶栏弹窗共用 */
    function scanInfo(t, state) {
      const tun = state.tunnel || {}
      const lan = state.lan || {}
      const outside = !!tun.on && tun.mode !== 'lan'
      const needsCloudflared = tun.mode === 'quick' || tun.mode === 'named'
      const ready = outside && tun.state === 'on' && !!(tun.qr || tun.url)
      const d = tun.download
      let tag = null
      let status = ''
      let retry = false
      if (ready) {
        tag = { tone: 'ok', text: tun.mode === 'named' ? t('tagNamed') : tun.mode === 'custom' ? t('tagCustom') : t('anywhere') }
      } else if (!outside) {
        tag = { text: t('tagLan') }; status = t('lanHint')
      } else if (needsCloudflared && !tun.supported) {
        tag = { text: t('tagLan') }; status = t('unsupported')
      } else {
        tag = { tone: 'wait', text: t('preparing') }
        if (d && d.error) { status = fmt(t('prepFailed'), { e: d.error }); retry = true }
        else if (d) status = fmt(t('prepDownload'), { p: d.total ? `${Math.round((d.got / d.total) * 100)}%` : `${(d.got / 1048576).toFixed(1)} MB` })
        else if (tun.state === 'error') status = fmt(t('tunnelError'), { e: tun.error || '?' })
        else if (tun.state === 'missing') { status = t('tunnelMissing'); retry = true }
        else status = t('prepStart')
      }
      return { tag, status, retry, qr: ready ? tun.qr : lan.qr, base: ready ? tun.base : lan.base, url: ready ? tun.url : lan.url }
    }

    const onlineOf = (state) => (state && state.devices ? state.devices.filter((d) => d.online) : [])

    function copyText(text) {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).catch(() => legacyCopy(text))
      }
      return Promise.resolve(legacyCopy(text))
    }
    function legacyCopy(text) {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0'
      document.body.appendChild(ta)
      ta.select()
      try { document.execCommand('copy') } finally { ta.remove() }
    }

    /** 点按钮 → 发一个操作，期间按钮变灰，失败了给一句提示 */
    function useRunner(act, t) {
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState(null)
      const run = async (action, ok) => {
        setBusy(true)
        try {
          const s = await act({ ...action, lang: t('lang') })
          if (s.actionError) { setNote({ tone: 'err', text: fmt(t('failed'), { e: s.actionError }) }); return false }
          setNote(ok ? { tone: 'ok', text: ok } : null)
          return true
        } catch (e) {
          setNote({ tone: 'err', text: fmt(t('failed'), { e: String((e && e.message) || e) }) })
          return false
        } finally {
          setBusy(false)
        }
      }
      return { busy, note, run }
    }

    /** 连接状态一行：手机已连接 / 已配对等打开 / 等待扫码 */
    function LiveLine({ t, state }) {
      const on = onlineOf(state)
      const paired = (state.devices || []).length
      const sep = t('lang') === 'zh' ? '、' : ', '
      const text = on.length ? fmt(t('phoneOnline'), { s: on.map((d) => d.name).join(sep) })
        : paired ? fmt(t('phonePaired'), { n: paired }) : t('phoneWaiting')
      return h('div', { className: 'dmb-live' }, h('span', { className: 'dmb-dot', 'data-s': on.length ? 'on' : 'wait' }), text)
    }

    /** 二维码 + 状态 + 复制链接 / 换一个 */
    function ScanBlock({ t, state, busy, run, compact, full }) {
      const [copied, setCopied] = useState(false)
      useEffect(() => {
        if (!copied) return undefined
        const x = setTimeout(() => setCopied(false), 5000)
        return () => clearTimeout(x)
      }, [copied])
      if (!full) return h('p', { className: 'dmb-hint' }, t('checking'))
      if (!state.running) return h('p', { className: 'dmb-hint' }, t('starting'))
      const info = scanInfo(t, state)
      if (!info.qr && !info.url) return h('p', { className: 'dmb-hint' }, t('noLan'))
      const left = Math.max(1, Math.ceil(((state.codeExpires || 0) - Date.now()) / 60000))
      return h('div', { className: 'dmb-qrwrap' },
        info.qr ? h(Qr, { qr: info.qr, label: t('scan') }) : null,
        h('div', { className: 'dmb-qrside' },
          h('div', { className: 'dmb-title' }, t('scan'), info.tag ? h('span', { className: 'dmb-chip', 'data-tone': info.tag.tone }, info.tag.text) : null),
          h(LiveLine, { t, state }),
          h('p', { className: 'dmb-hint' }, copied ? t('copied') : fmt(t('scanHint'), { m: left })),
          info.status ? h('p', { className: 'dmb-hint' }, info.status) : null,
          compact ? null : h('div', { className: 'dmb-url' }, info.base),
          h('div', { className: 'dmb-btns' },
            h(Btn, { disabled: busy || !info.url, onClick: () => copyText(info.url).then(() => setCopied(true)) }, t('copy')),
            h(Btn, { disabled: busy, onClick: () => run({ action: 'newCode' }) }, t('newCode')),
            info.retry ? h(Btn, { disabled: busy, onClick: () => run({ action: 'download' }) }, t('retry')) : null)))
    }

    /** 防止电脑休眠：三档分段选择 */
    function WakeCard({ t, state, busy, run }) {
      const w = state.wake
      if (!w || !w.supported) return null
      const mode = w.mode || 'running'
      const opts = [['running', t('wakeRunning')], ['always', t('wakeAlways')], ['off', t('wakeOff')]]
      return h('div', { className: 'dmb-card' },
        h('div', { className: 'dmb-row' },
          h('div', { className: 'dmb-main' },
            h('div', { className: 'dmb-title' }, t('wakeTitle'), w.active ? h('span', { className: 'dmb-chip', 'data-tone': 'ok' }, t('wakeActive')) : null),
            h('p', { className: 'dmb-hint' }, t('wakeSub'))),
          h('div', { className: 'dmb-seg', role: 'radiogroup', 'aria-label': t('wakeTitle') },
            opts.map(([k, label]) => h('button', {
              key: k,
              type: 'button',
              role: 'radio',
              'aria-checked': mode === k,
              className: 'dmb-segbtn',
              'data-on': mode === k ? '1' : undefined,
              disabled: busy,
              onClick: () => { if (mode !== k) run({ action: 'wake', mode: k }) },
            }, label)))))
    }

    /** 高级：外网通道。默认折叠，折叠头只报现在走的是哪种 */
    function TunnelCard({ t, state, busy, run }) {
      const tun = state.tunnel || {}
      const applied = MODES.indexOf(tun.mode) >= 0 ? tun.mode : (tun.on ? 'quick' : 'lan')
      const [pick, setPick] = useState('')
      const [domain, setDomain] = useState(tun.domain || '')
      const [token, setToken] = useState('')
      const [custom, setCustom] = useState(tun.customUrl || '')
      useEffect(() => { setDomain(tun.domain || '') }, [tun.domain])
      useEffect(() => { setCustom(tun.customUrl || '') }, [tun.customUrl])
      const shown = pick || applied
      const names = { quick: t('modeQuick'), named: t('modeNamed'), custom: t('modeCustom'), lan: t('modeLan') }
      const choose = (m) => {
        setPick(m)
        if (m === 'quick' || m === 'lan') run({ action: 'tunnelConfig', mode: m }).then((ok) => { if (ok) setPick('') }) // 零配置：选了就是选了
      }
      const saveNamed = () => {
        const body = { action: 'tunnelConfig', mode: 'named', domain: domain.trim() }
        if (token.trim()) body.token = token.trim() // 留空 = 不动已保存的 Token
        run(body, t('saved')).then((ok) => { if (ok) { setToken(''); setPick('') } })
      }
      // 清除 Token 只忘掉那一串，不顺手把外网方式切成「固定域名」，也不提交输入框里未保存的域名
      const clearToken = () => {
        const body = { action: 'tunnelConfig', mode: applied, clearToken: true }
        if (applied === 'named' && tun.domain) body.domain = tun.domain
        run(body, t('tokenCleared')).then((ok) => { if (ok) setToken('') })
      }
      const saveCustom = () => run({ action: 'tunnelConfig', mode: 'custom', customUrl: custom.trim() }, t('saved')).then((ok) => { if (ok) setPick('') })
      const enter = (fn, ok) => (e) => { if (e.key === 'Enter' && ok && !busy) fn() }

      const row = (m, title, hint, body) => h('div', { key: m, className: 'dmb-mode', 'data-on': shown === m ? '1' : undefined },
        h('button', { type: 'button', className: 'dmb-modehead', disabled: busy, 'aria-pressed': shown === m, onClick: () => choose(m) },
          h('span', { className: 'dmb-radio', 'data-on': applied === m ? '1' : undefined }),
          h('span', null, title)),
        h('p', { className: 'dmb-hint' }, hint),
        shown === m && body ? body : null)

      const targetLine = tun.target ? h('p', { className: 'dmb-hint' }, fmt(t('forwardTarget'), { t: tun.target })) : null

      const named = h(React.Fragment, null,
        targetLine,
        h('div', { className: 'dmb-inrow' },
          h('input', {
            className: 'dmb-input', type: 'text', value: domain, placeholder: t('domainPlaceholder'),
            spellCheck: false, autoComplete: 'off', 'aria-label': t('domainLabel'),
            onChange: (e) => setDomain(e.target.value), onKeyDown: enter(saveNamed, domain.trim()),
          }),
          h('input', {
            className: 'dmb-input', type: 'password', value: token,
            placeholder: tun.hasToken ? fmt(t('tokenSaved'), { s: tun.tokenHint || '' }) : t('tokenPlaceholder'),
            spellCheck: false, autoComplete: 'off', 'aria-label': t('tokenLabel'),
            onChange: (e) => setToken(e.target.value), onKeyDown: enter(saveNamed, domain.trim()),
          }),
          h(Btn, { primary: true, disabled: busy || !domain.trim(), onClick: saveNamed }, t('save')),
          tun.hasToken ? h(Btn, { disabled: busy, onClick: clearToken }, t('clearToken')) : null))

      const own = h(React.Fragment, null,
        targetLine,
        h('div', { className: 'dmb-inrow' },
          h('input', {
            className: 'dmb-input', type: 'url', value: custom, placeholder: t('customPlaceholder'),
            spellCheck: false, autoComplete: 'off', 'aria-label': t('customLabel'),
            onChange: (e) => setCustom(e.target.value), onKeyDown: enter(saveCustom, custom.trim()),
          }),
          h(Btn, { primary: true, disabled: busy || !custom.trim(), onClick: saveCustom }, t('save'))))

      return h('details', { className: 'dmb-card dmb-adv' },
        h('summary', { className: 'dmb-row' },
          h('div', { className: 'dmb-main' },
            h('div', { className: 'dmb-title' }, t('advTitle')),
            h('p', { className: 'dmb-hint' }, fmt(t('advMode'), { m: names[applied] || t('modeQuick') })))),
        h('div', { className: 'dmb-modes' },
          row('quick', t('modeQuick'), t('modeQuickHint')),
          row('named', t('modeNamed'), t('modeNamedHint'), named),
          row('custom', t('modeCustom'), t('modeCustomHint'), own),
          row('lan', t('modeLan'), t('modeLanHint'))))
    }

    /** 一台已配对的手机：名字、怎么连的、最近一次出现；可以就地改名 */
    function DeviceRow({ t, d, busy, run }) {
      const [editing, setEditing] = useState(false)
      const [name, setName] = useState(d.name || '')
      useEffect(() => { if (!editing) setName(d.name || '') }, [d.name, editing])
      const save = () => run({ action: 'rename', id: d.id, name: name.trim() }, t('renamed')).then((ok) => { if (ok) setEditing(false) })
      const quit = () => { setName(d.name || ''); setEditing(false) }
      return h('div', { className: 'dmb-dev' },
        h('span', { className: 'dmb-dot', 'data-s': d.online ? 'on' : 'off' }),
        editing
          ? h('div', { className: 'dmb-inrow' },
            h('input', {
              className: 'dmb-input', type: 'text', value: name, maxLength: 40, autoFocus: true,
              placeholder: t('namePlaceholder'), 'aria-label': t('rename'),
              onChange: (e) => setName(e.target.value),
              onKeyDown: (e) => {
                if (e.key === 'Enter') { if (name.trim() && name.trim() !== (d.name || '') && !busy) save() }
                else if (e.key === 'Escape') quit()
              },
            }),
            h(Btn, { primary: true, disabled: busy || !name.trim() || name.trim() === (d.name || ''), onClick: save }, t('save')),
            h(Btn, { disabled: busy, onClick: quit }, t('cancel')))
          : h('div', { className: 'dmb-main' },
            h('div', { className: 'dmb-title' }, d.name, h('span', { className: 'dmb-tag' }, viaTag(t, d.via))),
            h('div', { className: 'dmb-sub' }, (d.online ? t('online') : ago(t, d.lastSeen)) + (d.lastIp ? ` · ${d.lastIp}` : ''))),
        editing ? null : h(Btn, { disabled: busy, onClick: () => setEditing(true) }, t('rename')),
        h(Btn, { disabled: busy, onClick: () => run({ action: 'remove', id: d.id }, t('removed')) }, t('remove')))
    }

    /** 推送到手机：一个地址 + 两个开关 + 发一条试试 */
    function PushCard({ t, state, busy, run }) {
      const p = state.push || {}
      const [url, setUrl] = useState(p.url || '')
      const [editing, setEditing] = useState(false)
      useEffect(() => { if (!editing) setUrl(p.url || '') }, [p.url, editing])
      const dirty = url.trim() !== (p.url || '')
      const kind = p.kind && p.kind !== 'invalid' ? t(`kind_${p.kind}`) : ''
      const save = () => run({ action: 'push', url: url.trim() }, t('pushSaved')).then((done) => { if (done) setEditing(false) })
      const last = p.last && !p.last.ok ? fmt(t('pushLastFail'), { e: p.last.error || '?' }) : ''
      return h('div', { className: 'dmb-card' },
        h('div', { className: 'dmb-row' },
          h('div', { className: 'dmb-main' },
            h('div', { className: 'dmb-title' }, t('push'), kind ? h('span', { className: 'dmb-chip', 'data-tone': 'ok' }, kind) : null),
            h('p', { className: 'dmb-hint' }, t('pushHint')),
            h('div', { className: 'dmb-inrow', style: { marginTop: '6px' } },
              h('input', {
                className: 'dmb-input',
                type: 'text',
                value: url,
                placeholder: t('pushPlaceholder'),
                spellCheck: false,
                autoComplete: 'off',
                'aria-label': t('push'),
                onChange: (e) => { setEditing(true); setUrl(e.target.value) },
                onKeyDown: (e) => { if (e.key === 'Enter' && dirty && !busy) save() },
              }),
              h(Btn, { disabled: busy || !dirty, onClick: save }, t('save')),
              h(Btn, { disabled: busy || dirty || !p.url, onClick: () => run({ action: 'pushTest' }, t('pushSent')) }, dirty ? t('pushSaveFirst') : t('pushTest'))),
            last ? h('p', { className: 'dmb-hint' }, last) : null,
            p.url ? h('p', { className: 'dmb-hint' }, t('pushLink')) : null)),
        p.url ? h('div', { className: 'dmb-row' },
          h('div', { className: 'dmb-main' }, h('div', null, t('pushDone'))),
          h(Toggle, { label: t('pushDone'), checked: p.done !== false, disabled: busy, onChange: (on) => run({ action: 'push', done: on }) })) : null,
        p.url ? h('div', { className: 'dmb-row' },
          h('div', { className: 'dmb-main' }, h('div', null, t('pushApproval'))),
          h(Toggle, { label: t('pushApproval'), checked: p.approval !== false, disabled: busy, onChange: (on) => run({ action: 'push', approval: on }) })) : null)
    }

    function Summary({ t }) {
      const { state } = useMobileState(10000, true)
      if (!state) return t('checking')
      if (state.pkg !== PKG) return t('oldCopyShort')
      if (!state.enabled) return t('summaryOff')
      const n = state.devices ? state.devices.length : 0
      return n ? fmt(t('summaryOn'), { n }) : t('summaryOnNone')
    }

    function Page({ t }) {
      const { state, error, act, full } = useMobileState()
      const { busy, note, run } = useRunner(act, t)

      if (!state) {
        return h('div', { className: 'dmb' }, h('div', { className: 'dmb-note', 'data-tone': error ? 'err' : undefined }, error ? t('unreachable') : t('checking')))
      }
      // 应答的是旧版（dsh-mobile）的路由：旧版还装着，新版让开
      if (state.pkg !== PKG) return h('div', { className: 'dmb' }, h('div', { className: 'dmb-note', 'data-tone': 'err' }, t('oldCopy')))

      const enabled = !!state.enabled
      const tun = state.tunnel || {}
      const main = h('div', { className: 'dmb-card' },
        h('div', { className: 'dmb-row' },
          h('div', { className: 'dmb-main' },
            h('div', { className: 'dmb-title' }, t('enable')),
            h('p', { className: 'dmb-hint' }, t('enableHint'))),
          h(Toggle, { label: t('enable'), checked: enabled, disabled: busy, onChange: (on) => run({ action: 'enable', on }) })),
        enabled ? h('div', { className: 'dmb-row' }, h(ScanBlock, { t, state, busy, run, full })) : null,
        enabled && tun.portWarning ? h('div', { className: 'dmb-row' }, h('div', { className: 'dmb-note', 'data-tone': 'warn' }, tun.portWarning)) : null)

      const devs = state.devices || []
      const devices = h('div', { className: 'dmb-card' },
        h('div', { className: 'dmb-row' },
          h('div', { className: 'dmb-main' }, h('div', { className: 'dmb-title' }, t('devices'))),
          devs.length > 1 ? h(Btn, { disabled: busy, onClick: () => run({ action: 'removeAll' }, t('removed')) }, t('removeAll')) : null),
        devs.length
          ? devs.map((d) => h(DeviceRow, { key: d.id, t, d, busy, run }))
          : h('div', { className: 'dmb-dev' }, h('p', { className: 'dmb-hint' }, t('noDevices'))))

      return h('div', { className: 'dmb' },
        main,
        enabled ? h(WakeCard, { t, state, busy, run }) : null,
        enabled ? h(TunnelCard, { t, state, busy, run }) : null,
        devices,
        h(PushCard, { t, state, busy, run }),
        note ? h('div', { className: 'dmb-note', 'data-tone': note.tone }, note.text) : null,
        h('div', { className: 'dmb-foot' },
          state.plugin ? h('span', null, fmt(t('plugin'), { v: state.plugin })) : null,
          h('a', { href: REPO, target: '_blank', rel: 'noopener noreferrer' }, t('guide'))))
    }

    // ── 手机上：这张卡只管这台手机自己 ───────────────────────────────────────

    function PhoneCard({ t }) {
      const [me, setMe] = useState(null)
      const [error, setError] = useState('')
      const [armed, setArmed] = useState(false)
      const [leaving, setLeaving] = useState(false)
      const [leaveErr, setLeaveErr] = useState('')
      useEffect(() => {
        let alive = true
        fetch('/__dshm/me', { credentials: 'same-origin', cache: 'no-store' })
          .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() })
          .then((j) => { if (alive) { setMe((j && j.device) || null); setError('') } })
          .catch((e) => { if (alive) setError(String((e && e.message) || e)) })
        return () => { alive = false }
      }, [])
      // 二次确认只等 4 秒，过时自动收起，免得之后误触
      useEffect(() => {
        if (!armed) return undefined
        const x = setTimeout(() => setArmed(false), 4000)
        return () => clearTimeout(x)
      }, [armed])
      const logout = async () => {
        if (!armed) { setLeaveErr(''); setArmed(true); return }
        setLeaving(true)
        setLeaveErr('')
        try {
          const r = await fetch('/__dshm/logout', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' })
          const j = await r.json().catch(() => ({}))
          if (!r.ok && r.status !== 401) {
            setLeaving(false)
            setArmed(false)
            setLeaveErr(t('phoneLogoutFailed'))
            return
          }
          if (j && j.persistError) {
            setLeaving(false)
            setArmed(false)
            setLeaveErr(t('phoneLogoutNotSaved'))
            return
          }
          try { location.replace('/') } catch (e) { /* 跳不了就留在原地 */ }
        } catch (e) {
          setLeaving(false)
          setArmed(false)
          setLeaveErr(t('phoneLogoutFailed'))
        }
      }
      const outside = !!me && (me.via === 'tunnel' || me.channel === 'tunnel')
      return h('div', { className: 'dmb' },
        h('div', { className: 'dmb-card' },
          h('div', { className: 'dmb-row' },
            h('span', { className: 'dmb-dot', 'data-s': me ? 'on' : 'off', style: { marginTop: '6px' } }),
            h('div', { className: 'dmb-main' },
              h('div', { className: 'dmb-title' }, me ? me.name || t('phoneCardTitle') : t('phoneCardTitle'),
                me ? h('span', { className: 'dmb-tag' }, outside ? t('viaTunnel') : t('viaLan')) : null),
              h('p', { className: 'dmb-hint' },
                error ? t('meFailed') : me ? t('phoneConnected') + (me.lastIp ? ` · ${me.lastIp}` : '') : t('checking')))),
          h('div', { className: 'dmb-row' },
            h('div', { className: 'dmb-btns' },
              h(Btn, { disabled: leaving, onClick: () => location.reload() }, t('phoneReconnect')),
              h(Btn, { disabled: leaving, onClick: logout }, leaving ? t('phoneLeaving') : armed ? t('phoneLogoutConfirm') : t('phoneLogout')))),
          leaveErr ? h('div', { className: 'dmb-note', 'data-tone': 'err' }, leaveErr) : null),
        h('p', { className: 'dmb-hint' }, t('phoneFoot')))
    }

    // ── 通知直达会话：#dshm-session=<id> → 让官方界面切过去 ──────────────────

    const readTarget = () => { try { return sessionStorage.getItem(TARGET_KEY) || '' } catch (e) { return '' } }
    const writeTarget = (id) => { try { sessionStorage.setItem(TARGET_KEY, id) } catch (e) { /* 存不了就不跳 */ } }
    const dropTarget = () => { try { sessionStorage.removeItem(TARGET_KEY) } catch (e) { /* 忽略 */ } }

    /**
     * 把通知带来的会话 id 交给 uiWorkspace 打开。
     * 官方界面启动时自己也在恢复会话，所以先等会话列表 ready（最多 3 秒）；拿不到 sessions 服务就稍等一下直接切。全程不抛错。
     */
    function consumeTargetSession(uiWorkspace, sessions) {
      let done = false
      let off = null
      let timer = null
      const cancel = () => {
        done = true
        try { if (typeof off === 'function') off() } catch (e) { /* 忽略 */ }
        off = null
        if (timer) { clearTimeout(timer); timer = null }
      }
      try {
        const targetId = readTarget()
        if (!targetId) return cancel
        const open = () => {
          if (done) return
          const latest = readTarget()
          if (!latest) return
          if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function') return
          try {
            uiWorkspace.openSession(latest)
            dropTarget()
          } catch (e) { /* 保留目标，等服务恢复后由下次机会打开 */ }
        }
        const list = sessions && sessions.list
        if (!list || typeof list.getSnapshot !== 'function' || typeof list.subscribe !== 'function') {
          timer = setTimeout(() => { timer = null; open() }, 800)
          return cancel
        }
        const finish = () => {
          if (done) return
          const run = () => open()
          cancel()
          done = false
          run()
          done = true
        }
        const check = () => {
          if (done) return
          let snap = null
          try { snap = list.getSnapshot() } catch (e) { snap = null }
          // ready 之后才动手：会话在列表里就直接切，不在（或已归档）也照样切，交给官方界面自己处理
          if (snap && snap.phase === 'ready') finish()
        }
        try { off = list.subscribe(check) } catch (e) { off = null }
        timer = setTimeout(finish, 3000)
        check()
      } catch (e) { /* 跳转只是锦上添花 */ }
      return cancel
    }

    function mountSessionJump(ctx) {
      let workspace = null
      let sessions = null
      const jump = (id) => {
        const target = id || readTarget()
        if (!target) return
        if (workspace && typeof workspace.openSession === 'function') {
          try {
            workspace.openSession(target)
            dropTarget()
            return
          } catch (e) { /* 失败时保留目标待新服务接手 */ }
        }
        writeTarget(target) // uiWorkspace 还没到或重载中：先存着，到了再跳
      }
      // 可选注入：uiWorkspace / sessions 不写进顶层 exports.inject，老版 DSH 缺服务时照样能加载
      if (typeof ctx.inject === 'function') {
        try {
          ctx.inject(['sessions'], (sub) => {
            const s = (sub && sub.sessions) || null
            sessions = s
            if (sub && typeof sub.effect === 'function') {
              sub.effect(() => () => { if (sessions === s) sessions = null }, 'dsh-mobile: sessions ref')
            }
          })
        } catch (e) { /* 缺 sessions 时降级到定时器 */ }
        try {
          ctx.inject(['uiWorkspace'], (sub) => {
            const w = (sub && sub.uiWorkspace) || null
            workspace = w
            let cancel = null
            if (w) {
              let s = sessions
              if (!s) { try { s = typeof ctx.get === 'function' ? ctx.get('sessions') : null } catch (e) { s = null } }
              cancel = consumeTargetSession(w, s)
            }
            if (sub && typeof sub.effect === 'function') {
              sub.effect(() => () => {
                if (cancel) cancel()
                if (workspace === w) workspace = null
              }, 'dsh-mobile: uiWorkspace ref')
            }
          })
        } catch (e) { /* 没有这个服务：通知直达不可用 */ }
      }
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => {
          if (typeof window === 'undefined') return undefined
          const onSession = (e) => jump(e && typeof e.detail === 'string' ? e.detail : '')
          window.addEventListener('dshm:session', onSession)
          return () => window.removeEventListener('dshm:session', onSession)
        }, 'dsh-mobile: session deep link')
      }
    }

    // ── 会话顶栏的手机按钮 ─────────────────────────────────────────────────

    function PhoneIcon() {
      return h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('rect', { x: 6.5, y: 2.75, width: 11, height: 18.5, rx: 2.5 }),
        h('path', { d: 'M10.5 18h3' }))
    }

    function Popover({ t, anchor, state, error, act, onClose, full }) {
      const ref = useRef(null)
      const [pos, setPos] = useState(null)
      const { busy, note, run } = useRunner(act, t)
      useEffect(() => {
        const place = () => {
          const r = anchor.current && anchor.current.getBoundingClientRect()
          if (!r) return
          const w = Math.min(300, window.innerWidth - 16)
          const top = r.bottom + 6
          setPos({ top, left: Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)), maxHeight: window.innerHeight - top - 8 })
        }
        const down = (e) => {
          if (ref.current && ref.current.contains(e.target)) return
          if (anchor.current && anchor.current.contains(e.target)) return
          onClose()
        }
        const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
        place()
        window.addEventListener('resize', place)
        document.addEventListener('pointerdown', down, true)
        document.addEventListener('keydown', key, true)
        return () => {
          window.removeEventListener('resize', place)
          document.removeEventListener('pointerdown', down, true)
          document.removeEventListener('keydown', key, true)
        }
      }, [])
      let body
      if (!state) body = h('div', { className: 'dmb-note', 'data-tone': error ? 'err' : undefined }, error ? t('unreachable') : t('checking'))
      else {
        body = [
          h('div', { key: 'h', className: 'dmb-pophead' },
            h('div', { className: 'dmb-title' }, t('enable')),
            h(Toggle, { label: t('enable'), checked: !!state.enabled, disabled: busy, onChange: (on) => run({ action: 'enable', on }) })),
          state.enabled ? h(ScanBlock, { key: 's', t, state, busy, run, compact: true, full }) : h('p', { key: 's', className: 'dmb-hint' }, t('enableHint')),
          note ? h('div', { key: 'n', className: 'dmb-note', 'data-tone': note.tone }, note.text) : null,
          h('p', { key: 'm', className: 'dmb-hint' }, t('manage')),
        ]
      }
      const el = h('div', {
        ref,
        className: 'dmb-pop',
        role: 'dialog',
        'aria-label': t('headTip'),
        style: pos || { visibility: 'hidden', top: 0, left: 0 },
      }, body)
      return ReactDOM && typeof ReactDOM.createPortal === 'function' && typeof document !== 'undefined' ? ReactDOM.createPortal(el, document.body) : el
    }

    function HeaderButton(props) {
      ensureCss()
      const t = props.t
      const [open, setOpen] = useState(false)
      const btn = useRef(null)
      // 收起时只要状态（8 秒一次、不带二维码）；点开了才拉全量，快一点（2.5 秒）
      const { state, error, act, full } = useMobileState(open ? 2500 : 8000, !open)
      if (state && state.pkg !== PKG) return null // 旧版还装着：顶栏按钮由旧版出
      const on = onlineOf(state).length > 0
      const sep = t('lang') === 'zh' ? '、' : ', '
      return h(React.Fragment, null,
        h('button', {
          ref: btn,
          type: 'button',
          className: 'dmb-head',
          'data-s': on ? 'on' : undefined,
          title: on ? fmt(t('phoneOnline'), { s: onlineOf(state).map((d) => d.name).join(sep) }) : t('headTip'),
          'aria-label': t('headTip'),
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          onClick: () => setOpen((v) => !v),
        }, h(PhoneIcon)),
        open ? h(Popover, { t, anchor: btn, state, error, act, full, onClose: () => setOpen(false) }) : null)
    }

    function makeCard(boundT) {
      return function MobileCard(props) {
        ensureCss()
        const t = typeof props.t === 'function' ? props.t : boundT
        if (onPhone()) return props.view === 'summary' ? t('phoneSummary') : h(PhoneCard, { t })
        return props.view === 'summary' ? h(Summary, { t }) : h(Page, { t })
      }
    }

    function apply(ctx) {
      const t = ctx.locale && typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : (k) => zh[k] || k
      if (ctx.locale && typeof ctx.locale.register === 'function') {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-mobile: dictionaries')
      }
      const Card = makeCard(t)
      const mount = (name, key) => {
        const reg = () => ctx.slots.register({ name, key, locale: NS }, Card)
        ctx.effect(() => (typeof ctx.slots.inject === 'function' ? ctx.slots.inject(name, reg) : reg()), `dsh-mobile: ${name}`)
      }
      mount('plugins.bundle.config', PKG)
      mount('plugins.row.config', `${PKG}#${ROW}`)

      if (onPhone()) {
        mountSessionJump(ctx) // 手机上不放顶栏按钮，只接通知直达
        return
      }
      const HEAD = 'conversation.session.header.utilities'
      const regHead = () => ctx.slots.register({ name: HEAD, id: PKG, order: -9, locale: NS, inject: (sessionId) => ({ sid: sessionId, t }) }, HeaderButton)
      ctx.effect(() => (typeof ctx.slots.inject === 'function' ? ctx.slots.inject(HEAD, regHead) : regHead()), 'dsh-mobile: header button')
    }

    exports.apply = apply
    exports.inject = ['slots', 'locale']
    return module.exports
  },
})
