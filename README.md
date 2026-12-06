# GNOME Island

A Dynamic Island for GNOME Shell 51 on Wayland. The top bar goes away and a single black pill floats at the top centre of the screen. It shows music, volume and brightness, notifications, timers, downloads, privacy dots and Claude Code sessions, and it morphs between them with springs measured frame by frame from Apple's own footage.

> **Status: work in progress.** The design is final and the code is tested in a fake shell (230+ tests), but it has **not run on a real desktop yet**. Don't install it on a machine you care about until a release is tagged.

![Idle](docs/screenshots/idle.png)

## What it shows

| | |
|---|---|
| ![Music](docs/screenshots/music-compact.png) | ![Music expanded](docs/screenshots/music-expanded.png) |
| **Music**: cover art and a waveform tinted by the art | **Click** for the full player |
| ![Control centre](docs/screenshots/control-centre.png) | ![Volume](docs/screenshots/volume-hud.png) |
| **Click the clock** for Wi-Fi, Bluetooth, sliders, power, workspaces and the calendar | **Volume and brightness** replace GNOME's pop-ups |
| ![Notification](docs/screenshots/notification.png) | ![Timer](docs/screenshots/timer.png) |
| **Notifications** from every app drop in | **Timers** keep running when the shell reloads |
| ![Claude needs you](docs/screenshots/claude-needs-you.png) | ![Claude pulse](docs/screenshots/claude-pulse.png) |
| **Claude Code** asks for permission: it drops in once | then pulses orange until you answer; click to jump to the window |
| ![Usage](docs/screenshots/claude-usage.png) | ![Split](docs/screenshots/split-bubble.png) |
| **Usage rings** (5 h and week) turn red at 80 % | **Two activities**: a split bubble; click it to swap |

Privacy dots (camera green, mic orange, screen recording red) sit next to whatever is showing:

![Privacy dots](docs/screenshots/privacy-dots.png)

The screenshots come from the interactive design mock, [`docs/mock.html`](docs/mock.html). Open it in a browser: it has every state, an autoplay tour and slow motion.

## Interaction

- **Hover**: grows slightly.
- **Click**: expands the current activity (the music player, for example); on the idle clock, the control centre.
- **Right-click**: control centre, from any state.
- **Long press**: opens the app (on the idle clock, the overview).
- **Esc** or a click outside: closes it.
- **Ctrl+Alt+K**: control centre.

It stays on top of maximized windows. True fullscreen apps (games, videos) hide it; push the mouse against the top edge to bring it back, and it leaves again when you move away. Alerts that arrive during fullscreen wait until you leave it. In the overview the normal top bar slides back in, so tray icons stay reachable.

## How it's built

- **Extension** (`extension/`): draws and animates the island. A custom spring solver drives the morphs (Clutter has no spring easing). Sources read MPRIS, the OSD, the message tray, UPower, the camera and mic monitors and the screencast state. Every handler is guarded, `disable()` restores everything, and there is no `pushModal`.
- **Helper** (`helper-rs/`): a small Rust user service on the session bus (zbus). It reports Claude Code sessions and "needs you" events (through a Claude Code hook, in about 60 ms), usage limits, downloads and timers. It uses 4.4 MB of RAM and 0.2 % CPU when idle. `island-helper ctl timer 10m "tea"` starts a timer from the terminal.
- **Geometry and motion**: [`docs/reference.md`](docs/reference.md), section 6. Sizes and springs were measured from Apple's WWDC23 footage; the expanded width matches Apple's published 371 pt to within 0.04 pt.
- **GNOME internals** this relies on: [`docs/shell-internals.md`](docs/shell-internals.md).

## Tests

```
npm test
```

The tests run in Node against a fake shell, plus `gjs` for the pure modules and the helper on a private D-Bus. They never touch the running session.

## Licence

GPL-2.0-or-later. "Dynamic Island" is a trademark of Apple Inc. This project is not affiliated with Apple or the GNOME Foundation.
