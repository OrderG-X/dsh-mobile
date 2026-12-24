<div align="center">

![dsh-mobile — scan a QR code and use DSH from your phone](assets/hero.svg)

<p>
  <a href="https://github.com/OrderG-X/dsh-mobile/releases"><img src="https://img.shields.io/github/v/release/OrderG-X/dsh-mobile?label=release&color=4D6BFE" alt="release" /></a>
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT" />
  <a href="https://github.com/awesome-dsh-plugin/awesome-dsh-plugin"><img src="https://img.shields.io/badge/DSH-plugin-4D6BFE" alt="DSH plugin" /></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-000000" alt="macOS | Windows | Linux" />
  <img src="https://img.shields.io/badge/no%20app-no%20account-3fb950" alt="No app, no account" />
</p>

<p>
  <a href="README.md">简体中文</a> ·
  <a href="README.en.md"><b>English</b></a>
</p>

**DSH is running a task on your computer and you have to leave? Scan once and keep watching and replying from your phone.**

</div>

> **What it is:** a DeepSeek Harness (DSH) plugin to use the DSH on your computer from a phone browser: scan a QR code, then follow tasks, reply and approve. It goes through a free Cloudflare tunnel, so it works on mobile data too, with no app to install.
>
> **Use it for:** "I'm heading out and want to keep an eye on the task", "reply or approve while I'm away from the computer".
>
> **Install:** on the DSH Plugins page, click Add plugin and enter `@orderg-x/dsh-mobile` (an npm package), then restart DSH. Works on macOS, Windows and Linux.

<p align="center">

![Turn on phone access on the computer, scan with the phone, reply from the phone; both stay in sync](assets/demo.en.gif)

</p>
<p align="center"><sub>Animated demo with sample data.</sub></p>

## Why

| | |
|---|---|
| 📱 **Scan and go** | No app, no account. Point the phone camera at the QR code and the phone browser opens the same DSH as your computer. |
| 🔄 **Same sessions, live** | A message sent from the phone shows up on the computer at once; you see the model's progress on the phone as it happens. |
| 🌍 **Works anywhere** | Starts a free Cloudflare tunnel (HTTPS) automatically; you can also switch to a Cloudflare Named Tunnel (fixed domain) or your own HTTPS URL (Tailscale / Caddy / reverse proxy) so the address survives reboots. |
| 🔔 **Native browser push** | Turn on zero-dependency Web Push right on your phone (iPhone Home Screen / Android Chrome / desktop browsers) with no extra app, or add Bark / ntfy / Telegram / chat-bot webhooks; tap to jump straight to that session. |
| ☕ **Stay awake during tasks** | Prevents idle sleep while tasks are running (macOS, Windows and Linux) so long runs don't drop; closing a laptop lid still sleeps. |
| 🔐 **Only your paired phones** | Each QR code works once and expires in 10 minutes; every phone gets its own credential you can rename or revoke, and phones can sign themselves out too. |

## Install

On the DSH Plugins page, click **Add plugin** and enter the package name:

```
@orderg-x/dsh-mobile
```

It is an npm package. When DSH installs by package name and can't reach the official npm registry, it falls back to the npmmirror mirror in China, so GitHub is never needed. You can also enter the release tarball `https://github.com/OrderG-X/dsh-mobile/releases/latest/download/dsh-mobile.tgz`, which needs GitHub access.

**Restart DSH** afterwards. It shows up as "Mobile" on the DSH Plugins page.

**DSH version compatibility**: the installation requirement accepts 0.3.x and 0.4.x (including alpha, RC and stable patch releases in these series); earlier-version installation eligibility is preserved without a new minimum. macOS and Windows were exercised on 0.3.0-rc.4, 0.3.0-rc.5 and 0.4.0-alpha.1, including browser pairing, host restart, messaging and approval notification. These are the versions actually tested. New releases in the same series do not need a version exemption merely because their version number changes; actual compatibility still needs regression testing. DSH 0.5.x and later are outside this compatibility claim.

**Updating:** on DSH 0.2.2 or later, open it on the Plugins page and click "Update to …". On older DSH, uninstall it and add it again as above. A new version can be installed about a day after release, because the pnpm that DSH uses skips brand-new versions by default. To get it right away, uninstall it and add the release tarball instead (a tarball install can't use Update later).

> **Upgrading from 0.2.x:** from 0.3.0 the package is called `@orderg-x/dsh-mobile` (`dsh-mobile` on npm is someone else's package). After installing it, remove the old "dsh-mobile" on the Plugins page and restart DSH. While the old one is still installed the new one stays off and only asks you to remove it. Your settings are kept; the internet address changes, so scan the QR code once more on the phone.

## Use

1. **On the computer**: click the phone button in the session header (or DSH → Plugins → Mobile) and turn on "Allow phone access".
2. **On the phone**: scan the QR code with the camera. It works at home and on the go.
3. **Later**: just open the same address on the phone (add it to the home screen, see the FAQ). It survives DSH restarts, so no rescan.
4. **Want the phone to buzz?** Add a push address, see "Phone notifications" below.

While a phone is connected, the phone button in the header shows a green dot. If you cannot scan, use "Copy link" and open it on the phone (works once, within 10 minutes).

## Phone notifications (native Web Push + webhooks)

Don't want to keep checking? `dsh-mobile` supports **native browser Web Push (recommended, zero third-party apps)** alongside **8 webhook push services** — use either or both:

- **Native browser Web Push:** after pairing over HTTPS, turn it on from the pairing success screen or on the phone under **Plugins → Mobile** (on iPhone, add DSH to your Home Screen first — if the Home Screen app asks to pair, generate a **6-digit handoff code** in Safari; a fixed domain is recommended for long-term push).
- **Third-party webhooks:** paste a Bark / ntfy / ServerChan / Feishu / WeCom / DingTalk / Telegram / custom webhook address under **Notifications** on your computer.

DSH pushes a message (session title and status only, never conversation content; tapping opens that session) when:

- **a task finishes** (only runs longer than 30 seconds, so quick back-and-forth and manual cancellations stay quiet; a run that stops with an error counts too)
- **DSH waits for your approval or answer** (the card still shows in DSH as usual; the notification never decides for you)

Tap "Send a test" and you're done once the phone buzzes. Each kind can be turned off. Notifications carry only the session title and status, never conversation content; tapping one jumps straight to that session.

| Service | Where to get the address |
|---|---|
| **Bark** (iPhone) | Install Bark from the App Store; copy the `https://api.day.app/…` line it shows |
| **ntfy** (Android / iPhone) | Install ntfy, subscribe to a hard-to-guess topic, paste `https://ntfy.sh/<topic>` |
| **ServerChan** (WeChat) | Sign in at sct.ftqq.com and paste your SendKey (starts with `SCT`) |
| **Feishu / Lark, WeCom, DingTalk** | Add a custom bot to a group and copy its webhook URL |
| **Telegram** | `https://api.telegram.org/bot<bot token>/sendMessage?chat_id=<your chat id>` |

Any other URL is treated as a generic webhook: it gets a JSON POST with `title`, `body` and `url`.

> The first time outside access is turned on, Cloudflare's official cloudflared (about 20 MB) is downloaded automatically, which takes about half a minute. Meanwhile a temporary code is shown and swapped when the tunnel is ready.

## How it works

<p align="center">

![The phone reaches a gateway on the computer through a Cloudflare tunnel; the gateway checks pairing and forwards to the DSH web UI](assets/how-it-works.en.svg)

</p>

The plugin runs a small gateway inside DSH (port 18765 by default) and forwards the phone's requests to DSH's own web UI on the computer. The phone runs the official DSH web UI, so sessions and settings are exactly what you have on the computer.

<details>
<summary><b>Technical details</b></summary>

- DSH desktop's web UI requires a login: supports both DSH 0.2.2 (trades the launch token for a session cookie) and DSH 0.2.3+ (registers a dedicated authentication provider and owner Peer); host credentials never reach the phone.
- The phone's own credential is issued by the gateway (HttpOnly, SameSite=Strict). Only its hash is stored on disk. A credential only works on the path it was paired on: one paired over Wi-Fi (plain HTTP) is refused on the outside tunnel.
- The Mobile settings (switch, QR code, outside connection, paired phones) can only be managed in DSH on the computer; a phone cannot read the pairing code and only sees its own connection card (reconnect / sign out).
- The local network is plain HTTP, which lacks some "secure context" browser APIs; the gateway adds the one DSH needs.
- When a live connection is idle, the gateway sends keepalive pings toward the phone so tunnels and carriers don't drop it.
- Outside access defaults to `cloudflared tunnel --url` (a trycloudflare.com quick tunnel), and optionally supports a Cloudflare Named Tunnel (started via a 0600 temporary token file cleaned up on exit) or your own HTTPS reverse proxy (Tailscale Serve / Caddy); the gateway's pairing still guards the door.
- In quick tunnel mode, the tunnel keeps running in the background when DSH quits (it uses almost nothing) and is picked up again next time; turning off phone access stops it. Named tunnel mode stops cleanly when DSH quits.
- Keep-awake uses built-in OS tools (`caffeinate` on macOS, `systemd-inhibit` on Linux, `SetThreadExecutionState` on Windows) with zero extra dependencies.

</details>

## Security

A paired phone can make DSH work on this computer, just like sitting at it. So:

| Situation | What to do |
|---|---|
| QR codes | Scan only with your own phone; never send the code to anyone or post a screenshot |
| Lost phone | Remove it under "Paired phones"; it is disconnected at once |
| Public Wi-Fi | Same-Wi-Fi mode is plain HTTP; use the outside code (HTTPS) instead |
| Not using it | Turn off "Allow phone access"; the gateway stops listening |

Data lives in `~/.dsh/dsh-mobile/`: `state.json` (switches and connection settings, 0600), `devices.json` (paired phones, 0600), `vapid.json` (Web Push signing key, 0600), `push-subs.json` (Web Push subscriptions, 0600), `mobile.log`, `tunnel.json` and `cloudflared.log` (outside tunnel), and `bin/cloudflared` if downloaded.

## FAQ

<details>
<summary><b>Do I need to install an app?</b></summary>

No. Scan with the phone camera and it opens in the phone browser.

</details>

<details>
<summary><b>Do I have to scan again after a restart?</b></summary>

Not after restarting DSH. With the free quick tunnel, restarting the computer, turning off phone access, or disabling/uninstalling the plugin changes the address and requires one rescan. If you want a permanent address across reboots, open **Outside access** and switch to **Cloudflare fixed domain** or **Your own HTTPS URL** (point your tunnel or reverse proxy to the local target shown in settings, `http://127.0.0.1:<port>`, and preserve the original `Host` header plus `X-Forwarded-Proto: https` for custom proxies).

</details>

<details>
<summary><b>Is it fast enough on mobile data in mainland China?</b></summary>

Yes for everyday use. Cloudflare's free network has no points of presence in mainland China, so requests travel abroad and back: the first load takes a second or two, after that watching tasks and sending messages feels fine. A weak signal makes it noticeably slower.

</details>

<details>
<summary><b>What if someone else gets my QR code?</b></summary>

A code works once and expires in 10 minutes, so a code you already scanned is useless. If someone did scan it first, the phone shows up under "Paired phones"; remove it.

</details>

<details>
<summary><b>Can I open it like an app from the home screen?</b></summary>

Yes. On iPhone open the address in Safari, tap Share → Add to Home Screen; on Android open it in Chrome and choose Add to Home screen or Install app. Launched from the icon it runs full screen without the address bar.

</details>

<details>
<summary><b>Can I use my own home screen icon?</b></summary>

Yes. Save a PNG on the computer as `~/.dsh/dsh-mobile/icon.png` (on Windows `%USERPROFILE%\.dsh\dsh-mobile\icon.png`; if you set `DSH_HOME`, the `dsh-mobile` folder under it). No DSH restart needed.

- Use 1024×1024 and no transparency: iPhone fills transparent areas with black. The file must be 2 MB or less.
- An icon already on the phone won't change by itself. iPhone only fetches the icon at Add to Home Screen, so remove it from the home screen and add it again.
- Delete the file to go back to the default icon. Plugin updates don't touch it.

</details>

<details>
<summary><b>Does it work while the computer sleeps?</b></summary>

No. Nothing works once the computer is asleep or DSH is closed. The plugin keeps the computer from idling to sleep while tasks are running by default (or always, configurable in settings), though closing a laptop lid still puts it to sleep.

</details>

## Limitations

- The phone shows DSH's web UI: the side panels slide over the page and close when you tap outside; nothing else is re-laid out for phones.
- Outside access uses Cloudflare's free quick tunnels, which have no uptime guarantee.
- macOS, Windows and Linux are tested end to end every day (install DSH → pair by QR → cloudflared downloaded and tunnel started → same address after a restart); day-to-day use is mostly DSH desktop on macOS.

## Development

```sh
npm test   # script tests for the gateway, pairing, live connections and keepalive
```

## Feedback

Found a bug or want a feature? [Open an issue](https://github.com/OrderG-X/dsh-mobile/issues/new/choose). Including your DSH and plugin versions helps a lot.

## License

MIT
