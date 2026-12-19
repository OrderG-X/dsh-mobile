/**
 * dsh-mobile 的网页端：DSH「插件」页里的「手机端」设置页、会话顶栏的手机按钮，
 * 以及手机上的「这台手机」两张卡（连接 + 本机推送）和通知直达会话跳转。
 *
 * 桌面设置页四张卡：
 *   1 状态总览与配对：状态圆点 + 胶囊摘要（通道、在线、推送、防休眠）+ 总开关；二维码（倒计时环、过期一键换码）+ 三步指引
 *   2 通知中心：浏览器原生推送（已开启设备、移除、发一条试试）+ 第三方推送（Bark / Server酱 / ntfy / 机器人）+ 共用事件开关
 *   3 已配对设备：图标、改名、移除、在线脉冲、🔔 原生推送徽标
 *   4 连接与电源（默认折叠）：外网通道四选一 + 防休眠三档
 *
 * 数据走插件挂在 DSH webServer 上的路由（lib/index.js 的 panelHandler）：
 *   GET  /dsh-mobile/panel            全量（带二维码）
 *   GET  /dsh-mobile/panel?summary=1  收起时用（不带二维码，省流量）
 *   POST /dsh-mobile/panel { action } enable / tunnelConfig / wake / newCode / download / rename / remove / removeAll /
 *                                     push / pushTest { channel } / webpushRemove { id }
 * 手机上走网关：GET /__dshm/me、POST /__dshm/logout、POST /__dshm/handoff；推送走 window.__dshmPush（lib/sw.js 的 PUSH_JS）。
 * 通知带来的 #dshm-session=<id>（或 Service Worker 的 postMessage）交给官方界面切会话。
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
    const Fragment = React.Fragment || 'div'
    const ReactDOM = opt('react-dom')

    const PKG = '@orderg-x/dsh-mobile'
    const ROW = 'orderg-x-mobile'
    const NS = '@orderg-x/dsh-mobile'
    // 子路径反代下接口随 document.baseURI 偏移，根路径与桌面壳仍为 '/'
    const BASE = (() => { try { const p = new URL('.', document.baseURI).pathname.replace(/^\/+/, '/'); return p.startsWith('/') && p.endsWith('/') ? p : '/' } catch { return '/' } })()
    const ROUTE = BASE + 'dsh-mobile/panel'
    const REPO = 'https://github.com/OrderG-X/dsh-mobile'
    const MODES = ['quick', 'named', 'custom', 'lan']
    const TARGET_KEY = 'dshm.targetSession'

    const zh = {
      lang: 'zh',
      checking: '正在检查…',
      enable: '手机访问',
      enableHint: '打开后用手机扫码，就能在手机浏览器里用这台电脑上的 DSH。',
      summaryOff: '未开启：打开后手机扫码就能用',
      summaryOn: '已开启 · %n 台手机',
      summaryOnNone: '已开启，还没有手机配对',
      summaryPush: ' · 推送 %n',
      chipOnline: '%n 台在线',
      chipNoneOnline: '没有手机在线',
      chipPush: '推送 %n',
      chipWake: '防休眠生效中',
      scan: '用手机相机扫码',
      step1: '打开手机相机，对准二维码',
      step2: '点弹出的链接，在手机浏览器里打开 DSH',
      step3: '想收任务通知：在手机上的「插件 → 手机端」里开启（iPhone 先添加到主屏幕）',
      codeLeft: '%t 后失效 · 只能用一次',
      codeExpired: '二维码过期了',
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
      copied: '已复制',
      copiedHint: '已复制，10 分钟内在手机上打开，只能用一次。',
      phoneOnline: '手机已连接：%s',
      phoneWaiting: '等待手机扫码',
      phonePaired: '已配对 %n 台，手机上打开页面就会连上',
      online: '在线',
      manage: '管理：插件 → 手机端',
      devices: '已配对设备',
      noDevices: '还没有手机配对。扫上面的二维码就会出现在这里。',
      devPush: '已开启原生推送',
      viaLan: 'Wi-Fi',
      viaTunnel: '外网',
      viaLocal: '本机',
      justNow: '刚刚在用',
      minutesAgo: '%n 分钟前',
      hoursAgo: '%n 小时前',
      daysAgo: '%n 天前',
      remove: '移除',
      removeAll: '全部移除',
      removeAllConfirm: '再点一次，全部移除',
      removed: '已移除，那台手机马上断开',
      rename: '改名',
      renamed: '已改名',
      namePlaceholder: '这台手机的名字',
      cancel: '取消',
      save: '保存',
      saved: '已保存',
      connTitle: '连接与电源',
      connSummary: '%m · 防休眠：%w',
      tunnelSection: '外网通道',
      wakeTitle: '防止电脑休眠',
      wakeSub: '仅防空闲休眠，合盖仍会休眠',
      wakeRunning: '跑任务时',
      wakeAlways: '一直保持',
      wakeOff: '关闭',
      wakeActive: '生效中',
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
      notifyTitle: '通知',
      notifyHint: '任务跑完、出错、等你批准或回答时提醒你，点通知直接打开对应会话。',
      wpTitle: '浏览器原生推送',
      wpRecommended: '推荐',
      wpHint: '手机直接弹系统通知，不用装别的 App。',
      wpNone: '还没有设备开启。在手机上打开 DSH →「插件 → 手机端」→ 开启「推送到这台手机」；iPhone 要先添加到主屏幕。',
      wpCount: '%n 台已开启',
      wpStale: '已失效',
      wpStaleHint: '到那台手机上重新开启一次',
      wpRemoved: '已移除这条订阅',
      wpTest: '发一条试试',
      wpSent: '已发出，看看手机',
      wpLan: '浏览器推送需要外网（https）通道：在下面「连接与电源」里选一种外网方式。',
      wpTunnelOff: '外网通道还没连上，连上后才能推送。',
      wpQuick: '临时隧道换地址后订阅会失效；长期用推送，建议配置固定域名。',
      wpLastFail: '上次没推送成功：%e',
      wpLastOk: '上次推送：%a',
      br_fcm: 'Chrome',
      br_apple: 'Safari',
      br_mozilla: 'Firefox',
      br_wns: 'Edge',
      br_other: '浏览器',
      hookTitle: '第三方推送',
      push: '推送地址',
      pushHint: '贴 Bark / ntfy / 机器人的网址，或 Server酱的 SendKey。',
      pushPlaceholder: '例如 https://api.day.app/你的key',
      pushTest: '发一条试试',
      pushSaveFirst: '先保存再试',
      pushSaved: '已保存',
      pushSent: '已发出，看看手机收到没有',
      eventsTitle: '什么时候提醒',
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
      popPush: '已开推送 %n 台',
      popPushNone: '还没开推送',
      phoneCardTitle: '这台手机',
      phoneConnected: '已连接',
      phoneSummary: '这台手机已连接',
      phoneReconnect: '重新连接',
      phoneLogout: '退出这台手机',
      phoneLogoutConfirm: '再点一次确认退出',
      phoneLeaving: '正在退出…',
      phoneLogoutFailed: '退出没成功，请重试',
      phoneLogoutNotSaved: '已退出当前连接，但电脑写盘失败，请回电脑端确认移除。',
      phoneFoot: '添加新手机、改外网通道或第三方推送，请回电脑端操作。',
      meFailed: '读不到这台手机的连接信息',
      handoffBtn: '生成主屏交接码',
      handoffHint: '把 DSH 添加到主屏幕后从主屏打开，输入这 6 位数字就能直接连上。',
      handoffLeft: '%t 内有效 · 只能用一次',
      handoffExpired: '交接码过期了',
      handoffAgain: '再生成一个',
      handoffFailed: '交接码没生成出来：%e',
      copyCode: '复制',
      copyFailed: '复制失败，请长按上方数字手动复制',
      copyLinkFailed: '复制失败，请手动选中上方链接复制',
      phPushTitle: '推送到这台手机',
      phPushHint: '任务跑完、等你批准或回答时，这台手机直接弹系统通知。',
      phPushOn: '已开启',
      phPushOff: '未开启',
      phPushStale: '订阅已失效，重新开启一次就好。',
      phPushTest: '发一条测试通知',
      phPushSent: '已发出，稍等几秒看通知',
      phPushRate: '发得太快了，10 秒后再试',
      phPushFailed: '没发出去：%e',
      phPushEnabling: '正在开启…',
      phPushEnabled: '通知已开启',
      phPushDisabled: '已关闭这台手机的通知',
      phPushErr: '没开成功：%e',
      phPushOffErr: '没关成功：%e，请重试',
      phPushErr_denied: '通知被拒绝了：到系统设置里允许通知，再回来开启。',
      phPushErr_dismissed: '还没允许通知，想开的时候再点一次。',
      phPushErr_https: '要用外网（https）地址打开才能开启通知。',
      phQuickHint: '现在用的是临时外网地址：电脑重启后地址会变，需要重新扫码、再开一次通知。',
      st_insecure: '通知需要外网（https）地址。回电脑用外网二维码重新扫码后再开启。',
      st_inapp: '在微信等 App 里打开的页面收不到通知：点右上角「…」选「在浏览器打开」。',
      st_ios_old: '网页通知需要 iOS 16.4 或更新的系统，升级后再来开启。',
      st_unsupported: '这个浏览器不支持网页通知，换 Safari 或 Chrome 试试。',
      st_denied: '通知被拒绝了：到系统「设置 → 通知」里允许（iPhone 找主屏上的 DSH），再回来开启。',
      homeTitle: 'iPhone 先把 DSH 添加到主屏幕',
      home1: '点 Safari 底部的「分享」',
      home2: '往下找「添加到主屏幕」',
      home3: '从主屏打开 DSH，输入上面生成的 6 位交接码',
    }
    const en = {
      lang: 'en',
      checking: 'Checking…',
      enable: 'Phone access',
      enableHint: 'Turn it on and scan with your phone to use this computer\'s DSH in the phone browser.',
      summaryOff: 'Off: turn it on and scan with your phone',
      summaryOn: 'On · %n phone(s)',
      summaryOnNone: 'On, no phone paired yet',
      summaryPush: ' · push %n',
      chipOnline: '%n online',
      chipNoneOnline: 'No phone online',
      chipPush: 'Push %n',
      chipWake: 'Staying awake',
      scan: 'Scan with your phone camera',
      step1: 'Point your phone camera at the code',
      step2: 'Tap the link to open DSH in the phone browser',
      step3: 'For task notifications, turn them on under Plugins → Mobile on the phone (iPhone: add to Home Screen first)',
      codeLeft: 'Expires in %t · works once',
      codeExpired: 'This code expired',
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
      copied: 'Copied',
      copiedHint: 'Copied. Open it on your phone within 10 minutes; it works once.',
      phoneOnline: 'Phone connected: %s',
      phoneWaiting: 'Waiting for a phone to scan',
      phonePaired: '%n phone(s) paired; they connect when the page is opened',
      online: 'Online',
      manage: 'Manage: Plugins → Mobile',
      devices: 'Paired devices',
      noDevices: 'No phone paired yet. Scan the code above and it shows up here.',
      devPush: 'Native push on',
      viaLan: 'Wi-Fi',
      viaTunnel: 'Anywhere',
      viaLocal: 'Local',
      justNow: 'Active now',
      minutesAgo: '%n min ago',
      hoursAgo: '%n h ago',
      daysAgo: '%n d ago',
      remove: 'Remove',
      removeAll: 'Remove all',
      removeAllConfirm: 'Tap again to remove all',
      removed: 'Removed; that phone is disconnected now',
      rename: 'Rename',
      renamed: 'Renamed',
      namePlaceholder: 'Name of this phone',
      cancel: 'Cancel',
      save: 'Save',
      saved: 'Saved',
      connTitle: 'Connection & power',
      connSummary: '%m · Stay awake: %w',
      tunnelSection: 'Outside access',
      wakeTitle: 'Keep the computer awake',
      wakeSub: 'Only prevents idle sleep; closing the lid still sleeps',
      wakeRunning: 'While tasks run',
      wakeAlways: 'Always',
      wakeOff: 'Off',
      wakeActive: 'Active',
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
      notifyTitle: 'Notifications',
      notifyHint: 'Get notified when a task finishes, fails, or waits for your approval or answer. Tap to open that session.',
      wpTitle: 'Browser push',
      wpRecommended: 'Recommended',
      wpHint: 'System notifications right on the phone, no extra app needed.',
      wpNone: 'No device yet. On the phone, open DSH → Plugins → Mobile and turn on "Push to this phone". On iPhone, add DSH to the Home Screen first.',
      wpCount: '%n on',
      wpStale: 'Expired',
      wpStaleHint: 'Turn it on again on that phone',
      wpRemoved: 'Subscription removed',
      wpTest: 'Send a test',
      wpSent: 'Sent — check your phone',
      wpLan: 'Browser push needs outside (https) access: pick an outside mode under Connection & power below.',
      wpTunnelOff: 'Outside access is not connected yet; push works once it is.',
      wpQuick: 'Subscriptions stop working when the temporary tunnel changes address; for long-term push, set up a fixed domain.',
      wpLastFail: 'Last push failed: %e',
      wpLastOk: 'Last push: %a',
      br_fcm: 'Chrome',
      br_apple: 'Safari',
      br_mozilla: 'Firefox',
      br_wns: 'Edge',
      br_other: 'Browser',
      hookTitle: 'Third-party push',
      push: 'Push URL',
      pushHint: 'Paste a Bark / ntfy / bot URL, or a ServerChan SendKey.',
      pushPlaceholder: 'e.g. https://ntfy.sh/your-topic',
      pushTest: 'Send a test',
      pushSaveFirst: 'Save before testing',
      pushSaved: 'Saved',
      pushSent: 'Sent — check your phone',
      eventsTitle: 'When to notify',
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
      popPush: 'Push on for %n',
      popPushNone: 'No push yet',
      phoneCardTitle: 'This phone',
      phoneConnected: 'Connected',
      phoneSummary: 'Connected on this phone',
      phoneReconnect: 'Reconnect',
      phoneLogout: 'Sign this phone out',
      phoneLogoutConfirm: 'Tap again to confirm',
      phoneLeaving: 'Signing out…',
      phoneLogoutFailed: 'Sign-out failed; try again',
      phoneLogoutNotSaved: 'Signed out here, but the computer could not save the change; remove this phone on your computer.',
      phoneFoot: 'To add a phone or change outside access and third-party push, use DSH on the computer.',
      meFailed: 'Could not read this phone\'s connection',
      handoffBtn: 'Get Home Screen code',
      handoffHint: 'Add DSH to the Home Screen, open it from there, and enter these 6 digits to connect.',
      handoffLeft: 'Valid for %t · works once',
      handoffExpired: 'The code expired',
      handoffAgain: 'Get a new code',
      handoffFailed: 'Could not create a code: %e',
      copyCode: 'Copy',
      copyFailed: 'Could not copy. Press and hold the digits above to copy them.',
      copyLinkFailed: 'Could not copy. Select the link above and copy it by hand.',
      phPushTitle: 'Push to this phone',
      phPushHint: 'A system notification on this phone when a task finishes or waits for your approval or answer.',
      phPushOn: 'On',
      phPushOff: 'Off',
      phPushStale: 'The subscription expired; turn it on again.',
      phPushTest: 'Send a test notification',
      phPushSent: 'Sent — it should arrive in a few seconds',
      phPushRate: 'Too fast; try again in 10 seconds',
      phPushFailed: 'Not delivered: %e',
      phPushEnabling: 'Turning on…',
      phPushEnabled: 'Notifications are on',
      phPushDisabled: 'Notifications are off for this phone',
      phPushErr: 'Could not turn it on: %e',
      phPushOffErr: 'Could not turn it off: %e. Try again.',
      phPushErr_denied: 'Notifications are blocked: allow them in system settings, then try again.',
      phPushErr_dismissed: 'Notifications were not allowed; tap again whenever you are ready.',
      phPushErr_https: 'Notifications need the outside (https) address.',
      phQuickHint: 'This is a temporary outside address: after the computer restarts it changes, and you need to scan again and turn notifications on again.',
      st_insecure: 'Notifications need the outside (https) address. Scan the outside QR code on your computer, then turn them on.',
      st_inapp: 'Pages opened inside apps like WeChat cannot get notifications: tap "…" and choose Open in Browser.',
      st_ios_old: 'Web notifications need iOS 16.4 or later. Update iOS, then come back.',
      st_unsupported: 'This browser does not support web notifications. Try Safari or Chrome.',
      st_denied: 'Notifications are blocked: allow them in Settings → Notifications (on iPhone, find DSH from the Home Screen), then come back.',
      homeTitle: 'On iPhone, add DSH to the Home Screen first',
      home1: 'Tap Share at the bottom of Safari',
      home2: 'Choose "Add to Home Screen"',
      home3: 'Open DSH from the Home Screen and enter the 6-digit code above',
    }

    const fmt = (s, vars) => String(s).replace(/%([a-z])/g, (m, k) => (vars && k in vars ? String(vars[k]) : m))
    // 手机上打开的页面（网关插的 boot.js 打的标记）：设置接口网关不给手机用，这里也就不去读
    const onPhone = () => typeof document !== 'undefined' && !!document.documentElement && document.documentElement.hasAttribute('data-dsh-mobile')
    const pushBridge = () => (typeof window !== 'undefined' && window.__dshmPush) || null

    const CSS = `
.dmb{--dmb-accent:var(--dsw-alias-link,#4D6BFE);--dmb-ok:var(--dsw-alias-state-success-primary,#34c759);--dmb-warn:var(--dsw-alias-state-warn-primary,#ff9f0a);--dmb-err:var(--dsw-alias-state-error-primary,#ff453a);
 --dmb-line:var(--dsw-alias-border-l2,rgba(127,127,127,.18));--dmb-line1:var(--dsw-alias-border-l1,rgba(127,127,127,.1));--dmb-tile:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.08));--dmb-hover:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1));
 --dmb-sub:var(--dsw-alias-label-secondary);--dmb-mute:var(--dsw-alias-label-tertiary);
 --dmb-ok-ink:#147a3c;--dmb-warn-ink:#9a5a00;--dmb-accent-ink:#2f4de0;
 display:grid;gap:14px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
@media (prefers-color-scheme:dark){.dmb{--dmb-ok-ink:var(--dmb-ok);--dmb-warn-ink:var(--dmb-warn);--dmb-accent-ink:color-mix(in srgb,var(--dmb-accent) 70%,#fff)}}
@supports (color:light-dark(#000,#fff)){.dmb{--dmb-ok-ink:light-dark(#147a3c,var(--dmb-ok));--dmb-warn-ink:light-dark(#9a5a00,var(--dmb-warn));--dmb-accent-ink:light-dark(#2f4de0,color-mix(in srgb,var(--dmb-accent) 70%,#fff))}}
:is(.dark,[data-theme=dark]) .dmb{--dmb-ok-ink:var(--dmb-ok);--dmb-warn-ink:var(--dmb-warn);--dmb-accent-ink:color-mix(in srgb,var(--dmb-accent) 70%,#fff)}
.dmb *{box-sizing:border-box}
.dmb-card{border:1px solid var(--dsw-alias-settings-card-stroke,var(--dmb-line));background:var(--dsw-alias-settings-card-fill,transparent);border-radius:14px;overflow:hidden}
.dmb-sec{padding:14px 16px;display:grid;gap:10px}
.dmb-sec+.dmb-sec{border-top:1px solid var(--dmb-line1)}
.dmb-hd{display:flex;align-items:flex-start;gap:12px}
.dmb-main{flex:1;min-width:0;display:grid;gap:3px}
.dmb-title{font-weight:600;font-size:13.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dmb-stitle{font-weight:600;font-size:12px;color:var(--dmb-sub);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dmb-sub{color:var(--dmb-sub);font-size:12px}
.dmb-hint{color:var(--dmb-mute);font-size:12px;margin:0}
.dmb-tile{flex:none;width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:var(--dmb-tile);color:var(--dmb-sub)}
.dmb-tile svg{width:17px;height:17px}
.dmb-tile[data-tone=accent]{background:color-mix(in srgb,var(--dmb-accent) 13%,transparent);color:var(--dmb-accent)}
.dmb-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.dmb-chip{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:600;line-height:18px;padding:0 8px;border-radius:999px;background:var(--dmb-hover);color:var(--dmb-sub);white-space:nowrap}
.dmb-chip svg{width:11px;height:11px}
.dmb-chip[data-tone=ok]{background:color-mix(in srgb,var(--dmb-ok) 15%,transparent);color:var(--dmb-ok-ink)}
.dmb-chip[data-tone=wait],.dmb-chip[data-tone=warn]{background:color-mix(in srgb,var(--dmb-warn) 16%,transparent);color:var(--dmb-warn-ink)}
.dmb-chip[data-tone=accent]{background:color-mix(in srgb,var(--dmb-accent) 14%,transparent);color:var(--dmb-accent-ink)}
.dmb-dot{position:relative;width:8px;height:8px;border-radius:50%;flex:none;background:var(--dmb-mute)}
.dmb-dot[data-s=on]{background:var(--dmb-ok)}
.dmb-dot[data-s=wait]{background:var(--dmb-warn)}
.dmb-dot[data-pulse]::after{content:"";position:absolute;inset:0;border-radius:50%;background:inherit;animation:dmb-pulse 2s ease-out infinite}
.dmb-hd>.dmb-dot{margin-top:6px}
@keyframes dmb-pulse{0%{transform:scale(1);opacity:.6}80%,100%{transform:scale(2.6);opacity:0}}
.dmb-switch{flex:none;margin-top:1px}
.dmb-note{font-size:12px;padding:8px 12px;border-radius:10px;background:color-mix(in srgb,var(--dmb-warn) 12%,transparent);color:var(--dsw-alias-label-primary)}
.dmb-note[data-tone=ok]{background:color-mix(in srgb,var(--dmb-ok) 12%,transparent)}
.dmb-note[data-tone=err]{background:color-mix(in srgb,var(--dmb-err) 12%,transparent)}
.dmb-note[data-tone=info]{background:var(--dmb-tile);color:var(--dmb-sub)}
.dmb-foot{display:flex;gap:10px;align-items:center;color:var(--dmb-mute);font-size:12px}
.dmb-foot a{color:var(--dmb-accent);text-decoration:none}
.dmb-foot a:hover{text-decoration:underline}
.dmb-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;font:inherit;font-size:12px;font-weight:500;min-height:28px;padding:0 12px;border-radius:8px;border:1px solid var(--dmb-line);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;white-space:nowrap;transition:background-color .15s,border-color .15s,color .15s}
.dmb-btn svg{width:13px;height:13px}
.dmb-btn:hover:not(:disabled){background:var(--dmb-hover)}
.dmb-btn:disabled{opacity:.45;cursor:default}
.dmb-btn[data-primary]{background:var(--dsw-alias-button-primary-fill,var(--dmb-accent));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff);font-weight:600}
.dmb-btn[data-primary]:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,color-mix(in srgb,var(--dmb-accent) 88%,#000))}
.dmb-btn[data-tone=danger]{color:var(--dmb-err);border-color:color-mix(in srgb,var(--dmb-err) 28%,transparent)}
.dmb-btn[data-tone=danger]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,color-mix(in srgb,var(--dmb-err) 10%,transparent))}
.dmb-btn[data-tone=danger][data-armed]{background:color-mix(in srgb,var(--dmb-err) 14%,transparent)}
.dmb-btn[data-ghost]{border-color:transparent;color:var(--dmb-sub)}
.dmb-btn[data-ghost]:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.dmb-ok-ic{color:var(--dmb-ok)}
.dmb-btns{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.dmb :focus-visible{outline:2px solid var(--dmb-accent);outline-offset:2px}
.dmb-scan{display:flex;flex-wrap:wrap;gap:20px;align-items:center}
.dmb-qrcol{flex:none;display:grid;gap:8px;justify-items:center}
.dmb-qrbox{position:relative;width:208px;height:208px;padding:4px;border-radius:22px;flex:none}
.dmb-qr{width:100%;height:100%;border-radius:18px;background:#fff;padding:12px;box-shadow:0 1px 2px rgba(0,0,0,.08),0 0 0 .5px rgba(0,0,0,.06)}
.dmb-qr svg{display:block;width:100%;height:100%}
.dmb-qrover{position:absolute;inset:4px;border-radius:18px;display:grid;place-content:center;justify-items:center;gap:10px;padding:12px;text-align:center;font-weight:600;color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 88%,transparent);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px)}
.dmb-qrover svg{width:22px;height:22px;color:var(--dmb-warn)}
.dmb-left{font-size:11.5px;color:var(--dmb-mute);font-variant-numeric:tabular-nums}
.dmb-left[data-low]{color:var(--dmb-warn-ink)}
.dmb-side{flex:1;min-width:220px;display:grid;gap:10px}
.dmb-steps{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.dmb-steps li{display:flex;gap:10px;align-items:flex-start;font-size:12.5px;color:var(--dsw-alias-label-primary)}
.dmb-num{flex:none;width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font-size:10.5px;font-weight:700;background:color-mix(in srgb,var(--dmb-accent) 14%,transparent);color:var(--dmb-accent);margin-top:1px;font-variant-numeric:tabular-nums}
.dmb-url{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;color:var(--dmb-sub);word-break:break-all;user-select:all;padding:6px 10px;border-radius:8px;background:var(--dmb-tile)}
.dmb-live{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dmb-sub)}
.dmb-list{display:grid}
.dmb-item{display:flex;align-items:center;gap:12px;padding:10px 0}
.dmb-item+.dmb-item{border-top:1px solid var(--dmb-line1)}
.dmb-item .dmb-main{gap:1px}
.dmb-name{font-weight:600;display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.dmb-meta{display:flex;align-items:center;gap:6px;color:var(--dmb-mute);font-size:12px;flex-wrap:wrap}
.dmb-tag{font-size:10.5px;font-weight:600;line-height:16px;padding:0 6px;border-radius:5px;border:1px solid var(--dmb-line);color:var(--dmb-sub)}
.dmb-bell{display:inline-grid;place-items:center;width:18px;height:18px;border-radius:50%;background:color-mix(in srgb,var(--dmb-accent) 14%,transparent);color:var(--dmb-accent)}
.dmb-bell svg{width:11px;height:11px}
.dmb-inrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dmb-input{flex:1;min-width:180px;font:inherit;font-size:12.5px;min-height:30px;padding:4px 10px;border-radius:8px;border:1px solid var(--dmb-line);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary);outline:none;transition:border-color .15s,box-shadow .15s}
.dmb-input:focus{border-color:var(--dmb-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--dmb-accent) 18%,transparent)}
.dmb-row{display:flex;align-items:center;gap:12px}
.dmb-row .dmb-main{font-size:12.5px}
.dmb-seg{flex:none;display:inline-flex;padding:2px;gap:2px;border-radius:9px;background:var(--dmb-tile)}
.dmb-segbtn{font:inherit;font-size:12px;min-height:26px;padding:0 10px;border:0;border-radius:7px;background:transparent;color:var(--dmb-sub);cursor:pointer;white-space:nowrap}
.dmb-segbtn[data-on]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.1),0 0 0 .5px var(--dmb-line)}
.dmb-segbtn:disabled,.dmb-segbtn[aria-disabled=true]{opacity:.45;cursor:default}
.dmb-adv>summary{list-style:none;cursor:pointer;position:relative;padding-right:40px}
.dmb-adv>summary::-webkit-details-marker{display:none}
.dmb-adv>summary::after{content:"";position:absolute;right:20px;top:50%;width:6px;height:6px;margin-top:-5px;border-right:1.5px solid var(--dmb-mute);border-bottom:1.5px solid var(--dmb-mute);transform:rotate(45deg);transition:transform .2s}
.dmb-adv[open]>summary::after{margin-top:-1px;transform:rotate(-135deg)}
.dmb-adv>summary:hover{background:var(--dmb-hover)}
.dmb-modes{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px}
.dmb-mcard{display:grid;gap:2px;text-align:left;font:inherit;color:inherit;padding:10px 12px;border-radius:10px;border:1px solid var(--dmb-line);background:transparent;cursor:pointer;transition:border-color .15s,background-color .15s}
.dmb-mcard:hover:not(:disabled){background:var(--dmb-hover)}
.dmb-mcard[data-on]{border-color:var(--dmb-accent);background:color-mix(in srgb,var(--dmb-accent) 6%,transparent)}
.dmb-mcard:disabled,.dmb-mcard[aria-disabled=true]{opacity:.5;cursor:default}
.dmb-mhead{display:flex;align-items:center;gap:8px;font-weight:600;font-size:12.5px}
.dmb-radio{width:14px;height:14px;flex:none;border-radius:50%;border:1.5px solid var(--dmb-mute)}
.dmb-radio[data-on]{border-color:var(--dmb-accent);background:radial-gradient(circle,var(--dmb-accent) 0 3.5px,transparent 4px)}
.dmb-mcard .dmb-hint{padding-left:22px}
.dmb-form{display:grid;gap:8px;padding:12px;border-radius:10px;background:var(--dmb-tile)}
.dmb-hbtn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dmb-sub,var(--dsw-alias-label-secondary));cursor:pointer;position:relative;padding:0}
.dmb-hbtn:hover,.dmb-hbtn[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary)}
.dmb-hbtn svg{width:16px;height:16px}
.dmb-hbtn[data-s]::after{content:"";position:absolute;right:5px;top:5px;width:6px;height:6px;border-radius:50%;box-shadow:0 0 0 1.5px var(--dsw-alias-bg-base,transparent)}
.dmb-hbtn[data-s=on]::after{background:var(--dsw-alias-state-success-primary,#34c759)}
.dmb-hbtn[data-s=wait]::after{background:var(--dsw-alias-state-warn-primary,#ff9f0a)}
.dmb-hbtn:focus-visible{outline:2px solid var(--dsw-alias-link,#4D6BFE);outline-offset:1px}
.dmb-pop{position:fixed;z-index:1100;width:320px;max-width:calc(100vw - 16px);overflow:auto;padding:0;border:0;border-radius:var(--dsw-radius-panel,14px);background:var(--dsw-alias-bg-layer-2,#2c2c2e);--dsw-elevation-stroke-color:var(--dsw-alias-border-l2);box-shadow:var(--dsw-elevation-prominent,0 12px 40px rgba(0,0,0,.3));gap:0}
.dmb-pop .dmb-sec{padding:14px}
.dmb-pophd{display:flex;align-items:center;gap:10px}
.dmb-pophd .dmb-title{flex:1}
.dmb-popqr{display:grid;justify-items:center;gap:8px}
.dmb-pop .dmb-qrbox{width:208px;height:208px}
.dmb-popfoot{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dmb-mute);background:var(--dmb-tile)}
.dmb-popfoot svg{width:13px;height:13px;flex:none}
.dmb-code{font:700 30px/1.1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.14em;font-variant-numeric:tabular-nums;-webkit-user-select:all;user-select:all;text-align:center}
.dmb-codebox{display:grid;gap:8px;justify-items:center;padding:14px;border-radius:12px;background:var(--dmb-tile)}
.dmb-guide{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.dmb-guide li{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:12px;background:var(--dmb-tile);font-size:13px}
.dmb-guide .dmb-num{width:22px;height:22px;font-size:12px;margin:0;background:var(--dmb-accent);color:var(--dsw-alias-label-on-color,#fff)}
.dmb-guide svg{width:18px;height:18px;flex:none;color:var(--dmb-accent);margin-left:auto}
.dmb-phone{font-size:14px}
.dmb-phone .dmb-sec{padding:14px}
.dmb-phone .dmb-title{font-size:15px}
.dmb-phone .dmb-hint,.dmb-phone .dmb-sub{font-size:13px}
.dmb-phone .dmb-note{font-size:13px}
.dmb-phone button,.dmb-phone .dmb-btn{min-height:44px;font-size:14px}
.dmb-phone .dmb-btns>*{flex:1 1 auto}
.dmb-phone .dmb-switch{min-height:44px;display:inline-flex;align-items:center}
@media (prefers-reduced-motion:reduce){.dmb *,.dmb *::before,.dmb *::after{animation:none!important;transition:none!important}}`
    function ensureCss() {
      if (typeof document === 'undefined' || document.querySelector('style[data-plugin-css="dsh-mobile"]')) return
      const tag = document.createElement('style')
      tag.dataset.plugin = PKG
      tag.dataset.pluginCss = 'dsh-mobile'
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    // ── 小零件 ───────────────────────────────────────────────────────────

    function Svg({ d, size, fill, children }) {
      const paths = (Array.isArray(d) ? d : d ? [d] : []).map((p, i) => h('path', { key: i, d: p }))
      return h('svg', { viewBox: '0 0 24 24', width: size || 16, height: size || 16, fill: fill || 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false' }, paths, children)
    }
    const I = {
      phone: () => h(Svg, null, h('rect', { x: 6.5, y: 2.75, width: 11, height: 18.5, rx: 2.5 }), h('path', { d: 'M10.5 18h3' })),
      tablet: () => h(Svg, null, h('rect', { x: 4.5, y: 3, width: 15, height: 18, rx: 2.5 }), h('path', { d: 'M11 18h2' })),
      computer: () => h(Svg, { d: ['M8 20h8', 'M12 16.5V20'] }, h('rect', { x: 3, y: 4.5, width: 18, height: 12, rx: 2 })),
      bell: () => h(Svg, { d: ['M6 9.5a6 6 0 1 1 12 0c0 4.4 1.8 6 1.8 6H4.2S6 13.9 6 9.5Z', 'M10 19a2 2 0 0 0 4 0'] }),
      check: () => h(Svg, { d: 'M5 12.5l4.2 4.2L19 7' }),
      clock: () => h(Svg, { d: 'M12 7.5V12l3 2' }, h('circle', { cx: 12, cy: 12, r: 8.5 })),
      globe: () => h(Svg, { d: ['M3.5 12h17', 'M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5Z'] }, h('circle', { cx: 12, cy: 12, r: 8.5 })),
      share: () => h(Svg, { d: ['M12 3.5v11', 'M8.2 7.2L12 3.5l3.8 3.7', 'M8 10.5H6.5A1.5 1.5 0 0 0 5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7a1.5 1.5 0 0 0-1.5-1.5H16'] }),
      addHome: () => h(Svg, { d: 'M12 8.5v7M8.5 12h7' }, h('rect', { x: 4, y: 4, width: 16, height: 16, rx: 4 })),
      key: () => h(Svg, { d: 'M8 12h.01M12 12h.01M16 12h.01' }, h('rect', { x: 4, y: 7, width: 16, height: 10, rx: 2.5 })),
      warn: () => h(Svg, { d: ['M12 4 2.8 19.5h18.4L12 4Z', 'M12 10v4.5', 'M12 17.2h.01'] }),
      chrome: () => h(Svg, { d: ['M12 8.5h8', 'M8.97 13.75 4.95 6.8', 'M15.03 13.75 11 20.7'] }, h('circle', { cx: 12, cy: 12, r: 8.5 }), h('circle', { cx: 12, cy: 12, r: 3.5 })),
      safari: () => h(Svg, { d: 'M15.6 8.4 13.4 13.4 8.4 15.6 10.6 10.6Z' }, h('circle', { cx: 12, cy: 12, r: 8.5 })),
      window: () => h(Svg, { d: ['M3.5 9h17', 'M7 6.5h.01', 'M9.5 6.5h.01'] }, h('rect', { x: 3.5, y: 4, width: 17, height: 16, rx: 2.5 })),
      power: () => h(Svg, { d: ['M12 3.5v8', 'M6.5 6.8a7.5 7.5 0 1 0 11 0'] }),
    }

    function Toggle({ checked, disabled, label, onChange }) {
      if (UI.Switch) return h('span', { className: 'dmb-switch' }, h(UI.Switch, { checked, disabled, label, onChange }))
      return h('input', { className: 'dmb-switch', type: 'checkbox', role: 'switch', 'aria-label': label, checked, disabled, onChange: (e) => onChange(e.target.checked) })
    }
    /** 普通按钮优先用官方 UI.Button；危险态 / 幽灵态 / 带对勾这类官方没有的样式用自己的 */
    function Btn({ onClick, disabled, children, primary, tone, ghost, armed, label }) {
      if (UI.Button && !tone && !ghost) return h(UI.Button, { variant: primary ? 'primary' : 'outline', size: 'sm', disabled, onClick, 'aria-label': label }, children)
      return h('button', {
        type: 'button',
        className: 'dmb-btn',
        'data-primary': primary ? '' : undefined,
        'data-tone': tone || undefined,
        'data-ghost': ghost ? '' : undefined,
        'data-armed': armed ? '' : undefined,
        'aria-label': label,
        disabled,
        onClick,
      }, children)
    }
    const Chip = ({ tone, icon, children }) => h('span', { className: 'dmb-chip', 'data-tone': tone }, icon ? h(icon) : null, children)
    const Dot = ({ s, pulse }) => h('span', { className: 'dmb-dot', 'data-s': s, 'data-pulse': pulse ? '' : undefined, 'aria-hidden': true })

    function Qr({ qr, label }) {
      return h('div', { className: 'dmb-qr', role: 'img', 'aria-label': label },
        h('svg', { viewBox: `0 0 ${qr.size} ${qr.size}`, shapeRendering: 'crispEdges' },
          h('rect', { width: qr.size, height: qr.size, fill: '#fff' }),
          h('path', { d: qr.path, fill: '#111' })))
    }

    /** 每秒（或 ms）重画一次：倒计时用；active=false 时不开定时器 */
    function useNow(ms, active) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        if (!active) return undefined
        setNow(Date.now())
        const x = setInterval(() => setNow(Date.now()), ms)
        return () => clearInterval(x)
      }, [ms, active])
      return active ? now : Date.now()
    }
    const mmss = (ms) => {
      const s = Math.max(0, Math.ceil(ms / 1000))
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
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
      // 版本号：每次操作（act）或切换模式都 +1；发出时记下的版本对不上，回来的旧轮询结果直接丢掉
      const genRef = useRef(0)
      // 在途的那个 GET（同一时刻最多一个）；actingRef：有操作在途时不轮询，免得拿到操作前的旧状态
      const loadingRef = useRef(null)
      const actingRef = useRef(0)
      const load = useCallback(async () => {
        if (loadingRef.current || actingRef.current > 0) return
        const token = {}
        loadingRef.current = token
        const gen = genRef.current
        try {
          const s = await fetchState(null, summary)
          if (alive.current && gen === genRef.current) { setState(s); setFull(!summary); setError('') }
        } catch (e) {
          if (alive.current && gen === genRef.current) setError(String((e && e.message) || e))
        } finally {
          if (loadingRef.current === token) loadingRef.current = null
        }
      }, [summary])
      useEffect(() => {
        alive.current = true
        genRef.current++ // 换了模式（收起 / 展开）：上一个模式还在路上的结果作废
        loadingRef.current = null
        load()
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') load()
        }, interval)
        return () => { alive.current = false; clearInterval(timer) }
      }, [load, interval])
      const act = useCallback(async (action) => {
        const gen = ++genRef.current
        actingRef.current++
        try {
          const s = await fetchState(action)
          if (alive.current && gen === genRef.current) { setState(s); setFull(true) }
          return s
        } finally {
          actingRef.current--
        }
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
    const deviceKind = (name) => (/iPad|平板|Tablet/i.test(name || '') ? 'tablet' : /^(Mac|Windows|Linux)\b/.test(name || '') ? 'computer' : 'phone')
    const browserIcon = (b) => (b === 'apple' ? I.safari : b === 'fcm' ? I.chrome : b === 'wns' ? I.window : I.globe)
    const modeName = (t, m) => ({ quick: t('modeQuick'), named: t('modeNamed'), custom: t('modeCustom'), lan: t('modeLan') }[m] || t('modeQuick'))
    const wakeName = (t, m) => ({ running: t('wakeRunning'), always: t('wakeAlways'), off: t('wakeOff') }[m] || t('wakeRunning'))

    /** 现在该给哪个码、配什么标签和说明：设置页和顶栏弹窗共用 */
    function scanInfo(t, state) {
      const tun = state.tunnel || {}
      const lan = state.lan || {}
      const outside = !!tun.on && tun.mode !== 'lan'
      const needsCloudflared = tun.mode === 'quick' || tun.mode === 'named'
      const ready = outside && tun.state === 'on' && !!(tun.qr || tun.url || tun.base)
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
    /** 开着原生推送的手机台数：优先 deviceCount；没有就用未失效订阅按 deviceId 去重；摘要模式没有订阅明细时看设备上的 push 数 */
    const pushCountOf = (state) => {
      const wp = state && state.webpush
      if (wp && typeof wp.deviceCount === 'number') return wp.deviceCount
      const subs = wp && Array.isArray(wp.subs) ? wp.subs : []
      if (subs.length) {
        const ids = new Set()
        for (const s of subs) if (s && !s.stale) ids.add(s.deviceId || s.id)
        return ids.size
      }
      if (wp && wp.count === 0) return 0
      return state && state.devices ? state.devices.reduce((n, d) => n + (d.push > 0 ? 1 : 0), 0) : 0
    }

    /** 复制到剪贴板：resolve(true) 才是真复制上了；clipboard 不行退回 execCommand，再不行 resolve(false) */
    function copyText(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          return Promise.resolve(navigator.clipboard.writeText(text)).then(() => true, () => legacyCopy(text))
        }
      } catch (e) { /* 走老办法 */ }
      return Promise.resolve(legacyCopy(text))
    }
    function legacyCopy(text) {
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.setAttribute('readonly', '')
        ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0'
        document.body.appendChild(ta)
        let ok = false
        try { ta.select(); ok = document.execCommand('copy') === true } finally { try { ta.remove() } catch (e) { /* 忽略 */ } }
        return ok
      } catch (e) { return false }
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

    /** 点一下变「再点一次确认」，4 秒不点自动收回 */
    function useArmed() {
      const [armed, setArmed] = useState(false)
      useEffect(() => {
        if (!armed) return undefined
        const x = setTimeout(() => setArmed(false), 4000)
        return () => clearTimeout(x)
      }, [armed])
      return [armed, setArmed]
    }

    /** 连接状态一行：手机已连接 / 已配对等打开 / 等待扫码 */
    function LiveLine({ t, state }) {
      const on = onlineOf(state)
      const paired = (state.devices || []).length
      const sep = t('lang') === 'zh' ? '、' : ', '
      const text = on.length ? fmt(t('phoneOnline'), { s: on.map((d) => d.name).join(sep) })
        : paired ? fmt(t('phonePaired'), { n: paired }) : t('phoneWaiting')
      return h('div', { className: 'dmb-live' }, h(Dot, { s: on.length ? 'on' : 'wait', pulse: on.length > 0 }), text)
    }

    /** 二维码 + 剩余时间环：环跟着有效期一点点缩短，过期了盖一层「换一个」 */
    function QrFrame({ t, qr, expires, ttl, busy, onRefresh }) {
      const now = useNow(1000, !!expires)
      const left = expires ? expires - now : 0
      const total = ttl || 10 * 60 * 1000
      const p = expires ? Math.max(0, Math.min(1, left / total)) : 1
      const expired = !!expires && left <= 0
      const low = !!expires && left > 0 && left < 60 * 1000
      const color = low ? 'var(--dmb-warn)' : 'var(--dmb-accent)'
      const deg = Math.round(p * 360)
      return h('div', { className: 'dmb-qrcol' },
        h('div', {
          className: 'dmb-qrbox',
          'data-expired': expired ? '' : undefined,
          style: { background: `conic-gradient(${color} ${deg}deg, var(--dmb-line) ${deg}deg)` },
        },
        h(Qr, { qr, label: t('scan') }),
        expired ? h('div', { className: 'dmb-qrover' }, h(I.clock), h('span', null, t('codeExpired')), h(Btn, { primary: true, disabled: busy, onClick: onRefresh }, t('newCode'))) : null),
        expires && !expired ? h('div', { className: 'dmb-left', 'data-low': low ? '' : undefined, role: 'timer' }, fmt(t('codeLeft'), { t: mmss(left) })) : null)
    }

    /** 复制链接：成功后按钮上打个对勾 */
    function CopyBtn({ t, text, disabled }) {
      const [copied, setCopied] = useState('')
      useEffect(() => {
        if (!copied) return undefined
        const x = setTimeout(() => setCopied(''), copied === 'ok' ? 2500 : 4000)
        return () => clearTimeout(x)
      }, [copied])
      const ok = copied === 'ok'
      return h(Fragment, null,
        h(Btn, { disabled: disabled || !text, onClick: () => copyText(text).then((done) => setCopied(done ? 'ok' : 'fail'), () => setCopied('fail')), label: ok ? t('copiedHint') : undefined },
          ok ? h('span', { className: 'dmb-ok-ic', style: { display: 'inline-flex' } }, h(I.check)) : null, ok ? t('copied') : t('copy')),
        copied === 'fail' ? h('span', { className: 'dmb-hint', role: 'alert' }, t('copyLinkFailed')) : null)
    }

    /** 二维码 + 三步指引 + 复制 / 换一个 / 重试。compact：顶栏弹窗里的竖排版 */
    function ScanBlock({ t, state, busy, run, compact, full }) {
      if (!full) return h('p', { className: 'dmb-hint' }, t('checking'))
      if (!state.running) return h('p', { className: 'dmb-hint' }, t('starting'))
      const info = scanInfo(t, state)
      if (!info.qr && !info.url) return h('p', { className: 'dmb-hint' }, info.status || t('noLan'))
      const refresh = () => run({ action: 'newCode' })
      const frame = info.qr ? h(QrFrame, { t, qr: info.qr, expires: state.codeExpires, ttl: state.codeTtl, busy, onRefresh: refresh }) : null
      const buttons = h('div', { className: 'dmb-btns' },
        h(CopyBtn, { t, text: info.url, disabled: busy }),
        h(Btn, { disabled: busy, onClick: refresh }, t('newCode')),
        info.retry ? h(Btn, { disabled: busy, onClick: () => run({ action: 'download' }) }, t('retry')) : null)
      if (compact) {
        return h('div', { className: 'dmb-popqr' },
          frame,
          h(LiveLine, { t, state }),
          info.status ? h('p', { className: 'dmb-hint', style: { textAlign: 'center' } }, info.status) : null,
          buttons)
      }
      return h('div', { className: 'dmb-scan' },
        frame,
        h('div', { className: 'dmb-side' },
          h('ol', { className: 'dmb-steps' },
            ['step1', 'step2', 'step3'].map((k, i) => h('li', { key: k }, h('span', { className: 'dmb-num' }, i + 1), h('span', null, t(k))))),
          h(LiveLine, { t, state }),
          info.status ? h('p', { className: 'dmb-hint' }, info.status) : null,
          info.base ? h('div', { className: 'dmb-url' }, info.base) : null,
          buttons))
    }

    // ── 桌面卡 1：状态总览与配对 ────────────────────────────────────────────

    function OverviewCard({ t, state, busy, run, full }) {
      const enabled = !!state.enabled
      const on = onlineOf(state)
      const tun = state.tunnel || {}
      const info = enabled && state.running ? scanInfo(t, state) : null
      const pushN = pushCountOf(state)
      const chips = []
      if (info && info.tag) chips.push(h(Chip, { key: 'via', tone: info.tag.tone }, info.tag.text))
      if (enabled) chips.push(h(Chip, { key: 'on', tone: on.length ? 'ok' : undefined }, on.length ? fmt(t('chipOnline'), { n: on.length }) : t('chipNoneOnline')))
      if (pushN) chips.push(h(Chip, { key: 'push', tone: 'accent', icon: I.bell }, fmt(t('chipPush'), { n: pushN })))
      if (enabled && state.wake && state.wake.active) chips.push(h(Chip, { key: 'wake', icon: I.power }, t('chipWake')))
      return h('section', { className: 'dmb-card', 'aria-label': t('enable') },
        h('div', { className: 'dmb-sec' },
          h('div', { className: 'dmb-hd' },
            h(Dot, { s: !enabled ? 'off' : on.length ? 'on' : 'wait', pulse: enabled && on.length > 0 }),
            h('div', { className: 'dmb-main' },
              h('div', { className: 'dmb-title' }, t('enable')),
              enabled && chips.length ? h('div', { className: 'dmb-chips' }, chips) : h('p', { className: 'dmb-hint' }, t('enableHint'))),
            h(Toggle, { label: t('enable'), checked: enabled, disabled: busy, onChange: (v) => run({ action: 'enable', on: v }) }))),
        enabled ? h('div', { className: 'dmb-sec' }, h(ScanBlock, { t, state, busy, run, full })) : null,
        enabled && tun.portWarning ? h('div', { className: 'dmb-sec' }, h('div', { className: 'dmb-note', 'data-tone': 'warn' }, tun.portWarning)) : null)
    }

    // ── 桌面卡 2：通知中心（原生推送 + 第三方推送 + 共用事件开关）──────────────────

    function SubRow({ t, s, busy, run }) {
      const Icon = browserIcon(s.browser)
      const meta = [t(`br_${['fcm', 'apple', 'mozilla', 'wns'].includes(s.browser) ? s.browser : 'other'}`)]
      if (s.lastOk) meta.push(fmt(t('wpLastOk'), { a: ago(t, s.lastOk) }))
      return h('div', { className: 'dmb-item' },
        h('span', { className: 'dmb-tile' }, h(Icon)),
        h('div', { className: 'dmb-main' },
          h('div', { className: 'dmb-name' }, s.deviceName || t('br_other'), s.stale ? h(Chip, { tone: 'warn', icon: I.warn }, t('wpStale')) : null),
          h('div', { className: 'dmb-meta' }, s.stale ? t('wpStaleHint') : meta.join(' · '))),
        h(Btn, { ghost: true, disabled: busy, onClick: () => run({ action: 'webpushRemove', id: s.id }, t('wpRemoved')) }, t('remove')))
    }

    function NotifyCard({ t, state, busy, run }) {
      const wp = state.webpush || { available: false, reason: 'lan', subs: [], count: 0 }
      const p = state.push || {}
      const subs = wp.subs || []
      const count = pushCountOf(state)
      const [url, setUrl] = useState(p.url || '')
      const [editing, setEditing] = useState(false)
      useEffect(() => { if (!editing) setUrl(p.url || '') }, [p.url, editing])
      const dirty = url.trim() !== (p.url || '')
      const kind = p.kind && p.kind !== 'invalid' ? t(`kind_${p.kind}`) : ''
      const save = () => run({ action: 'push', url: url.trim() }, t('pushSaved')).then((done) => { if (done) setEditing(false) })
      const hookFail = p.last && !p.last.ok ? fmt(t('pushLastFail'), { e: p.last.error || '?' }) : ''
      const wpFail = wp.last && !wp.last.ok && count ? fmt(t('wpLastFail'), { e: wp.last.error || '?' }) : ''
      const events = count > 0 || !!p.url
      const unavailable = wp.available === false ? (wp.reason === 'tunnel-off' ? t('wpTunnelOff') : t('wpLan')) : ''
      return h('section', { className: 'dmb-card', 'aria-label': t('notifyTitle') },
        h('div', { className: 'dmb-sec' },
          h('div', { className: 'dmb-hd' },
            h('span', { className: 'dmb-tile', 'data-tone': 'accent' }, h(I.bell)),
            h('div', { className: 'dmb-main' },
              h('div', { className: 'dmb-title' }, t('notifyTitle')),
              h('p', { className: 'dmb-hint' }, t('notifyHint'))))),
        // 浏览器原生推送
        h('div', { className: 'dmb-sec', 'data-part': 'webpush' },
          h('div', { className: 'dmb-hd' },
            h('div', { className: 'dmb-main' },
              h('div', { className: 'dmb-title' }, t('wpTitle'), h(Chip, { tone: 'accent' }, t('wpRecommended')), count ? h(Chip, { tone: 'ok' }, fmt(t('wpCount'), { n: count })) : null),
              h('p', { className: 'dmb-hint' }, t('wpHint'))),
            count ? h(Btn, { disabled: busy || !!unavailable, onClick: () => run({ action: 'pushTest', channel: 'webpush' }, t('wpSent')) }, t('wpTest')) : null),
          unavailable ? h('div', { className: 'dmb-note', 'data-tone': 'warn' }, unavailable) : null,
          subs.length
            ? h('div', { className: 'dmb-list' }, subs.map((s) => h(SubRow, { key: s.id, t, s, busy, run })))
            : unavailable ? null : h('div', { className: 'dmb-note', 'data-tone': 'info' }, t('wpNone')),
          !unavailable && wp.mode === 'quick' ? h('p', { className: 'dmb-hint' }, t('wpQuick')) : null,
          wpFail ? h('p', { className: 'dmb-hint' }, wpFail) : null),
        // 第三方推送
        h('div', { className: 'dmb-sec', 'data-part': 'webhook' },
          h('div', { className: 'dmb-main' },
            h('div', { className: 'dmb-title' }, t('hookTitle'), kind ? h(Chip, { tone: 'ok' }, kind) : null),
            h('p', { className: 'dmb-hint' }, t('pushHint'))),
          h('div', { className: 'dmb-inrow' },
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
            h(Btn, { primary: dirty, disabled: busy || !dirty, onClick: save }, t('save')),
            h(Btn, { disabled: busy || dirty || !p.url, onClick: () => run({ action: 'pushTest', channel: 'webhook' }, t('pushSent')) }, dirty ? t('pushSaveFirst') : t('pushTest'))),
          hookFail ? h('p', { className: 'dmb-hint' }, hookFail) : null,
          p.url ? h('p', { className: 'dmb-hint' }, t('pushLink')) : null),
        // 两边共用的事件开关
        events ? h('div', { className: 'dmb-sec', 'data-part': 'events' },
          h('div', { className: 'dmb-stitle' }, t('eventsTitle')),
          h('div', { className: 'dmb-row' },
            h('div', { className: 'dmb-main' }, t('pushDone')),
            h(Toggle, { label: t('pushDone'), checked: p.done !== false, disabled: busy, onChange: (v) => run({ action: 'push', done: v }) })),
          h('div', { className: 'dmb-row' },
            h('div', { className: 'dmb-main' }, t('pushApproval')),
            h(Toggle, { label: t('pushApproval'), checked: p.approval !== false, disabled: busy, onChange: (v) => run({ action: 'push', approval: v }) }))) : null)
    }

    // ── 桌面卡 3：已配对设备 ──────────────────────────────────────────────

    /** 一台已配对的设备：图标、名字、怎么连的、🔔、最近一次出现；可以就地改名 */
    function DeviceRow({ t, d, busy, run }) {
      const [editing, setEditing] = useState(false)
      const [name, setName] = useState(d.name || '')
      useEffect(() => { if (!editing) setName(d.name || '') }, [d.name, editing])
      const save = () => run({ action: 'rename', id: d.id, name: name.trim() }, t('renamed')).then((ok) => { if (ok) setEditing(false) })
      const quit = () => { setName(d.name || ''); setEditing(false) }
      const Icon = I[deviceKind(d.name)]
      return h('div', { className: 'dmb-item', 'data-device': d.id },
        h('span', { className: 'dmb-tile', 'data-tone': d.online ? 'accent' : undefined }, h(Icon)),
        editing
          ? h('div', { className: 'dmb-inrow', style: { flex: 1, minWidth: 0 } },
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
            h('div', { className: 'dmb-name' }, d.name,
              h('span', { className: 'dmb-tag' }, viaTag(t, d.via)),
              d.push > 0 ? h('span', { className: 'dmb-bell', title: t('devPush'), 'aria-label': t('devPush'), role: 'img' }, h(I.bell)) : null),
            h('div', { className: 'dmb-meta' },
              d.online ? h(Dot, { s: 'on', pulse: true }) : null,
              (d.online ? t('online') : ago(t, d.lastSeen)) + (d.lastIp ? ` · ${d.lastIp}` : ''))),
        editing ? null : h(Btn, { ghost: true, disabled: busy, onClick: () => setEditing(true) }, t('rename')),
        editing ? null : h(Btn, { ghost: true, disabled: busy, onClick: () => run({ action: 'remove', id: d.id }, t('removed')) }, t('remove')))
    }

    function DevicesCard({ t, state, busy, run }) {
      const devs = state.devices || []
      const [armed, setArmed] = useArmed()
      const removeAll = () => {
        if (!armed) { setArmed(true); return }
        setArmed(false)
        run({ action: 'removeAll' }, t('removed'))
      }
      return h('section', { className: 'dmb-card', 'aria-label': t('devices') },
        h('div', { className: 'dmb-sec' },
          h('div', { className: 'dmb-hd' },
            h('span', { className: 'dmb-tile' }, h(I.phone)),
            h('div', { className: 'dmb-main', style: { alignSelf: 'center' } },
              h('div', { className: 'dmb-title' }, t('devices'), devs.length ? h(Chip, null, String(devs.length)) : null)),
            devs.length > 1 ? h(Btn, { tone: 'danger', armed, disabled: busy, onClick: removeAll }, armed ? t('removeAllConfirm') : t('removeAll')) : null),
          devs.length
            ? h('div', { className: 'dmb-list' }, devs.map((d) => h(DeviceRow, { key: d.id, t, d, busy, run })))
            : h('p', { className: 'dmb-hint' }, t('noDevices'))))
    }

    // ── 桌面卡 4：连接与电源（默认折叠）────────────────────────────────────────

    /**
     * 单选组的方向键（WAI-ARIA radiogroup）：← ↑ 上一个、→ ↓ 下一个，首尾循环；焦点跟过去并选中。
     * 组里的按钮带 data-key；忙的时候按钮不 disabled（不然焦点会丢），由 onPick 自己挡。
     */
    function radioKeys(keys, self, onPick, busy) {
      return (e) => {
        const k = e && e.key
        const dir = k === 'ArrowRight' || k === 'ArrowDown' ? 1 : k === 'ArrowLeft' || k === 'ArrowUp' ? -1 : 0
        if (!dir) return
        try { e.preventDefault() } catch (x) { /* 忽略 */ }
        if (busy) return
        const i = keys.indexOf(self)
        const next = keys[(i + dir + keys.length) % keys.length]
        try {
          const group = e.currentTarget && e.currentTarget.parentNode
          const el = group && typeof group.querySelector === 'function' ? group.querySelector(`[data-key="${next}"]`) : null
          if (el && typeof el.focus === 'function') el.focus()
        } catch (x) { /* 找不到就只切选中 */ }
        onPick(next)
      }
    }

    function TunnelModes({ t, state, busy, run }) {
      const tun = state.tunnel || {}
      const applied = MODES.indexOf(tun.mode) >= 0 ? tun.mode : (tun.on ? 'quick' : 'lan')
      const [pick, setPick] = useState('')
      const [domain, setDomain] = useState(tun.domain || '')
      const [token, setToken] = useState('')
      const [custom, setCustom] = useState(tun.customUrl || '')
      // 用户改过还没保存：后台轮询回来的旧值绝不覆盖输入框；保存请求在途继续输入也不被旧保存清草稿
      const [dirtyDomain, setDirtyDomain] = useState(false)
      const [dirtyCustom, setDirtyCustom] = useState(false)
      const domainVer = useRef(0)
      const tokenVer = useRef(0)
      const customVer = useRef(0)
      useEffect(() => { if (!dirtyDomain) setDomain(tun.domain || '') }, [tun.domain, dirtyDomain])
      useEffect(() => { if (!dirtyCustom) setCustom(tun.customUrl || '') }, [tun.customUrl, dirtyCustom])
      const shown = pick || applied
      const choose = (m) => {
        if (busy) return
        setPick(m)
        if (m === 'quick' || m === 'lan') run({ action: 'tunnelConfig', mode: m }).then((ok) => { if (ok) setPick('') }) // 零配置：选了就是选了
      }
      const saveNamed = () => {
        const dv = domainVer.current
        const tv = tokenVer.current
        const body = { action: 'tunnelConfig', mode: 'named', domain: domain.trim() }
        if (token.trim()) body.token = token.trim() // 留空 = 不动已保存的 Token
        run(body, t('saved')).then((ok) => {
          if (!ok) return
          if (tokenVer.current === tv) setToken('')
          if (domainVer.current === dv) { setDirtyDomain(false); setPick('') }
        })
      }
      // 清除 Token 只忘掉那一串，不顺手把外网方式切成「固定域名」，也不提交输入框里未保存的域名
      const clearToken = () => {
        const tv = tokenVer.current
        const body = { action: 'tunnelConfig', mode: applied, clearToken: true }
        if (applied === 'named' && tun.domain) body.domain = tun.domain
        run(body, t('tokenCleared')).then((ok) => { if (ok && tokenVer.current === tv) setToken('') })
      }
      const saveCustom = () => {
        const cv = customVer.current
        run({ action: 'tunnelConfig', mode: 'custom', customUrl: custom.trim() }, t('saved')).then((ok) => {
          if (ok && customVer.current === cv) { setPick(''); setDirtyCustom(false) }
        })
      }
      const enter = (fn, ok) => (e) => { if (e.key === 'Enter' && ok && !busy) fn() }
      const hints = { quick: t('modeQuickHint'), named: t('modeNamedHint'), custom: t('modeCustomHint'), lan: t('modeLanHint') }
      const targetLine = tun.target ? h('p', { className: 'dmb-hint' }, fmt(t('forwardTarget'), { t: tun.target })) : null

      const named = h('div', { className: 'dmb-form' },
        targetLine,
        h('div', { className: 'dmb-inrow' },
          h('input', {
            className: 'dmb-input', type: 'text', value: domain, placeholder: t('domainPlaceholder'),
            spellCheck: false, autoComplete: 'off', 'aria-label': t('domainLabel'),
            onChange: (e) => { domainVer.current++; setDirtyDomain(true); setDomain(e.target.value) }, onKeyDown: enter(saveNamed, domain.trim()),
          }),
          h('input', {
            className: 'dmb-input', type: 'password', value: token,
            placeholder: tun.hasToken ? fmt(t('tokenSaved'), { s: tun.tokenHint || '' }) : t('tokenPlaceholder'),
            spellCheck: false, autoComplete: 'off', 'aria-label': t('tokenLabel'),
            onChange: (e) => { tokenVer.current++; setToken(e.target.value) }, onKeyDown: enter(saveNamed, domain.trim()),
          })),
        h('div', { className: 'dmb-btns' },
          h(Btn, { primary: true, disabled: busy || !domain.trim(), onClick: saveNamed }, t('save')),
          tun.hasToken ? h(Btn, { disabled: busy, onClick: clearToken }, t('clearToken')) : null))

      const own = h('div', { className: 'dmb-form' },
        targetLine,
        h('div', { className: 'dmb-inrow' },
          h('input', {
            className: 'dmb-input', type: 'url', value: custom, placeholder: t('customPlaceholder'),
            spellCheck: false, autoComplete: 'off', 'aria-label': t('customLabel'),
            onChange: (e) => { customVer.current++; setDirtyCustom(true); setCustom(e.target.value) }, onKeyDown: enter(saveCustom, custom.trim()),
          }),
          h(Btn, { primary: true, disabled: busy || !custom.trim(), onClick: saveCustom }, t('save'))))

      return h(Fragment, null,
        h('div', { className: 'dmb-modes', role: 'radiogroup', 'aria-label': t('tunnelSection') },
          MODES.map((m) => h('button', {
            key: m,
            type: 'button',
            role: 'radio',
            className: 'dmb-mcard',
            'data-mode': m,
            'data-key': m,
            'data-on': shown === m ? '' : undefined,
            'aria-checked': shown === m,
            'aria-disabled': busy || undefined,
            tabIndex: shown === m ? 0 : -1,
            onClick: () => choose(m),
            onKeyDown: radioKeys(MODES, m, choose, busy),
          },
          h('span', { className: 'dmb-mhead' }, h('span', { className: 'dmb-radio', 'data-on': shown === m ? '' : undefined }), modeName(t, m)),
          h('span', { className: 'dmb-hint' }, hints[m])))),
        shown === 'named' ? named : shown === 'custom' ? own : null)
    }

    function WakeSeg({ t, state, busy, run }) {
      const w = state.wake
      const mode = w.mode || 'running'
      const opts = [['running', t('wakeRunning')], ['always', t('wakeAlways')], ['off', t('wakeOff')]]
      const keys = opts.map((o) => o[0])
      const pick = (k) => { if (!busy && mode !== k) run({ action: 'wake', mode: k }) }
      return h('div', { className: 'dmb-hd', style: { alignItems: 'center', flexWrap: 'wrap' } },
        h('div', { className: 'dmb-main' },
          h('div', { className: 'dmb-title' }, t('wakeTitle'), w.active ? h(Chip, { tone: 'ok' }, t('wakeActive')) : null),
          h('p', { className: 'dmb-hint' }, t('wakeSub'))),
        h('div', { className: 'dmb-seg', role: 'radiogroup', 'aria-label': t('wakeTitle') },
          opts.map(([k, label]) => h('button', {
            key: k,
            type: 'button',
            role: 'radio',
            'aria-checked': mode === k,
            'aria-disabled': busy || undefined,
            tabIndex: mode === k ? 0 : -1,
            className: 'dmb-segbtn',
            'data-key': k,
            'data-on': mode === k ? '' : undefined,
            onClick: () => pick(k),
            onKeyDown: radioKeys(keys, k, pick, busy),
          }, label))))
    }

    function ConnectionCard({ t, state, busy, run }) {
      const tun = state.tunnel || {}
      const applied = MODES.indexOf(tun.mode) >= 0 ? tun.mode : (tun.on ? 'quick' : 'lan')
      const w = state.wake && state.wake.supported ? state.wake : null
      const summary = w ? fmt(t('connSummary'), { m: modeName(t, applied), w: wakeName(t, w.mode) }) : fmt(t('advMode'), { m: modeName(t, applied) })
      return h('details', { className: 'dmb-card dmb-adv' },
        h('summary', { className: 'dmb-sec' },
          h('div', { className: 'dmb-hd' },
            h('span', { className: 'dmb-tile' }, h(I.globe)),
            h('div', { className: 'dmb-main' },
              h('div', { className: 'dmb-title' }, t('connTitle'), w && w.active ? h(Chip, { tone: 'ok', icon: I.power }, t('wakeActive')) : null),
              h('p', { className: 'dmb-hint' }, summary)))),
        h('div', { className: 'dmb-sec' },
          h('div', { className: 'dmb-stitle' }, t('tunnelSection')),
          h(TunnelModes, { t, state, busy, run })),
        w ? h('div', { className: 'dmb-sec' }, h(WakeSeg, { t, state, busy, run })) : null)
    }

    function Summary({ t }) {
      const { state } = useMobileState(10000, true)
      if (!state) return t('checking')
      if (state.pkg !== PKG) return t('oldCopyShort')
      if (!state.enabled) return t('summaryOff')
      const n = state.devices ? state.devices.length : 0
      const push = pushCountOf(state)
      return (n ? fmt(t('summaryOn'), { n }) : t('summaryOnNone')) + (push ? fmt(t('summaryPush'), { n: push }) : '')
    }

    function Page({ t }) {
      const { state, error, act, full } = useMobileState()
      const { busy, note, run } = useRunner(act, t)

      if (!state) {
        return h('div', { className: 'dmb' }, h('div', { className: 'dmb-note', 'data-tone': error ? 'err' : 'info' }, error ? t('unreachable') : t('checking')))
      }
      // 应答的是旧版（dsh-mobile）的路由：旧版还装着，新版让开
      if (state.pkg !== PKG) return h('div', { className: 'dmb' }, h('div', { className: 'dmb-note', 'data-tone': 'err' }, t('oldCopy')))

      const enabled = !!state.enabled
      return h('div', { className: 'dmb' },
        h(OverviewCard, { t, state, busy, run, full }),
        h(NotifyCard, { t, state, busy, run }),
        h(DevicesCard, { t, state, busy, run }),
        enabled ? h(ConnectionCard, { t, state, busy, run }) : null,
        note ? h('div', { className: 'dmb-note', 'data-tone': note.tone, role: 'status' }, note.text) : null,
        h('div', { className: 'dmb-foot' },
          state.plugin ? h('span', null, fmt(t('plugin'), { v: state.plugin })) : null,
          h('a', { href: REPO, target: '_blank', rel: 'noopener noreferrer' }, t('guide'))))
    }

    // ── 手机上：两张卡只管这台手机自己 ─────────────────────────────────────

    const post = (path, body, signal) => fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal })
    /** POST 并读完 JSON，整体 ms 毫秒超时（头和 body 都算在内），超时就 abort 并 reject */
    const postTimed = (path, body, ms) => {
      let ctl = null
      try { if (typeof AbortController === 'function') ctl = new AbortController() } catch (e) { ctl = null }
      let x = null
      const timer = new Promise((resolve, reject) => {
        x = setTimeout(() => { try { if (ctl) ctl.abort() } catch (e) { /* 忽略 */ } reject(new Error('timeout')) }, ms)
      })
      const req = post(path, body, ctl ? ctl.signal : undefined).then((r) => r.json().catch(() => ({})).then((j) => ({ r, j })))
      return Promise.race([req, timer]).finally(() => clearTimeout(x))
    }
    const withTimeout = (p, ms) => {
      let x = null
      return Promise.race([p, new Promise((resolve) => { x = setTimeout(resolve, ms) })]).finally(() => clearTimeout(x))
    }
    const isIosTab = () => {
      const P = pushBridge()
      try {
        if (P && typeof P.ios === 'function') return P.ios() && !P.standalone()
        const ua = String((typeof navigator !== 'undefined' && navigator.userAgent) || '')
        return /iPhone|iPad|iPod/.test(ua) && !(navigator.standalone === true)
      } catch (e) { return false }
    }

    /** 主屏交接码：Safari 标签页里点一下，生成 6 位数，切到主屏 App 输入就连上了 */
    function Handoff({ t }) {
      const [hand, setHand] = useState(null)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [copied, setCopied] = useState(false)
      const now = useNow(1000, !!hand)
      const left = hand ? hand.expires - now : 0
      const expired = !!hand && left <= 0
      const gen = async () => {
        setBusy(true)
        setErr('')
        try {
          const r = await post('/__dshm/handoff', {})
          const j = await r.json().catch(() => ({}))
          if (!r.ok || !/^\d{6}$/.test(String((j && j.code) || ''))) throw new Error((j && j.error) || `HTTP ${r.status}`)
          setHand({ code: String(j.code), expires: Number(j.expires) || Date.now() + 120000 })
          setCopied(false)
        } catch (e) {
          setErr(fmt(t('handoffFailed'), { e: String((e && e.message) || e) }))
        } finally {
          setBusy(false)
        }
      }
      if (!hand || expired) {
        return h('div', { className: 'dmb-sec', 'data-part': 'handoff' },
          h('p', { className: 'dmb-hint' }, expired ? t('handoffExpired') : t('handoffHint')),
          h('div', { className: 'dmb-btns' }, h(Btn, { primary: true, disabled: busy, onClick: gen }, h(I.key), expired ? t('handoffAgain') : t('handoffBtn'))),
          err ? h('div', { className: 'dmb-note', 'data-tone': 'err' }, err) : null)
      }
      return h('div', { className: 'dmb-sec', 'data-part': 'handoff' },
        h('div', { className: 'dmb-codebox' },
          h('div', { className: 'dmb-code', 'aria-label': hand.code.split('').join(' ') }, `${hand.code.slice(0, 3)} ${hand.code.slice(3)}`),
          h('div', { className: 'dmb-left', role: 'timer', 'data-low': left < 30000 ? '' : undefined }, fmt(t('handoffLeft'), { t: mmss(left) })),
          h(Btn, { onClick: () => copyText(hand.code).then((ok) => { setCopied(!!ok); setErr(ok ? '' : t('copyFailed')) }, () => { setCopied(false); setErr(t('copyFailed')) }) }, copied ? h(I.check) : null, copied ? t('copied') : t('copyCode'))),
        err ? h('div', { className: 'dmb-note', 'data-tone': 'err', role: 'alert' }, err) : null,
        h('p', { className: 'dmb-hint' }, t('handoffHint')))
    }

    /** 卡 1：这台手机（连接、重新连接、退出、主屏交接码） */
    function ThisPhone({ t, me, error }) {
      const [armed, setArmed] = useArmed()
      const [leaving, setLeaving] = useState(false)
      const [leaveErr, setLeaveErr] = useState('')
      const dev = me && me.device
      const logout = async () => {
        if (!armed) { setLeaveErr(''); setArmed(true); return }
        setLeaving(true)
        setLeaveErr('')
        // 先退订本机推送（本地 + 告诉电脑），再退出；推送那边卡住也最多等 4 秒
        try {
          const P = pushBridge()
          if (P && typeof P.disable === 'function') await withTimeout(Promise.resolve(P.disable()).catch(() => null), 4000)
        } catch (e) { /* 退订失败不挡退出 */ }
        try {
          const { r, j } = await postTimed('/__dshm/logout', {}, 6000)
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
      const outside = !!dev && (dev.via === 'tunnel' || dev.channel === 'tunnel')
      const live = me ? me.live !== false : false
      return h('section', { className: 'dmb-card', 'data-part': 'this-phone', 'aria-label': t('phoneCardTitle') },
        h('div', { className: 'dmb-sec' },
          h('div', { className: 'dmb-hd' },
            h('span', { className: 'dmb-tile', 'data-tone': dev ? 'accent' : undefined }, h(I[deviceKind(dev && dev.name)])),
            h('div', { className: 'dmb-main' },
              h('div', { className: 'dmb-title' }, dev ? dev.name || t('phoneCardTitle') : t('phoneCardTitle'),
                dev ? h('span', { className: 'dmb-tag' }, outside ? t('viaTunnel') : t('viaLan')) : null),
              h('div', { className: 'dmb-meta' },
                dev ? h(Dot, { s: live ? 'on' : 'wait', pulse: live }) : null,
                error ? t('meFailed') : dev ? t('phoneConnected') + (dev.lastIp ? ` · ${dev.lastIp}` : '') : t('checking')))),
          h('div', { className: 'dmb-btns' },
            h(Btn, { disabled: leaving, onClick: () => location.reload() }, t('phoneReconnect')),
            h(Btn, { tone: 'danger', armed, disabled: leaving, onClick: logout }, leaving ? t('phoneLeaving') : armed ? t('phoneLogoutConfirm') : t('phoneLogout'))),
          leaveErr ? h('div', { className: 'dmb-note', 'data-tone': 'err', role: 'alert' }, leaveErr) : null),
        dev && isIosTab() ? h(Handoff, { t }) : null)
    }

    /** 卡 2：推送到这台手机。状态由 __dshmPush.status() 给：能开就给开关，开不了就说清楚为什么 */
    function PhonePush({ t, me, reloadMe }) {
      const P = pushBridge()
      const [st, setSt] = useState(null)
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState(null)
      const push = (me && me.push) || null
      const dev = me && me.device
      const statusWith = useCallback((p) => {
        if (!P) { setSt({ state: 'unsupported' }); return Promise.resolve() }
        return Promise.resolve(P.status(p || undefined)).then((s) => setSt(s || { state: 'unsupported' }), () => setSt({ state: 'unsupported' }))
      }, [P])
      const refresh = useCallback(() => statusWith(push), [statusWith, push])
      useEffect(() => { if (me) refresh() }, [me, refresh])
      const state0 = st ? st.state : ''
      // 显示「开启」开关时就把 SW 静默注册好（不弹权限）：点开关时 enable() 直接订阅，iOS 的点击手势链不断
      useEffect(() => {
        if (P && typeof P.prepare === 'function' && (state0 === 'off' || state0 === 'stale')) {
          try { Promise.resolve(P.prepare()).catch(() => {}) } catch (e) { /* 预注册只是提速 */ }
        }
      }, [P, state0])
      const errText = (r) => {
        const code = (r && r.error) || ''
        const key = `phPushErr_${code}`
        const text = t(key)
        return text && text !== key ? text : fmt(t('phPushErr'), { e: code || '?' })
      }
      const turn = async (on) => {
        if (!P) return
        setBusy(true)
        setMsg(on ? { tone: 'info', text: t('phPushEnabling') } : null)
        try {
          // enable() 在同一拍里先要权限（iOS 手势链），这里不能在它前面 await 任何东西
          const r = on ? await P.enable({ deviceId: dev && dev.id, push: push || undefined }) : await P.disable()
          if (on && !(r && r.ok)) setMsg({ tone: 'err', text: errText(r) })
          else if (!on && !(r && r.ok)) setMsg({ tone: 'err', text: fmt(t('phPushOffErr'), { e: (r && r.error) || '?' }) })
          else setMsg({ tone: 'ok', text: on ? t('phPushEnabled') : t('phPushDisabled') })
        } catch (e) {
          setMsg({ tone: 'err', text: fmt(t(on ? 'phPushErr' : 'phPushOffErr'), { e: String((e && e.message) || e) }) })
        } finally {
          // 电脑那边的订阅状态刚变过：先重读 /__dshm/me，再用最新的 push 段算开关 / 失效提示 / 测试按钮
          let fresh = null
          try { fresh = reloadMe ? await reloadMe() : null } catch (e) { fresh = null }
          await statusWith(fresh && fresh.push ? fresh.push : push)
          setBusy(false)
        }
      }
      const test = async () => {
        if (!P) return
        setBusy(true)
        try {
          const r = await P.test()
          setMsg(r && r.ok ? { tone: 'ok', text: t('phPushSent') } : { tone: 'err', text: r && r.error === 'rate' ? t('phPushRate') : fmt(t('phPushFailed'), { e: (r && r.error) || '?' }) })
        } catch (e) {
          setMsg({ tone: 'err', text: fmt(t('phPushFailed'), { e: String((e && e.message) || e) }) })
        } finally {
          setBusy(false)
        }
      }
      const state = st ? st.state : ''
      const switchable = state === 'on' || state === 'off' || state === 'stale'
      let body = null
      if (!st) body = h('p', { className: 'dmb-hint' }, t('checking'))
      else if (state === 'ios-home') {
        body = h('div', { className: 'dmb-sec', 'data-part': 'ios-home', style: { padding: 0 } },
          h('div', { className: 'dmb-stitle' }, t('homeTitle')),
          h('ol', { className: 'dmb-guide' },
            h('li', null, h('span', { className: 'dmb-num' }, 1), h('span', null, t('home1')), h(I.share)),
            h('li', null, h('span', { className: 'dmb-num' }, 2), h('span', null, t('home2')), h(I.addHome)),
            h('li', null, h('span', { className: 'dmb-num' }, 3), h('span', null, t('home3')), h(I.key))))
      } else if (!switchable) {
        const key = `st_${state.replace('-', '_')}`
        const text = t(key)
        body = h('div', { className: 'dmb-note', 'data-tone': state === 'denied' ? 'err' : 'warn', 'data-state': state }, text && text !== key ? text : t('st_unsupported'))
      } else {
        body = h(Fragment, null,
          state === 'stale' ? h('div', { className: 'dmb-note', 'data-tone': 'warn' }, t('phPushStale')) : null,
          state === 'on' ? h('div', { className: 'dmb-btns' }, h(Btn, { disabled: busy, onClick: test }, h(I.bell), t('phPushTest'))) : null,
          push && push.tunnelMode === 'quick' ? h('p', { className: 'dmb-hint' }, t('phQuickHint')) : null)
      }
      return h('section', { className: 'dmb-card', 'data-part': 'phone-push', 'aria-label': t('phPushTitle') },
        h('div', { className: 'dmb-sec' },
          h('div', { className: 'dmb-hd' },
            h('span', { className: 'dmb-tile', 'data-tone': state === 'on' ? 'accent' : undefined }, h(I.bell)),
            h('div', { className: 'dmb-main' },
              h('div', { className: 'dmb-title' }, t('phPushTitle'),
                switchable ? h(Chip, { tone: state === 'on' ? 'ok' : state === 'stale' ? 'warn' : undefined }, state === 'on' ? t('phPushOn') : state === 'stale' ? t('wpStale') : t('phPushOff')) : null),
              h('p', { className: 'dmb-hint' }, t('phPushHint'))),
            switchable ? h(Toggle, { label: t('phPushTitle'), checked: state === 'on', disabled: busy || !dev, onChange: turn }) : null),
          body,
          msg ? h('div', { className: 'dmb-note', 'data-tone': msg.tone, role: 'status' }, msg.text) : null))
    }

    function PhoneCard({ t }) {
      const [me, setMe] = useState(null)
      const [error, setError] = useState('')
      const alive = useRef(true)
      const seq = useRef(0)
      /** 读 /__dshm/me；只认最后一次请求的结果。resolve 新的 me（读不到就 null） */
      const reloadMe = useCallback(() => {
        const n = ++seq.current
        return fetch('/__dshm/me', { credentials: 'same-origin', cache: 'no-store' })
          .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() })
          .then((j) => {
            const next = j && j.device ? j : null
            if (alive.current && n === seq.current) { setMe(next); setError('') }
            return next
          })
          .catch((e) => {
            if (alive.current && n === seq.current) setError(String((e && e.message) || e))
            return null
          })
      }, [])
      useEffect(() => {
        alive.current = true
        reloadMe()
        return () => { alive.current = false }
      }, [reloadMe])
      return h('div', { className: 'dmb dmb-phone' },
        h(ThisPhone, { t, me, error }),
        h(PhonePush, { t, me, reloadMe }),
        h('p', { className: 'dmb-hint' }, t('phoneFoot')))
    }

    // ── 通知直达会话：#dshm-session=<id> → 让官方界面切过去 ──────────────────

    const readTarget = () => { try { return sessionStorage.getItem(TARGET_KEY) || '' } catch (e) { return '' } }
    const writeTarget = (id) => { try { sessionStorage.setItem(TARGET_KEY, id) } catch (e) { /* 存不了就不跳 */ } }
    const dropTarget = () => { try { sessionStorage.removeItem(TARGET_KEY) } catch (e) { /* 忽略 */ } }

    /**
     * 当前选中的会话 id：只做安全的可选探测（官方 uiWorkspace 没有公开这个读法时返回 undefined），不碰私有字段。
     */
    const CURRENT_KEYS = ['getCurrentSessionId', 'getActiveSessionId', 'getSelectedSessionId', 'currentSessionId', 'activeSessionId', 'selectedSessionId']
    function currentSessionOf(ws) {
      if (!ws) return undefined
      for (const k of CURRENT_KEYS) {
        let v
        try { v = typeof ws[k] === 'function' ? ws[k]() : ws[k] } catch (e) { continue }
        if (typeof v === 'string' && v) return v
        if (v && typeof v === 'object' && typeof v.id === 'string' && v.id) return v.id
      }
      return undefined
    }

    /**
     * 把通知带来的会话 id 交给 uiWorkspace 打开。
     * 官方界面启动时自己也在恢复会话，所以先等会话列表 ready（最多 3 秒）；拿不到 sessions 服务就稍等一下直接切。
     * 切过去之后不马上清目标：300ms / 900ms 各复检一次，宿主的启动恢复把选中切回别的（空白）会话就再切一次；
     * 能读到当前会话就先比对，读不到就原样再切一次（同一个会话重复打开是幂等的）。
     * 用户在复检窗口里自己点了 / 按了键（比如点了别的会话），立刻收手并清掉目标，绝不和用户抢。全程不抛错。
     * opts.recheck：复检时间点（单测用）；opts.immediate：页面已经在跑（通知 postMessage 过来的），不等会话列表直接切
     */
    function consumeTargetSession(uiWorkspace, sessions, opts) {
      const recheck = (opts && Array.isArray(opts.recheck) && opts.recheck.length) ? opts.recheck : [300, 900]
      let disposed = false
      let opened = false
      let off = null
      let timer = null
      const guards = []
      let unlisten = null
      const stopWaiting = () => {
        try { if (typeof off === 'function') off() } catch (e) { /* 忽略 */ }
        off = null
        if (timer) { clearTimeout(timer); timer = null }
      }
      const stopGuard = () => {
        for (const g of guards.splice(0)) clearTimeout(g)
        if (unlisten) { try { unlisten() } catch (e) { /* 忽略 */ } unlisten = null }
      }
      const cancel = () => { disposed = true; stopWaiting(); stopGuard() }
      const openIt = (id) => {
        if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function') return false
        try { uiWorkspace.openSession(id); return true } catch (e) { return false }
      }
      const listenUser = (id) => {
        if (unlisten) return
        try {
          if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
            const onUser = (e) => {
              if (e && e.isTrusted === false) return
              cancel()
              if (readTarget() === id) dropTarget()
            }
            document.addEventListener('pointerdown', onUser, true)
            document.addEventListener('keydown', onUser, true)
            unlisten = () => {
              document.removeEventListener('pointerdown', onUser, true)
              document.removeEventListener('keydown', onUser, true)
            }
          }
        } catch (e) { unlisten = null }
      }
      const guard = (id) => {
        const settle = () => { stopGuard(); if (readTarget() === id) dropTarget() }
        listenUser(id)
        recheck.forEach((ms, i) => {
          guards.push(setTimeout(() => {
            if (disposed) return
            const latest = readTarget()
            if (!latest) { stopGuard(); return } // 已经被别处（通知 postMessage 那条路）接手了
            if (currentSessionOf(uiWorkspace) !== latest) openIt(latest)
            if (i === recheck.length - 1) settle()
          }, ms))
        })
      }
      try {
        const targetId = readTarget()
        if (!targetId) return cancel
        listenUser(targetId) // 等待会话列表期间用户自己点选了会话，立刻取消稍后的自动跳转
        const open = () => {
          if (disposed || opened) return
          const latest = readTarget()
          if (!latest) return
          if (!openIt(latest)) return // 保留目标，等服务恢复后由下次机会打开
          opened = true
          guard(latest)
        }
        if (opts && opts.immediate) { open(); return cancel }
        const list = sessions && sessions.list
        if (!list || typeof list.getSnapshot !== 'function' || typeof list.subscribe !== 'function') {
          timer = setTimeout(() => { timer = null; open() }, 800)
          return cancel
        }
        const finish = () => {
          if (disposed || opened) return
          stopWaiting()
          open()
        }
        const check = () => {
          if (disposed || opened) return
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
      let jumpCancel = null
      // 先存目标再切，切完同样复检（冷启动时 SW 往新窗口 postMessage 也会走到这里，宿主的启动恢复可能还没跑完）；
      // 切不了（uiWorkspace 还没到或重载中）目标就留着，到了再跳
      const jump = (id) => {
        const target = id || readTarget()
        if (!target) return
        writeTarget(target)
        if (workspace && typeof workspace.openSession === 'function') {
          if (jumpCancel) jumpCancel()
          jumpCancel = consumeTargetSession(workspace, sessions, { immediate: true })
        }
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
                if (workspace === w) {
                  workspace = null
                  if (jumpCancel) { jumpCancel(); jumpCancel = null }
                }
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

    // ── 会话顶栏的手机按钮 + 弹窗 ───────────────────────────────────────────

    function Popover({ t, anchor, state, error, act, onClose, full }) {
      const ref = useRef(null)
      const [pos, setPos] = useState(null)
      const { busy, note, run } = useRunner(act, t)
      useEffect(() => {
        const place = () => {
          const r = anchor.current && anchor.current.getBoundingClientRect()
          if (!r) return
          const w = Math.min(320, window.innerWidth - 16)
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
      if (!state) body = h('div', { className: 'dmb-sec' }, h('div', { className: 'dmb-note', 'data-tone': error ? 'err' : 'info' }, error ? t('unreachable') : t('checking')))
      else {
        const enabled = !!state.enabled
        const info = enabled && state.running ? scanInfo(t, state) : null
        const pushN = pushCountOf(state)
        body = [
          h('div', { key: 'h', className: 'dmb-sec' },
            h('div', { className: 'dmb-pophd' },
              h('span', { className: 'dmb-tile', 'data-tone': enabled ? 'accent' : undefined }, h(I.phone)),
              h('div', { className: 'dmb-title' }, t('enable'), info && info.tag ? h(Chip, { tone: info.tag.tone }, info.tag.text) : null),
              h(Toggle, { label: t('enable'), checked: enabled, disabled: busy, onChange: (v) => run({ action: 'enable', on: v }) })),
            enabled ? null : h('p', { className: 'dmb-hint' }, t('enableHint'))),
          enabled ? h('div', { key: 's', className: 'dmb-sec' }, h(ScanBlock, { t, state, busy, run, compact: true, full })) : null,
          note ? h('div', { key: 'n', className: 'dmb-sec' }, h('div', { className: 'dmb-note', 'data-tone': note.tone, role: 'status' }, note.text)) : null,
          h('div', { key: 'f', className: 'dmb-sec dmb-popfoot' },
            h(I.bell),
            h('span', null, `${pushN ? fmt(t('popPush'), { n: pushN }) : t('popPushNone')} · ${t('manage')}`)),
        ]
      }
      const el = h('div', {
        ref,
        className: 'dmb dmb-pop',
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
      return h(Fragment, null,
        h('button', {
          ref: btn,
          type: 'button',
          className: 'dmb-hbtn',
          'data-s': on ? 'on' : undefined,
          title: on ? fmt(t('phoneOnline'), { s: onlineOf(state).map((d) => d.name).join(sep) }) : t('headTip'),
          'aria-label': t('headTip'),
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          onClick: () => setOpen((v) => !v),
        }, h(I.phone)),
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
    // 给单测用：词典和几个纯函数（DSH 运行时不读这些）
    exports.__test = { zh, en, scanInfo, deviceKind, mmss, pushCountOf, consumeTargetSession, currentSessionOf, copyText }
    return module.exports
  },
})
