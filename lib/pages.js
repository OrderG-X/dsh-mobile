/**
 * 网关自己出的几个小东西：没配对时看到的配对页、插进 DSH 首页的 boot.js（含手机排版）、
 * 「添加到主屏幕」要的 manifest 和图标标签。都不引外部资源（手机可能连不上外网的 CDN），中英文按手机语言挑。
 *
 * 配对页和 boot.js 都只有一段脚本、全部逻辑对缺失的浏览器 API 做了兜底：单测会把它们丢进极简沙箱里跑
 * （没有 localStorage / Service Worker / Shadow DOM，getElementById 只回一个空壳对象）。
 */

import { DEFAULT_ICON_VERSION } from './icon.js'
import { PUSH_JS } from './sw.js'

const LOGO_SVG = '<svg width="64" height="64" viewBox="0 0 100 100" aria-hidden="true"><rect x="30" y="19" width="40" height="62" rx="7.5" fill="#fff"/><rect x="33.5" y="23" width="33" height="51" rx="4.5" fill="#EEF1FF"/><rect x="36" y="33.3" width="16" height="8.4" rx="4.2" fill="#C9D3FF"/><rect x="47.5" y="44.5" width="17" height="8.4" rx="4.2" fill="#4D6BFE"/><rect x="36" y="55.8" width="12" height="8.4" rx="4.2" fill="#C9D3FF"/><g fill="#4D6BFE"><circle cx="39" cy="60" r="1.1"/><circle cx="42" cy="60" r="1.1"/><circle cx="45" cy="60" r="1.1"/></g><path d="M47 77.8h6" stroke="#D3DAF7" stroke-width="1.6" stroke-linecap="round"/></svg>'

/** 状态角标里的小图标：stroke 跟着 currentColor（白色） */
const ICON = {
  ok: '<svg class="ic ic-ok" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.5l4.2 4.2 8.8-9.4"/></svg>',
  clock: '<svg class="ic ic-clock" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/></svg>',
  warn: '<svg class="ic ic-warn" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7.5v6"/><path d="M12 17h.01"/></svg>',
  scan: '<svg class="ic ic-scan" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3M8 12h8"/></svg>',
  key: '<svg class="ic ic-key" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="7" width="16" height="10" rx="2.5"/><path d="M8 12h.01M12 12h.01M16 12h.01"/></svg>',
}
const SHARE_SVG = '<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5v11"/><path d="M8.2 7.2L12 3.5l3.8 3.7"/><path d="M8 10.5H6.5A1.5 1.5 0 0 0 5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7a1.5 1.5 0 0 0-1.5-1.5H16"/></svg>'
const ADD_SVG = '<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/></svg>'

export const PAIR_PAGE = `<!doctype html>
<html lang="en" data-s="wait"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<meta name="format-detection" content="telephone=no">
${pwaTags(DEFAULT_ICON_VERSION)}
<title>DSH</title>
<style>
:root{--bg:#f3f4f7;--card:rgba(255,255,255,.84);--solid:#fff;--line:rgba(16,22,36,.08);--ink:#0c0e13;--sub:#5a6070;--mute:#8b91a0;--field:rgba(16,22,36,.045);
 --blue:#4D6BFE;--ok:#1aa85a;--warn:#e08a00;--err:#e5484d;--glow1:rgba(77,107,254,.28);--glow2:rgba(147,97,240,.18);
 --shadow:0 1px 0 rgba(255,255,255,.7) inset,0 24px 60px -28px rgba(32,44,96,.35),0 2px 8px rgba(16,22,36,.05)}
@media (prefers-color-scheme:dark){:root{--bg:#0e0f13;--card:rgba(24,26,33,.78);--solid:#181a21;--line:rgba(255,255,255,.08);--ink:#eef0f5;--sub:#a2a8b6;--mute:#727987;--field:rgba(255,255,255,.055);
 --ok:#35c873;--warn:#f5a524;--err:#ff6b70;--glow1:rgba(77,107,254,.22);--glow2:rgba(147,97,240,.14);
 --shadow:0 1px 0 rgba(255,255,255,.05) inset,0 28px 70px -30px rgba(0,0,0,.8)}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;color-scheme:light dark}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;
 padding:max(24px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));
 background:var(--bg);color:var(--ink);font:16px/1.55 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Hiragino Sans GB","Segoe UI",Roboto,"Helvetica Neue",sans-serif;
 text-align:center;-webkit-font-smoothing:antialiased;overflow-x:hidden;-webkit-tap-highlight-color:transparent}
body::before,body::after{content:"";position:fixed;z-index:0;pointer-events:none;border-radius:50%}
body::before{width:90vmax;height:90vmax;left:-40vmax;top:-45vmax;background:radial-gradient(closest-side,var(--glow1),transparent)}
body::after{width:80vmax;height:80vmax;right:-38vmax;bottom:-42vmax;background:radial-gradient(closest-side,var(--glow2),transparent)}
.card{position:relative;z-index:1;width:100%;max-width:384px;background:var(--card);border:1px solid var(--line);border-radius:28px;padding:32px 22px 22px;
 box-shadow:var(--shadow);-webkit-backdrop-filter:blur(28px) saturate(1.6);backdrop-filter:blur(28px) saturate(1.6)}
.mark{position:relative;width:64px;height:64px;margin:0 auto 20px}
.logo{width:64px;height:64px;border-radius:18px;background:linear-gradient(140deg,#6e89ff,#3b55e6);display:grid;place-items:center;overflow:hidden;
 box-shadow:0 12px 26px -10px rgba(77,107,254,.6),0 0 0 .5px rgba(255,255,255,.3) inset}
.st{position:absolute;right:-8px;bottom:-8px;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;color:#fff;background:var(--blue);
 box-shadow:0 0 0 3px var(--solid),0 6px 14px -4px rgba(0,0,0,.3);transition:background-color .3s ease}
.ic{display:none;width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.spin{display:none;width:30px;height:30px;border-radius:50%;border:3px solid rgba(77,107,254,.2);border-top-color:var(--blue);animation:spin .8s linear infinite}
html[data-s=wait] .st{background:var(--solid)}
html[data-s=wait] .spin{display:block}
html[data-s=wait] .logo{animation:breathe 2.4s ease-in-out infinite}
html[data-s=scan] .ic-scan,html[data-s=hand] .ic-key{display:block}
html[data-s=ok] .st{background:var(--ok)}
html[data-s=ok] .ic-ok{display:block}
html[data-s=ok] .ic-ok path{stroke-dasharray:24;stroke-dashoffset:24;animation:draw .45s .1s ease-out forwards}
html[data-s=expired] .st,html[data-s=rate] .st{background:var(--warn)}
html[data-s=expired] .ic-clock{display:block}
html[data-s=rate] .ic-warn,html[data-s=network] .ic-warn{display:block}
html[data-s=network] .st{background:var(--err)}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes breathe{50%{transform:scale(1.035)}}
@keyframes draw{to{stroke-dashoffset:0}}
@keyframes rise{from{opacity:0;transform:translateY(6px)}}
h1{font-size:21px;line-height:1.3;font-weight:650;letter-spacing:-.015em;margin:0 0 8px}
.desc{margin:0;color:var(--sub);font-size:14.5px}
.desc:empty{display:none}
.list{list-style:none;margin:20px 0 0;padding:0;display:grid;gap:8px;text-align:left}
.list li{display:flex;gap:12px;align-items:flex-start;padding:12px 14px;border-radius:16px;background:var(--field);font-size:14.5px;line-height:1.45;animation:rise .35s ease both}
.list li:nth-child(2){animation-delay:.05s}
.list li:nth-child(3){animation-delay:.1s}
.num{flex:none;width:22px;height:22px;margin-top:-1px;border-radius:50%;display:grid;place-items:center;background:var(--blue);color:#fff;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums}
.glyph{display:inline-block;width:18px;height:18px;vertical-align:-4px;margin:0 2px;fill:none;stroke:var(--blue);stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
form{margin:22px 0 0;display:grid;gap:12px}
.code{width:100%;font:600 30px/1 ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.45em;text-indent:.45em;text-align:center;padding:16px 0;
 border-radius:18px;border:1.5px solid var(--line);background:var(--field);color:var(--ink);outline:none;caret-color:var(--blue);transition:border-color .2s,box-shadow .2s}
.code::placeholder{color:var(--mute);opacity:.5}
.code:focus{border-color:var(--blue);box-shadow:0 0 0 4px rgba(77,107,254,.16)}
.code[aria-invalid=true]{border-color:var(--err);box-shadow:0 0 0 4px rgba(229,72,77,.14)}
.acts{display:grid;gap:10px;margin-top:22px}
.acts:not(:has(.btn:not([hidden]))){display:none}
.btn{-webkit-appearance:none;appearance:none;border:0;font:inherit;font-size:16px;font-weight:600;min-height:50px;width:100%;padding:0 18px;border-radius:15px;cursor:pointer;
 color:var(--ink);background:var(--field);transition:transform .12s ease,opacity .2s,background-color .2s}
.btn.pri{color:#fff;background:linear-gradient(180deg,#5d7bff,#4361f4);box-shadow:0 10px 22px -10px rgba(77,107,254,.75),0 0 0 .5px rgba(255,255,255,.18) inset}
.btn.sm{min-height:44px;font-size:15px;width:auto;flex:1}
.btn:active:not(:disabled){transform:scale(.98)}
.btn:disabled{opacity:.5;cursor:default}
.btn:focus-visible,.help summary:focus-visible{outline:3px solid rgba(77,107,254,.55);outline-offset:2px}
.btn[hidden],[hidden]{display:none!important}
.msg{margin:14px 0 0;font-size:13.5px;color:var(--sub)}
.msg:empty{display:none}
.msg[data-tone=ok]{color:var(--ok)}
.msg[data-tone=err]{color:var(--err)}
.hcode{margin-top:4px;padding:16px 14px 14px;border-radius:18px;background:var(--solid);border:1px solid var(--line);display:grid;gap:8px;justify-items:center}
.hv{font:700 34px/1.1 ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.14em;font-variant-numeric:tabular-nums;user-select:all;-webkit-user-select:all}
.hc{font-size:12.5px;color:var(--sub);font-variant-numeric:tabular-nums}
.row{display:flex;gap:8px;width:100%}
.help{margin-top:18px;border-top:1px solid var(--line);padding-top:6px;text-align:left}
.help summary{list-style:none;cursor:pointer;min-height:44px;display:flex;align-items:center;justify-content:center;gap:6px;font-size:14px;font-weight:550;color:var(--blue);border-radius:12px}
.help summary::-webkit-details-marker{display:none}
.help summary::after{content:"";width:6px;height:6px;margin-top:-3px;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(45deg);transition:transform .2s}
.help[open] summary::after{margin-top:3px;transform:rotate(-135deg)}
.help ul{margin:4px 0 6px;padding:0 6px 0 22px;color:var(--sub);font-size:13.5px;display:grid;gap:6px}
.help li::marker{color:var(--mute)}
.foot{position:relative;z-index:1;margin:0;font-size:12px;color:var(--mute);letter-spacing:.02em}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}
 .spin{animation:spin 1.6s linear infinite!important}}
</style></head>
<body>
<main class="card" aria-live="polite">
<div class="mark"><div class="logo">${LOGO_SVG}</div><div class="st"><div class="spin"></div>${ICON.ok}${ICON.clock}${ICON.warn}${ICON.scan}${ICON.key}</div></div>
<h1 id="t"></h1><p class="desc" id="d"></p>
<ol class="list" id="steps" hidden><li><span class="num">1</span><span id="s1"></span></li><li><span class="num">2</span><span id="s2"></span></li><li><span class="num">3</span><span id="s3"></span></li></ol>
<form id="hand" autocomplete="off" hidden>
<input class="code" id="hc" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="one-time-code" maxlength="16" placeholder="000000" enterkeyhint="go">
<button class="btn pri" id="hb" type="submit"></button>
</form>
<ol class="list" id="ios" hidden><li><span class="num">1</span><span><span id="i1"></span> ${SHARE_SVG}</span></li><li><span class="num">2</span><span><span id="i2"></span> ${ADD_SVG}</span></li><li><span class="num">3</span><span id="i3"></span></li></ol>
<div class="hcode" id="hcode" hidden><div class="hv" id="hv"></div><div class="hc" id="hcd"></div><div class="row"><button class="btn sm" id="hcopy" type="button"></button></div></div>
<p class="msg" id="msg" role="status"></p>
<div class="acts"><button class="btn pri" id="b1" type="button" hidden></button><button class="btn" id="b2" type="button" hidden></button></div>
<details class="help" id="help" hidden><summary id="hs"></summary><ul><li id="h1"></li><li id="h2"></li><li id="h3"></li><li id="h4"></li></ul></details>
</main>
<p class="foot" id="ft">DSH</p>
<script>
${PUSH_JS}
(function () {
  var zh = /^zh/i.test(navigator.language || '')
  var T = zh ? {
    scan: ['用电脑上的 DSH 扫码', ''],
    steps: ['在电脑上打开 DSH', '点会话顶部的手机图标，或打开「插件 → 手机端」', '用手机相机扫那里的二维码'],
    wait: ['正在连接电脑…', ''],
    ok: ['已连上电脑', '正在进入 DSH…'],
    expired: ['二维码失效了', '二维码只能用一次、10 分钟内有效。回电脑上点「换一个」，重新扫。'],
    rate: ['试得太多了', '请过几分钟再试。'],
    network: ['连不上电脑', '配对码还留着，网络好了点「重试」就行。'],
    hand: ['输入主屏交接码', '主屏上的 DSH 和 Safari 是分开登录的。回到 Safari 里已连上的 DSH，打开「插件 → 手机端」点「生成主屏交接码」，2 分钟内在这里输入。'],
    retry: '重试',
    enter: '直接进入',
    enterFirst: '先直接进入',
    pushAsk: '开启任务通知后，任务跑完、等你批准或回答时，手机会直接弹系统通知，点一下回到对应会话。',
    pushOn: '开启任务通知',
    pushing: '正在开启…',
    pushDone: '通知已开启，正在进入…',
    pushRetry: '再试一次',
    pushErr: '没开成功，可以稍后在「插件 → 手机端」里再开。',
    pushErr_denied: '通知被拒绝了：到系统设置里允许这个网站（或主屏 App）发通知，再回来开启。',
    pushErr_dismissed: '还没允许通知。想开的时候再点一次就好。',
    pushErr_https: '要用外网（https）地址打开才能开启通知。',
    homeAsk: 'iPhone 要先把 DSH 添加到主屏幕，才能收到任务通知：',
    ios: ['点 Safari 底部的「分享」', '往下找「添加到主屏幕」', '从主屏打开 DSH，输入交接码就能直接连上'],
    genCode: '生成交接码',
    genAgain: '重新生成交接码',
    codeLeft: '%s 内有效 · 只能用一次',
    codeGone: '交接码过期了',
    codeErr: '交接码没生成出来，稍后再试。',
    copy: '复制',
    copied: '已复制',
    copyFail: '复制失败，请长按上方数字手动复制',
    handGo: '连接',
    handBusy: '正在连接…',
    handShort: '交接码是 6 位数字',
    handBad: '交接码不对或已过期，回 Safari 再生成一个。',
    handRate: '试得太多了，过几分钟再试。',
    handNet: '连不上电脑，检查网络后再点「连接」。',
    helpNet: '连不上？',
    helpHand: '交接码在哪？',
    netLan: ['手机和电脑要连同一个 Wi-Fi', '电脑别休眠，DSH 要开着', '公司或学校的 Wi-Fi 常常不让设备互连：在电脑上换外网二维码'],
    netTun: ['电脑别休眠，DSH 要开着', '临时外网地址在电脑重启后会变：回电脑上重新扫码', '确认手机现在能正常上网'],
    netApp: '在微信等 App 里打开的：点右上角「…」选「在浏览器打开」',
    handHelp: ['先用相机扫电脑上的二维码，在 Safari 里连上 DSH', '在 Safari 的 DSH 里打开「插件 → 手机端」，点「生成主屏交接码」', '交接码 2 分钟内有效、只能用一次'],
    foot: 'DSH · 手机访问',
  } : {
    scan: ['Scan from DSH on your computer', ''],
    steps: ['Open DSH on your computer', 'Click the phone icon at the top of a session, or open Plugins → Mobile', 'Scan the QR code there with your phone camera'],
    wait: ['Connecting to your computer…', ''],
    ok: ['Connected', 'Opening DSH…'],
    expired: ['This QR code has expired', 'Each code works once, within 10 minutes. Get a new one in DSH on your computer and scan again.'],
    rate: ['Too many attempts', 'Wait a few minutes, then try again.'],
    network: ['Cannot reach your computer', 'Your pairing code is kept. Tap Retry once the network is back.'],
    hand: ['Enter the Home Screen code', 'The Home Screen app and Safari sign in separately. In DSH in Safari, open Plugins → Mobile, tap “Get Home Screen code”, and enter it here within 2 minutes.'],
    retry: 'Retry',
    enter: 'Open DSH',
    enterFirst: 'Open DSH for now',
    pushAsk: 'Turn on task notifications to get a system notification when a task finishes or needs your approval or answer. Tap it to jump to that session.',
    pushOn: 'Turn on notifications',
    pushing: 'Turning on…',
    pushDone: 'Notifications are on. Opening DSH…',
    pushRetry: 'Try again',
    pushErr: 'That did not work. You can turn it on later in Plugins → Mobile.',
    pushErr_denied: 'Notifications are blocked. Allow them for this site (or Home Screen app) in system settings, then try again.',
    pushErr_dismissed: 'Notifications were not allowed. Tap again whenever you are ready.',
    pushErr_https: 'Notifications need the outside (https) address.',
    homeAsk: 'On iPhone, add DSH to your Home Screen first to get task notifications:',
    ios: ['Tap Share at the bottom of Safari', 'Choose “Add to Home Screen”', 'Open DSH from the Home Screen and enter the code to connect'],
    genCode: 'Get a code',
    genAgain: 'Get a new code',
    codeLeft: 'Valid for %s · works once',
    codeGone: 'The code expired',
    codeErr: 'Could not create a code. Try again shortly.',
    copy: 'Copy',
    copied: 'Copied',
    copyFail: 'Could not copy. Press and hold the digits above to copy them.',
    handGo: 'Connect',
    handBusy: 'Connecting…',
    handShort: 'The code has 6 digits',
    handBad: 'Wrong or expired code. Get a new one in Safari.',
    handRate: 'Too many attempts. Wait a few minutes.',
    handNet: 'Cannot reach your computer. Check the network and tap Connect.',
    helpNet: 'Trouble connecting?',
    helpHand: 'Where is the code?',
    netLan: ['The phone must be on the same Wi-Fi as the computer', 'Keep the computer awake with DSH open', 'Office or school Wi-Fi often blocks devices from seeing each other: use the outside QR code instead'],
    netTun: ['Keep the computer awake with DSH open', 'The temporary outside address changes when the computer restarts: scan a new code', 'Make sure the phone is online'],
    netApp: 'Opened inside an app like WeChat? Tap “…” and choose Open in Browser',
    handHelp: ['Scan the QR code on your computer with the camera and connect in Safari first', 'In DSH in Safari, open Plugins → Mobile and tap “Get Home Screen code”', 'The code is valid for 2 minutes and works once'],
    foot: 'DSH · Phone access',
  }
  var html = document.documentElement
  var state = ''
  var pending = null
  var fromNotify = false
  var device = null
  var handBusy = false
  var codeTimer = 0
  try { html.lang = zh ? 'zh-CN' : 'en' } catch (e) {}

  function $(id) { try { return document.getElementById(id) } catch (e) { return null } }
  function text(id, s) { var e = $(id); if (e) e.textContent = s == null ? '' : String(s) }
  function vis(id, on) { var e = $(id); if (e) e.hidden = !on }
  function attr(e, k, v) { try { if (e && e.setAttribute) { if (v == null) e.removeAttribute(k); else e.setAttribute(k, String(v)) } } catch (x) {} }
  function later(fn, ms) { if (typeof setTimeout !== 'function') return 0; try { return setTimeout(fn, ms) } catch (e) { return 0 } }
  function stop(t) { try { if (t) clearTimeout(t) } catch (e) {} }
  function every(fn, ms) { if (typeof setInterval !== 'function') return 0; try { return setInterval(fn, ms) } catch (e) { return 0 } }
  function stopEvery(t) { try { if (t) clearInterval(t) } catch (e) {} }
  function https() { try { return location.protocol === 'https:' } catch (e) { return false } }
  function standalone() {
    try { if (navigator.standalone === true) return true } catch (e) {}
    try { return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) } catch (e) { return false }
  }
  function inapp() { return /MicroMessenger|\\bQQ\\/|Weibo|DingTalk|AliApp|Lark|Feishu|FBAN|FBAV|Instagram/i.test(navigator.userAgent || '') }
  function go(ms) {
    var fn = function () { try { location.replace('/') } catch (e) {} }
    if (!ms) fn(); else if (!later(fn, ms)) fn()
  }
  function note(s, tone) { text('msg', s || ''); attr($('msg'), 'data-tone', tone || null) }
  function button(id, label, fn) {
    var b = $(id)
    if (!b) return
    b.hidden = !label
    b.disabled = false
    b.textContent = label || ''
    b.onclick = fn ? function () { fn() } : null
  }
  function helpFor(kind) {
    var items = kind === 'hand' ? T.handHelp : (https() ? T.netTun : T.netLan).concat(inapp() ? [T.netApp] : [])
    text('hs', kind === 'hand' ? T.helpHand : T.helpNet)
    for (var i = 0; i < 4; i++) { text('h' + (i + 1), items[i] || ''); vis('h' + (i + 1), !!items[i]) }
    vis('help', true)
  }
  function show(k, desc) {
    state = k
    attr(html, 'data-s', k)
    var x = T[k] || T.scan
    text('t', x[0])
    text('d', desc == null ? x[1] : desc)
    try { document.title = x[0] + ' · DSH' } catch (e) {}
    vis('steps', k === 'scan')
    vis('hand', k === 'hand')
    vis('ios', false)
    vis('hcode', false)
    vis('help', false)
    button('b1')
    button('b2')
    note('')
    if (k === 'scan') { text('s1', T.steps[0]); text('s2', T.steps[1]); text('s3', T.steps[2]) }
    if (k === 'network') { button('b1', T.retry, retry); helpFor('net') }
    if (k === 'rate' && pending) button('b1', T.retry, retry)
    if (k === 'hand') { handReady(); helpFor('hand') }
  }

  // ── 配对：扫码来的 { code } 或主屏交接码 { handoff } ──
  function pair(body) {
    pending = body
    var hand = !!body.handoff
    if (!hand) show('wait')
    return fetch('/__dshm/pair', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) {
        return r.json().then(function (j) { return { ok: r.ok, status: r.status, j: j && typeof j === 'object' ? j : null } },
          function () { return { ok: r.ok, status: r.status, j: null } })
      })
      .then(function (x) {
        var j = x.j || {}
        var status = Number(x.status) || 0
        if (status === 200 && x.j && x.j.device) { pending = null; return paired(j.device) }
        var kind = status === 429 || j.error === 'rate' ? 'rate'
          : status === 403 && j.error === 'expired' ? 'expired'
            : 'network' // 5xx / 不是 JSON / 别的失败：码还可能有效，留着给「重试」
        if (hand) return handFail(kind === 'rate' ? 'rate' : kind === 'expired' ? 'bad' : 'net')
        if (kind === 'expired') pending = null
        show(kind)
      }, function () {
        if (hand) return handFail('net')
        show('network') // 配对码还在 pending 里：点「重试」原样再发
      })
  }
  function retry() { if (pending) pair(pending); else checkMe() }

  /** 配对成功：能开推送就停一下问一句，不然 300ms 后直接进 DSH */
  function paired(dev) {
    device = dev || null
    show('ok')
    var P = window.__dshmPush
    if (fromNotify || !P || !https()) return go(300)
    var settled = false
    var guard = later(function () { if (!settled) { settled = true; go(0) } }, 4000)
    P.status().then(function (s) {
      if (settled) return
      settled = true
      stop(guard)
      var st = s && s.state
      if (st === 'off' || st === 'stale') offerPush()
      else if (st === 'ios-home') offerHome()
      else go(300)
    }, function () { if (!settled) { settled = true; go(300) } })
  }
  function offerPush() {
    try { if (window.__dshmPush && typeof window.__dshmPush.prepare === 'function') window.__dshmPush.prepare() } catch (e) {}
    show('ok', T.pushAsk)
    button('b1', T.pushOn, enablePush)
    button('b2', T.enter, function () { go(0) })
  }
  function enablePush() {
    var b1 = $('b1')
    var b2 = $('b2')
    if (b1) { b1.disabled = true; b1.textContent = T.pushing }
    if (b2) b2.disabled = true
    note('')
    var fail = function (code) {
      if (b1) { b1.disabled = false; b1.textContent = T.pushRetry; if (code === 'denied') b1.hidden = true }
      if (b2) b2.disabled = false
      note(T['pushErr_' + code] || T.pushErr, 'err')
    }
    window.__dshmPush.enable({ deviceId: device && device.id }).then(function (r) {
      if (!r || !r.ok) return fail(r && r.error)
      note(T.pushDone, 'ok')
      if (b1) b1.textContent = T.pushOn
      go(900)
    }, function () { fail('') })
  }
  function offerHome() {
    show('ok', T.homeAsk)
    text('i1', T.ios[0]); text('i2', T.ios[1]); text('i3', T.ios[2])
    vis('ios', true)
    button('b1', T.genCode, genCode)
    button('b2', T.enterFirst, function () { go(0) })
  }
  function genCode() {
    var b1 = $('b1')
    if (b1) b1.disabled = true
    note('')
    fetch('/__dshm/handoff', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' })
      .then(function (r) { return r.json().catch(function () { return {} }).then(function (j) { return { ok: r.ok, j: j || {} } }) })
      .then(function (x) {
        if (!x.ok || !/^\\d{6}$/.test(String(x.j.code || ''))) throw new Error('code')
        showCode(String(x.j.code), Number(x.j.expires) || Date.now() + 120000)
      })
      .catch(function () { if (b1) b1.disabled = false; note(T.codeErr, 'err') })
  }
  function showCode(code, expires) {
    stopEvery(codeTimer)
    text('hv', code.slice(0, 3) + ' ' + code.slice(3))
    vis('hcode', true)
    button('b1')
    var c = $('hcopy')
    if (c) {
      c.textContent = T.copy
      c.onclick = function () {
        var done = function (ok) {
          if (!ok) { note(T.copyFail, 'err'); return }
          note('')
          c.textContent = T.copied
          later(function () { c.textContent = T.copy }, 1500)
        }
        try {
          var cb = navigator.clipboard
          if (cb && typeof cb.writeText === 'function') cb.writeText(code).then(function () { done(true) }, function () { done(legacyCopy(code)) })
          else done(legacyCopy(code))
        } catch (e) { done(legacyCopy(code)) }
      }
    }
    var tick = function () {
      var left = Math.max(0, Math.round((expires - Date.now()) / 1000))
      if (!left) {
        stopEvery(codeTimer)
        vis('hcode', false)
        note(T.codeGone)
        button('b1', T.genAgain, genCode)
        return
      }
      var mm = Math.floor(left / 60)
      var ss = left % 60
      text('hcd', T.codeLeft.replace('%s', mm + ':' + (ss < 10 ? '0' : '') + ss))
    }
    tick()
    codeTimer = every(tick, 1000)
  }

  function legacyCopy(s) {
    try {
      var ta = document.createElement('textarea')
      ta.value = s
      ta.setAttribute('readonly', '')
      ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0'
      document.body.appendChild(ta)
      ta.select()
      var ok = false
      try { ok = document.execCommand('copy') === true } catch (e) { ok = false }
      try { ta.parentNode.removeChild(ta) } catch (e) {}
      return ok
    } catch (e) { return false }
  }

  /** 交接码：先剥掉非数字再截 6 位（粘贴「482 913」「482-913」都能得到 482913） */
  function digits(v) { return String(v == null ? '' : v).replace(/\\D/g, '').slice(0, 6) }

  // ── 主屏 App（独立窗口）还没配对：输 6 位交接码 ──
  function handReady() {
    handBusy = false
    var hb = $('hb')
    if (hb) { hb.disabled = false; hb.textContent = T.handGo }
    var hc = $('hc')
    if (hc) {
      hc.disabled = false
      attr(hc, 'aria-label', T.hand[0])
      var take = function (raw) {
        var v = digits(raw)
        if (v !== hc.value) hc.value = v
        attr(hc, 'aria-invalid', null)
        note('')
        if (v.length === 6) submitHand()
      }
      hc.oninput = function () { take(hc.value) }
      hc.onpaste = function (e) {
        var text = ''
        try { text = (e && e.clipboardData && e.clipboardData.getData('text')) || '' } catch (x) { text = '' }
        if (!text) return // 读不到剪贴板：交给 oninput（maxlength 16，「482 913」不会先被截掉）
        try { e.preventDefault() } catch (x) {}
        take(text)
      }
      later(function () { try { hc.focus() } catch (e) {} }, 250)
    }
    var f = $('hand')
    if (f) f.onsubmit = function (e) { try { e.preventDefault() } catch (x) {} submitHand(); return false }
  }
  function submitHand() {
    if (handBusy) return
    var hc = $('hc')
    var v = hc ? digits(hc.value) : ''
    if (v.length !== 6) { note(T.handShort, 'err'); attr(hc, 'aria-invalid', 'true'); return }
    handBusy = true
    var hb = $('hb')
    if (hb) { hb.disabled = true; hb.textContent = T.handBusy }
    note('')
    pair({ handoff: v })
  }
  function handFail(kind) {
    if (state !== 'hand') show('hand')
    handBusy = false
    var hb = $('hb')
    if (hb) { hb.disabled = false; hb.textContent = T.handGo }
    var hc = $('hc')
    if (kind !== 'net' && hc) { hc.value = ''; attr(hc, 'aria-invalid', 'true'); try { hc.focus() } catch (e) {} }
    note(kind === 'rate' ? T.handRate : kind === 'net' ? T.handNet : T.handBad, 'err')
  }

  // 没带配对码：先同源问一下是不是已经配过（从外部网页点通知进来时，SameSite=Strict Cookie 不随首次跨站导航发出）
  function checkMe() {
    show('wait')
    fetch('/__dshm/me', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { if (r.ok) location.replace('/'); else show(standalone() ? 'hand' : 'scan') })
      .catch(function () { pending = null; show('network') })
  }

  function run() {
    // 通知里带来的会话 id：先存进 sessionStorage，配对成功跳到 / 之后由 client.js 接着打开那个会话
    var s = /[#&]dshm-session=([A-Za-z0-9._:@%\\/-]{1,160})/.exec(location.hash)
    if (s) {
      fromNotify = true
      try { sessionStorage.setItem('dshm.targetSession', decodeURIComponent(s[1])) } catch (e) {}
    }
    var m = /[#&]pair=([A-Za-z0-9_-]{8,64})/.exec(location.hash)
    if (!m) return checkMe()
    // 配对码别留在地址栏和历史记录里（只留在内存里给「重试」用）
    try { history.replaceState(null, '', location.pathname + location.search) } catch (e) {}
    pair({ code: m[1] })
  }
  text('ft', T.foot)
  run()
  // 已经停在这个页面上又扫了一次（只有 # 后面变了，页面不会重新加载）
  try { window.addEventListener('hashchange', run) } catch (e) {}
})()
</script>
</body></html>`

/**
 * 手机排版（只在窄屏生效，宽屏原样）。官方界面按桌面排的：侧栏一打开就和正文抢宽度，正文被挤成一条、字竖着排。
 * 这里让侧栏（和右侧栏）盖在正文上面，底下加一层半透明遮罩；正文宽度不变。
 * 官方的 class 名带构建时的哈希，只按名字里稳定的那段（_frame / _sidebarCol …）找；版面框架有
 * data-sidebar-collapsed / data-rightbar-collapsed 标着收起没有。
 * DSH 0.2.2 起窄屏自带手机抽屉（版面框架上有 data-sidebar-drawer：侧栏 z-index 71、遮罩 70，点会话自己收；
 * 右侧栏直接全屏）。这套样式只给没有原生抽屉的老版本：叠上去的话侧栏（40）被原生遮罩（70）盖住，整块发灰点不动。
 */
const FRAME = '[class*="_frame"]:has(> [class*="_sidebarCol"])'
const PLAIN = '[class*="_frame"]:not([data-sidebar-drawer]):has(> [class*="_sidebarCol"])'
export const MOBILE_CSS = `@media (max-width: 760px) {
${PLAIN} { grid-template-columns: 56px minmax(0, 1fr) minmax(0, 0px) !important; }
${PLAIN} > [class*="_centerCol"] { grid-column: 2; }
${PLAIN} > [class*="_handle"] { display: none !important; }
${PLAIN}:not([data-sidebar-collapsed]) > [class*="_sidebarCol"] { position: absolute; z-index: 40; top: 0; bottom: 0; left: 0; width: min(300px, 86vw); grid-row: 1; grid-column: 1; box-shadow: 0 0 32px rgba(0, 0, 0, .35); }
${PLAIN}:not([data-rightbar-collapsed]) > [class*="_rightbarCol"] { position: absolute; z-index: 40; top: 0; bottom: 0; right: 0; width: min(380px, 92vw); grid-row: 1; grid-column: 3; box-shadow: 0 0 32px rgba(0, 0, 0, .35); }
${PLAIN}:not([data-sidebar-collapsed])::after, ${PLAIN}:not([data-rightbar-collapsed])::after { content: ""; position: absolute; inset: 0; z-index: 39; background: rgba(0, 0, 0, .4); }
}`

/** 顶部连接状态小胶囊的样式（在 Shadow DOM 里，不和官方界面互相影响） */
const PILL_CSS = `:host{all:initial}
.p{position:fixed;top:calc(env(safe-area-inset-top,0px) + 6px);left:50%;transform:translate(-50%,0);display:flex;align-items:center;gap:8px;max-width:calc(100vw - 24px);box-sizing:border-box;min-height:32px;padding:5px 6px 5px 12px;border-radius:999px;background:rgba(24,24,28,.9);color:#fff;font:500 12.5px/1.3 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",Roboto,sans-serif;letter-spacing:.01em;box-shadow:0 10px 28px -6px rgba(0,0,0,.35),0 0 0 .5px rgba(255,255,255,.14) inset;-webkit-backdrop-filter:blur(18px) saturate(1.6);backdrop-filter:blur(18px) saturate(1.6);pointer-events:none;opacity:0;transition:opacity .22s ease,transform .26s cubic-bezier(.2,.8,.2,1)}
.p:not([data-on]){transform:translate(-50%,-10px)}
.p[data-on]{opacity:1}
.p[data-k=back]{padding-right:12px}
.p[hidden]{display:none}
.d{width:7px;height:7px;border-radius:50%;flex:none;background:#f5a524}
.p[data-k=off] .d{animation:pulse 1.4s ease-in-out infinite}
.p[data-k=gone] .d,.p[data-k=blocked] .d{background:#ff6b70}
.p[data-k=back] .d{background:#35c873}
.p[data-k=pause] .d{background:#8ea2ff}
.t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.b{pointer-events:auto;flex:none;font:inherit;font-weight:600;color:#fff;background:rgba(255,255,255,.16);border:0;border-radius:999px;padding:0 11px;min-height:24px;cursor:pointer;-webkit-tap-highlight-color:transparent;position:relative}
.b::before{content:"";position:absolute;inset:-10px -6px}
.b:active{background:rgba(255,255,255,.28)}
.b:focus-visible{outline:2px solid #8ea2ff;outline-offset:2px}
.b[hidden]{display:none}
@keyframes pulse{50%{opacity:.3}}
@media (prefers-reduced-motion:reduce){.p{transition:opacity .15s linear}.p:not([data-on]){transform:translate(-50%,0)}.p[data-k=off] .d{animation:none}}`

/**
 * 插在 DSH 首页 <head> 最前面（普通脚本，比页面自己的 module 脚本先跑）。
 *   - 局域网是明文 HTTP，不算「安全上下文」，crypto.randomUUID 没有 → 补上（官方界面要用）
 *   - 标一下 data-dsh-mobile，样式可以按需针对手机
 *   - 手机排版（MOBILE_CSS）；窄屏下点遮罩、点了会话 / 新会话就把侧栏收起（DSH 0.2.2 起的原生抽屉自己会收，不插手）
 *   - 窄屏下官方界面开右侧栏（全屏那种）时，会把对话区的外框横着滚走一截，关掉后也不回来，对话被切掉半边：关的时候滚回去
 *   - 通知直达会话：地址里带 #dshm-session=<id> 就存进 sessionStorage 并派发 dshm:session 事件，再把这个参数从地址栏清掉；
 *     已经开着的页面由 Service Worker postMessage({ type: 'dshm:session' }) 通知，走同一条路
 *   - iPhone：点输入框时别自动放大（加 maximum-scale=1；iOS 上双指缩放照样能用）
 *   - 浏览器原生推送桥 window.__dshmPush（PUSH_JS），打开页面时静默核对一次订阅（不弹权限）
 *   - 顶部安全区一颗连接状态小胶囊（Shadow DOM，挂在 <html> 上）：断网 / 被移除 / 连接暂停 / 已重新连接
 * 不改写 WebSocket / fetch / EventSource，不加 viewport-fit=cover，不加底部固定栏，不碰输入框和原生抽屉。
 */
export const BOOT_JS = `(function () {
  try {
    var c = window.crypto
    if (c && typeof c.randomUUID !== 'function' && typeof c.getRandomValues === 'function') {
      c.randomUUID = function () {
        var b = c.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
        var h = []; for (var i = 0; i < 16; i++) h.push((b[i] >> 4).toString(16), (b[i] & 15).toString(16))
        return h.slice(0, 8).join('') + '-' + h.slice(8, 12).join('') + '-' + h.slice(12, 16).join('') + '-' + h.slice(16, 20).join('') + '-' + h.slice(20, 32).join('')
      }
    }
  } catch (e) {}
  try { document.documentElement.setAttribute('data-dsh-mobile', '') } catch (e) {}
  try {
    var st = document.createElement('style')
    st.setAttribute('data-dshm', '')
    st.textContent = ${JSON.stringify(MOBILE_CSS)}
    ;(document.head || document.documentElement).appendChild(st)
  } catch (e) {}
  var FRAME = ${JSON.stringify(FRAME)}
  function narrow() { try { return window.matchMedia('(max-width: 760px)').matches } catch (e) { return false } }
  function close(f, which) {
    var b = which === 'right'
      ? f.querySelector('[class*="_rightbarCol"] button[aria-label*="收起右侧"], [class*="_rightbarCol"] button[aria-label*="ollapse"]')
      : f.querySelector('[class*="_sidebarCol"] [class*="_toggle"]')
    if (b) b.click()
  }
  document.addEventListener('click', function (e) {
    if (!narrow()) return
    var f = null
    try { f = document.querySelector(FRAME) } catch (err) { return }
    if (!f || f.hasAttribute('data-sidebar-drawer')) return // 原生抽屉：DSH 自己收，再点收起按钮反倒会把它重新打开
    var left = !f.hasAttribute('data-sidebar-collapsed')
    var right = !f.hasAttribute('data-rightbar-collapsed')
    if (e.target === f) { if (left) close(f, 'left'); if (right) close(f, 'right'); return } // 点的是遮罩
    if (!left || !e.target.closest) return
    var t = e.target.closest('[class*="_sessionRow"], [class*="_newSession"], [class*="_panelRow"]')
    if (t && t.closest('[class*="_sidebarCol"]')) setTimeout(function () { close(f, 'left') }, 150)
  }, true)
  function unshift() {
    if (!narrow()) return
    var c = document.querySelector('[class*="_centerCol"]')
    if (!c) return
    var all = c.querySelectorAll('*')
    for (var i = 0; i < all.length; i++) {
      var t = all[i]
      if (!t.scrollLeft) continue // 没横着滚走的直接跳过：省掉大半 getComputedStyle（读样式会强制重排）
      if (getComputedStyle(t).overflowX === 'hidden') t.scrollLeft = 0
    }
  }
  var unshiftTimer = 0
  function unshiftSoon() {
    if (!narrow() || unshiftTimer) return // 窄屏下按需跑一次，别把同一轮改动排两遍
    requestAnimationFrame(unshift)
    unshiftTimer = setTimeout(function () { unshiftTimer = 0; unshift() }, 400)
  }
  function openSession(id) {
    try { sessionStorage.setItem('dshm.targetSession', id) } catch (e) {}
    try { window.dispatchEvent(new CustomEvent('dshm:session', { detail: id })) } catch (e) {}
  }
  // 通知直达会话：地址里带 #dshm-session=<id> 就记下来交给 client.js 切会话，再把这个参数从地址栏里清掉
  function takeSession() {
    try {
      var raw = location.hash || ''
      if (raw.indexOf('dshm-session=') < 0) return
      var m = /[#&]dshm-session=([A-Za-z0-9._:@%\\/-]{1,160})/.exec(raw)
      if (!m) return
      var id = m[1]
      try { id = decodeURIComponent(id) } catch (e) {}
      // 只摘掉这一个参数（连着它旁边的一个分隔符），别的（官方界面自己的 hash）原样留着
      var hash = raw.replace(/&dshm-session=[^&]*/, '').replace(/dshm-session=[^&]*&?/, '')
      if (hash === '#') hash = ''
      try { history.replaceState(history.state, '', location.pathname + location.search + hash) } catch (e) {}
      openSession(id)
    } catch (e) {}
  }
  takeSession()
  window.addEventListener('hashchange', takeSession)
  try {
    new MutationObserver(function (ms) {
      if (!narrow()) return
      for (var i = 0; i < ms.length; i++) {
        var f = ms[i].target
        if (!f.hasAttribute('data-rightbar-fullscreen') && f.matches(FRAME)) { unshiftSoon(); return }
      }
    }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-rightbar-fullscreen', 'data-rightbar-collapsed'] })
  } catch (e) {}
  if (/iPhone|iPad|iPod/.test(navigator.userAgent)) {
    document.addEventListener('DOMContentLoaded', function () {
      var m = document.querySelector('meta[name=viewport]')
      if (m && !/maximum-scale/.test(m.content)) m.content += ', maximum-scale=1'
    })
  }

  // ── 点通知时页面已经开着：Service Worker 发 { type: 'dshm:session', session } 过来，照样交给 client.js 切会话 ──
  try {
    var swc = navigator.serviceWorker
    if (swc && typeof swc.addEventListener === 'function') {
      swc.addEventListener('message', function (e) {
        try {
          var d = e && e.data
          if (!d || d.type !== 'dshm:session' || typeof d.session !== 'string') return
          if (e.origin && e.origin !== location.origin) return
          var id = d.session
          if (!id || id.length > 256 || /[\\u0000-\\u001f\\u007f]/.test(id)) return
          openSession(id)
          try { if (e.ports && e.ports[0]) e.ports[0].postMessage({ ok: true }) } catch (err) {}
        } catch (err) {}
      })
      if (typeof swc.startMessages === 'function') swc.startMessages()
    }
  } catch (e) {}

  // ── 顶部连接状态小胶囊 ──
  var zh = /^zh/i.test((navigator && navigator.language) || '')
  var TX = zh
    ? { off: '连不上电脑 · 重试中', gone: '这台手机已被移除', regone: '重新配对', back: '已重新连接', pause: '连接已暂停', repause: '点此刷新', blocked: '外网访问已关闭' }
    : { off: 'Cannot reach your computer · retrying', gone: 'This phone was removed', regone: 'Pair again', back: 'Reconnected', pause: 'Connection paused', repause: 'Tap to refresh', blocked: 'Outside access is turned off' }
  function later(fn, ms) { if (typeof setTimeout !== 'function') return 0; try { return setTimeout(fn, ms) } catch (e) { return 0 } }
  function stop(t) { try { if (t) clearTimeout(t) } catch (e) {} }
  var pill = null
  var pillKind = ''
  var pillHideTimer = 0
  function pillEl() {
    if (pill) return pill
    try {
      var host = document.createElement('dshm-status')
      if (!host || typeof host.attachShadow !== 'function') return null
      host.setAttribute('data-dshm', '')
      host.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:80;pointer-events:none;display:block'
      var root = host.attachShadow({ mode: 'closed' })
      root.innerHTML = '<style>' + ${JSON.stringify(PILL_CSS)} + '</style><div class="p" role="status" aria-live="polite" hidden><span class="d"></span><span class="t"></span><button type="button" class="b" hidden></button></div>'
      document.documentElement.appendChild(host)
      pill = { box: root.querySelector('.p'), t: root.querySelector('.t'), b: root.querySelector('.b'), act: null }
      pill.b.addEventListener('click', function () { if (pill.act) pill.act() })
    } catch (e) { pill = null }
    return pill
  }
  function pillShow(kind, label, act) {
    var p = pillEl()
    if (!p) return
    stop(pillHideTimer)
    pillKind = kind
    p.box.setAttribute('data-k', kind)
    p.t.textContent = TX[kind]
    p.b.hidden = !label
    p.b.textContent = label || ''
    p.act = act || null
    p.box.hidden = false
    later(function () { if (pillKind === kind) p.box.setAttribute('data-on', '') }, 16)
  }
  function pillHide(kind) {
    if (!pill || (kind && pillKind !== kind)) return
    var p = pill
    pillKind = ''
    p.box.removeAttribute('data-on')
    pillHideTimer = later(function () { if (!pillKind) p.box.hidden = true }, 280)
  }
  function reload() { try { location.reload() } catch (e) {} }

  // 什么时候去问一下 /__dshm/me：页面回到前台、恢复网络、从 bfcache 回来；失败按 2s → 30s 退避重试
  //   200 + JSON 里有 device 才算连上；401 = 被移除；403 = 外网访问关了（不再刷错）；5xx / 网络 / 超时 / 乱码 = 连不上
  var probe = { busy: false, fails: 0, retry: 0, everLive: false, dead: 0, gone: false, synced: false }
  function visible() { try { return document.visibilityState !== 'hidden' } catch (e) { return true } }
  function schedule(ms) { stop(probe.retry); probe.retry = later(function () { probe.retry = 0; check() }, ms) }
  function check() {
    if (probe.busy || probe.gone || !visible() || typeof fetch !== 'function') return
    probe.busy = true
    var settled = false
    var ctl = null
    try { if (typeof AbortController === 'function') ctl = new AbortController() } catch (e) { ctl = null }
    var finish = function () { if (settled) return false; settled = true; stop(timer); probe.busy = false; return true }
    // 5 秒超时连读 body 一起算：头回来了、body 卡住也照样判连不上
    var timer = later(function () { try { if (ctl) ctl.abort() } catch (e) {} if (finish()) failed() }, 5000)
    var init = { credentials: 'same-origin', cache: 'no-store' }
    if (ctl) init.signal = ctl.signal
    try {
      fetch('/__dshm/me', init).then(function (r) {
        if (settled) return
        if (r.status === 401) { if (finish()) removed(); return }
        if (r.status === 403) { if (finish()) blocked(); return }
        if (r.status !== 200) { if (finish()) failed(); return }
        return r.json().then(function (j) {
          if (!finish()) return
          if (j && typeof j === 'object' && j.device) reachable(j)
          else failed()
        }, function () { if (finish()) failed() })
      }, function () { if (finish()) failed() }).catch(function () {})
    } catch (e) { if (finish()) failed() }
  }
  function failed() {
    probe.fails++
    pillShow('off')
    schedule(Math.min(30000, 2000 * Math.pow(2, probe.fails - 1)))
  }
  function removed() {
    probe.gone = true
    stop(probe.retry)
    pillShow('gone', TX.regone, reload)
  }
  // 外网访问被电脑关了：如实说，不再定时重试；回到前台 / 恢复网络时还会再问一次，开回来就「已重新连接」
  function blocked() {
    probe.fails = Math.max(probe.fails, 1)
    stop(probe.retry)
    pillShow('blocked')
  }
  function reachable(j) {
    var wasDown = probe.fails > 0
    probe.fails = 0
    stop(probe.retry)
    if (wasDown) {
      pillShow('back')
      pillHideTimer = later(function () { pillHide('back') }, 1500)
    } else { pillHide('off'); pillHide('blocked') }
    if (!j || typeof j !== 'object') return
    if (j.device && j.device.id && !probe.synced) {
      probe.synced = true
      try { if (window.__dshmPush) window.__dshmPush.sync(j.device.id, j.push).catch(function () {}) } catch (e) {}
    }
    // 只在这一页确实连上过（live=true）之后、又连着两次看到没连着，才提示刷新：刚打开页面时还没连上不算
    if (j.live === true) { probe.everLive = true; probe.dead = 0; pillHide('pause') }
    else if (j.live === false && probe.everLive) {
      probe.dead++
      if (probe.dead >= 2) pillShow('pause', TX.repause, reload)
      else schedule(5000)
    }
  }
  try {
    window.addEventListener('online', function () { probe.fails = Math.min(probe.fails, 1); check() })
    window.addEventListener('offline', function () { if (!probe.gone) { probe.fails = Math.max(probe.fails, 1); pillShow('off'); schedule(2000) } })
    window.addEventListener('pageshow', function (e) { if (e && e.persisted) check() })
    document.addEventListener('visibilitychange', function () { if (visible()) check() })
  } catch (e) {}
  later(check, 2500) // 打开后先让官方界面连上，再问一次（顺便静默核对推送订阅）
})()
;${PUSH_JS}`

/**
 * 「添加到主屏幕」：名字、图标、独立窗口打开（不带浏览器地址栏）。
 * 图标地址带 ?v=<图标版本>：换了自定义图标（或默认图标改版）地址就变，不会拿到缓存里的旧图。
 */
export function manifestJson(ver = DEFAULT_ICON_VERSION) {
  const v = encodeURIComponent(ver)
  return JSON.stringify({
    name: 'DSH',
    short_name: 'DSH',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#141414',
    theme_color: '#141414',
    icons: [
      { src: `/__dshm/icon-192.png?v=${v}`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `/__dshm/icon-512.png?v=${v}`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `/__dshm/icon-512.png?v=${v}`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  })
}

/** 主屏幕图标、标题、状态栏颜色：排在官方的 manifest 前面（浏览器认第一个） */
function pwaTags(ver) {
  const v = encodeURIComponent(ver)
  return [
    `<link rel="manifest" href="/__dshm/manifest.webmanifest?v=${v}">`,
    `<link rel="apple-touch-icon" href="/__dshm/icon-180.png?v=${v}">`,
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-title" content="DSH">',
    '<meta name="theme-color" content="#f7f7f8" media="(prefers-color-scheme: light)">',
    '<meta name="theme-color" content="#141414" media="(prefers-color-scheme: dark)">',
  ].join('')
}

const BOOT_SCRIPT = '<script src="/__dshm/boot.js"></script>'
export const bootTag = (ver = DEFAULT_ICON_VERSION) => BOOT_SCRIPT + pwaTags(ver)
/** 用默认图标时插进去的那一段 */
export const BOOT_TAG = bootTag()

/** 把 boot.js 插到 <head> 紧后面；没有 <head> 就放最前面。ver：当前主屏图标的版本 */
export function injectBoot(html, ver = DEFAULT_ICON_VERSION) {
  if (html.includes(BOOT_SCRIPT)) return html
  const tag = bootTag(ver)
  const m = /<head[^>]*>/i.exec(html)
  return m ? html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length) : tag + html
}
