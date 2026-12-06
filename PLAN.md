# GNOME Island: plan (2026-12-06)

A 1:1 copy of Apple's Dynamic Island for GNOME 51 on Wayland, for this PC first and public later.

## Chris's choices (2026-12-06)

| Topic | Choice |
|---|---|
| Content | Music, volume and brightness pop-ups, all notifications (with do-not-disturb), Claude sessions + "needs you" + usage limits, timers, downloads, battery and charging, screen recording, mic and camera in use |
| Placement | The top bar is hidden and only the island floats, top-centre |
| Look | 1:1 Apple: a pure black pill, Apple's spring morph and proportions |
| Top-bar things | The island holds all of them: clicked while idle, it expands into a control centre (Wi-Fi, sound, power, calendar) |
| Interaction | Apple way: hover grows it a little, click expands it, long press opens the app, Esc or a click outside closes it |
| Two activities at once | Split bubble, as on the iPhone; clicking the bubble swaps the two |
| Workspaces and overview | Dash to Dock and the Super key; workspace dots in the expanded island |
| Music pill | Island replaces `dynamic-music-pill` (turned off, not removed) |
| Release | Everything in one release; private first, public later (GitHub + extensions.gnome.org) |

## Starting point

- `~/Projects/island`: the stub from 2026-11-28 (uuid `island@christianafram.github.io`, `shape.js`, an MPRIS start). Reused.
- `~/Projects/clawd-pill`: Claude session count, usage reading, a pure model, a fake-shell test harness. Ported into the island's helper.
- Skill: `gnome-shell-extension-safely`, which covers the architecture, testing without touching the live session and the dconf isolation trap.

## Architecture

- **Extension (draws, animates, takes clicks).** One island actor added with `Main.layoutManager.addChrome`, top-centre on the 3440 px screen.
  - A morph engine: our own spring solver (Clutter has no spring easing) drives width, height and corner radius from one timeline.
  - A priority engine decides what is shown: the main pill, the split bubble, or the expanded card.
- **Helper (user systemd service, read-only, session D-Bus).** It reports:
  - Claude sessions and "waiting for you" (code from clawd-pill)
  - usage, from `~/.claude` usage logs
  - downloads, by watching `~/Downloads` for `.part` and `.crdownload` files
  - timers, which keep running when the extension reloads

  It sends one small JSON view, coalesced so the island renders at most once every 100 ms.
- **Inside the shell, all async:**
  - MPRIS for music
  - UPower for battery
  - the OSD manager for the volume and brightness pop-ups
  - the message tray for notifications
  - the screen-recording state
  - the privacy indicators for mic and camera
- **Safety:** one timer registry, an "alive" flag, a guard around every handler (quiet error state after repeated errors), a full clean-up in `disable()`, no `pushModal`.

## Activities, highest priority first

1. Claude "needs you" (permission or question waiting) shows as an orange pulse. A click jumps to that session's window.
2. Incoming notification: drops in, holds about 5 s, then slides back. Do-not-disturb is a toggle in the expanded island.
3. Volume and brightness replace GNOME's pop-ups and show as a thin bar inside the pill.
4. Screen recording, mic or camera in use: a small dot, always visible.
5. Timer, download progress, charging.
6. Music: cover art on the left and a waveform on the right. Expanded, it shows the full player with seek bar and controls.
7. Claude running and usage rings (5 h / week; turns red at 80 %).
8. Idle: the clock. A click opens the control centre: Wi-Fi, Bluetooth, sound, power, calendar, workspace dots, do-not-disturb.

The two highest activities take the pill and the bubble. Clicking the bubble swaps them.

## Phases

| # | Phase | Done when |
|---|---|---|
| 0 | **Reference and design**: measure Apple's island frame by frame from videos (sizes, radius, spring timing, shadows); HTML mock of every state and morph; Chris approves it; rated 9.5+ | Mock approved |
| 1 | **Skeleton**: hide the top bar safely; island actor; morph engine; idle clock; hover, click, long press, Esc | Morphs smoothly in the headless test shell |
| 2 | **Control centre**: reuse GNOME's own Quick Settings and calendar inside the expanded island | Wi-Fi, sound and power all work from the island |
| 3 | **Music + OSD** | Spotify and Firefox media; volume and brightness keys |
| 4 | **Notifications + do-not-disturb** | Banners from every app land in the island and none appear twice |
| 5 | **Claude + usage** (port from clawd-pill) | "Needs you" shows within 2 s |
| 6 | **Timers, downloads, battery, recording, mic and camera** | Each one shown live |
| 7 | **Split bubble + priority engine** | Music and Claude at once, swap works |
| 8 | **Hardening**: reviewer agent on the code, many enable/disable cycles, lock screen, GNOME upgrade check, conflicts | Review clean, no leaks |
| 9 | **Install** in two stages: copy files, then enable while Chris is present (one logout) | Runs on his desktop |
| 10 | **Public**: public twin, README with GIFs, extensions.gnome.org | Later, his call |

Building: contract first, then parallel builder agents (engine, control centre, sources, helper). Each phase is tested before the next starts.

## Risks and how we handle them

- **Notifications and the control centre need GNOME internals** (private message tray and Quick Settings parts). They can break with a GNOME update. Each gets a short test first, its own off-switch, and a fallback to GNOME's normal banner and menu.
- **Hiding the top bar**: other extensions hook into it (Just Perfection, Blur my Shell, AzClock, Coucou, Vitals, Dash to Dock). Read their code first and test with all of them enabled.
- **Font**: Apple's SF Pro may not be shipped, so the public version uses Inter Display, which is very close. Your own copy can use any font you have.
- **Session safety**: a crash in the first minute after login turns off all extensions. The guard and the tests above cover this; never test on the live desktop.
- **Ultrawide**: the island sits on the main monitor's centre line, never in the middle of a whole multi-monitor spread.

## What Chris does

- Approve the design mock (phase 0).
- One logout and login at install (phase 9).
- Decide when to go public.
