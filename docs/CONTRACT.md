# Island build contract (2026-12-06)

Shared truth for all builders. If you need to change something here, stop and report; do not drift.
Read with: PLAN.md, STATUS.md (owner choices), docs/reference.md (sizes, springs), docs/shell-internals.md (GNOME 51 APIs, conflicts), docs/mock.html (approved look, once approved).
Target: GNOME Shell 51.1, Wayland, one 3440x1440 monitor at scale 1, GJS ESM extension. uuid `island@christianafram.github.io`.

## Layout of the repo

```
extension/                     # the whole install folder (copied as the uuid)
  metadata.json  stylesheet.css  extension.js
  schemas/org.gnome.shell.extensions.island.gschema.xml
  lib/          pure modules: NO gi://, NO resource:// imports. Tested in node and gjs.
    spring.js  priority.js  view-model.js  safety.js  format.js  geometry.js
  core/         shell-side engine (owner: CORE)
    island.js  morph.js  panel-hide.js  input.js  registry.js
  views/        content views (owner: VIEWS)
    clock.js hud.js notification.js music.js claude.js timer.js download.js charging.js
    privacy.js greeting.js control-centre.js index.js
  sources/      shell-side data sources (owner: SOURCES)
    mpris.js osd.js notifications.js privacy.js power.js helper-client.js
    control.js (system actions, wifi, bluetooth, dnd, volume, brightness, workspaces, stock QS fallback)
  helper/       Claude Code hook only (the GJS helper was replaced by helper-rs/, a Rust user service)
    island-hook.sh  HOOKS.md
test/          node fake-shell harness (ported from ~/Projects/clawd-pill/test/fakes) + unit tests
tools/         syntax-check.mjs, install.sh (stage 1 only), check-live.sh
package.json   "npm test" runs everything
```
Old stub files at the repo root (`metadata.json`, `lib/shape.js`, `lib/services/mpris.js`, `schemas/`) are MOVED by CORE into `extension/` (reuse what fits, keep no dead copies at root; `shape.js` may be dropped from use but the file is kept under `extension/legacy/` — never deleted).

## Owner choices that bind code (from STATUS.md)
- Clock 12h `3:42` (follow `org.gnome.desktop.interface clock-format`), font "Inter Display", idle = black pill with clock.
- HUD: icon left + thin bar right inside the pill, hides 1.5 s after the last change. Stock OSD suppressed.
- Claude needs-you: drop-in card for 4 s once per event, then compact orange (#FF9F0A) pulse until cleared. Click = jump to that session's window.
- Usage: rings 5h + week, red at >= 80 %; one drop-in when crossing 80 % and 95 % (per window, per reset).
- Hover grows slightly; click expands the current activity (idle: the control centre); right-click = control centre from any state; long press (>= 500 ms) = open app (idle: `Main.overview.toggle()`); Esc or click outside closes.
- Notifications: all apps, replace stock banners, DND tile writes `org.gnome.desktop.notifications show-banners`.
- Fullscreen on primary monitor: island hidden completely; alerts queue and show after.
- Login greeting "hey Chris" in white for 1 s, once per enable after `startup-complete` (not on lock/unlock re-enables: remember in a module-level flag for the shell lifetime).
- Top bar: hidden on the desktop; windows may use the full height (no strut). In the overview the stock top bar slides in (tray icons, Vitals) and the island hides.
- Shortcut `<Control><Alt>k` opens and closes the CONTROL CENTRE (owner decision 2026-12-06; see "Integration (as built)").

## Sizes and motion (desktop px; from docs/reference.md, adjust only from there)
- Top offset 12. Idle 190x56 radius 28. Hover x1.06. Compact activity 346x56. Bubble 56x56 with gap 10. HUD 346x56.
- Notification card 557x150, music expanded 557x240, control centre 640x320 (height may grow to fit; max 420), radius 44 expanded.
- Springs (mass 1): grow k=195 c=20.9; shrink k=305 c=30. Content: out 120 ms, in starts at 45 % of morph.
- All numbers live in ONE place: `lib/geometry.js` (exported constants + `sizeFor(mode, contentKind)`).

## Pure modules (lib/)
- `spring.js`: `class Spring {constructor({stiffness, damping, mass=1, value=0}); setTarget(v); step(dtSeconds) -> value; get done (|v-target|<0.5 && |vel|<5)}`. Semi-implicit Euler with fixed 1/240 s substeps. `class SpringVec` drives {w,h,r} together.
- `priority.js`: `pickLayout(activities, {expanded, nowMs}) -> {main, bubble, expanded}` where `activities` is a map kind->state. Order (high first): `claude-needs` > `notification` > `hud` > `privacy`* > `timer` > `download` > `charging` > `music` > `claude` > `idle`. *privacy is never main/bubble: it is a dot overlay on whatever is main. Two highest non-overlay, non-transient(`notification`,`hud` are transient and take main alone, no bubble) become main and bubble. `swap()` state: a user swap pins the pair order until one of them ends.
- `view-model.js`: `validateHelperView(jsonString) -> view|null` (max 64 KiB, clamp every field, strings max 200 chars, arrays max 20) and `validateActivity(kind, data)`.
- `safety.js`: `makeGuard({maxErrors=5, windowMs=60000, onTrip})` -> `guard(fn)` wraps handlers, logs with `console.error('[island]', ...)` once per error kind, trips into quiet state.
- `format.js`: clock 12h/24h, durations `12:34`, bytes `12.3 MB`, percent.

## Activity shapes (what SOURCES emit, what VIEWS render)
Every source is a class `constructor(emit)` with `start()` and `stop()`, async-safe, checks `this._alive`. It calls `emit(kind, data|null)`; null clears the activity.
- `music`: `{player, title, artist, artUrl, status:'Playing'|'Paused', canNext, canPrev, canSeek, lengthUs, positionUs, positionAtMs, tint:'#rrggbb'|null}` (tint from art average, computed async in SOURCES; null ok)
- `hud`: `{kind:'volume'|'brightness'|'other', iconName, level:0..1, maxLevel:>=1, label}`; SOURCES clears it 1500 ms after the last event.
- `notification`: `{id, appName, title, body, gicon (Gio.Icon|null), urgency, ref (the Notification object, for activate())}`; CORE holds each for 5000 ms, queue max 10.
- `privacy`: `{camera:bool, mic:bool, screencast:bool}` (null when all false)
- `power`: battery only if `IsPresent`; emits `charging` `{percent, state}` for 4 s on plug-in.
- `claude-needs`: `{sessionId, message, project, pid, sinceMs}`; `claude`: `{running:int, usage5h:0..100|null, usageWeek:0..100|null, resetAt5h, resetAtWeek}`; `usage-alert`: `{window:'5h'|'week', percent}` (rendered as a notification-style drop-in).
- `timer`: `{id, label, endsAtMs, pausedRemainingMs|null, totalMs}` (most urgent one only; done -> one drop-in "Timer done").
- `download`: `{name, bytes, rate, active:int}`; progress is indeterminate (no total known), ring spins, bytes grow.

## Views (views/)
Each view: `class XView { constructor(ctx); get actor(); preferredSize(mode) -> {w,h}; update(data); setVisibleProgress(0..1); destroy() }`, `mode` in `'compact'|'bubble'|'expanded'|'drop'`. ctx = `{settings, actions}` where `actions` is the CORE action bus: `actions.run(name, args)` (names below). Views never import sources; they only call actions. Text always via `set_text` (never markup). All styling in `stylesheet.css` with class prefix `island-`. Font "Inter Display".
`views/index.js` exports `createView(kind, ctx)`.

## Actions (CORE routes them; SOURCES or HELPER implement)
`media.playPause|next|prev|seek(us)|raise`, `notification.activate(ref)|dismiss(id)`, `claude.jump(pid)`, `timer.start(ms,label)|pause(id)|resume(id)|cancel(id)`, `cc.wifiToggle|btToggle|airplaneToggle|dndToggle|setVolume(0..1)|setBrightness(0..1)|lock|suspend|powerOff|logout|settings|moreSettings|workspace(i)`, `island.close|expand|openApp|controlCentre`.

## Core (core/, extension.js)
- `extension.js`: `enable()` builds Registry (timers, signals, monitors, patches; one `alive` flag), Guard, Island, all sources, helper client; `disable()` tears down synchronously in reverse, restores every patch only if it is still ours, and leaves no actor, timer, signal or proxy. Nothing heavy in constructors; start sources after `startup-complete` (or at once if already complete).
- `core/panel-hide.js`: panelBox re-tracked (`untrackChrome` then `trackChrome`) with `{affectsStruts:false, trackFullscreen:true}` (NOT left untracked) and kept off screen with `translation_y`, guarded flag; restore re-tracks the stock `{affectsStruts:true, trackFullscreen:true}` and resets the translation (see "Top bar (as built after review)" below). Overview `showing` -> panel slides in and island fades out; `hiding` -> reverse. Do NOT touch Just Perfection's settings.
- `core/island.js`: root actor `reactive:false` added with `Main.layoutManager.addChrome(root, {affectsStruts:false, trackFullscreen:true})` on the primary monitor, re-placed on `monitors-changed`. Pill + bubble actors `reactive:true, track_hover:true`. Morph engine (`core/morph.js`) uses `lib/spring.js` on one `Clutter.Timeline`/frame clock (`global.compositor.get_laters()` or a `Clutter.Timeline` with `new-frame`), sets size+radius each frame, cross-fades content per contract. Shape: black rounded rect (St.Widget with border-radius via style, or a repainting St.DrawingArea for squircle corners) — must stay crisp at every size. Bubble detach: a short bridge shape that stretches and snaps.
- `core/input.js`: hover, click, long press, Esc, click-outside via a captured stage event while expanded (no pushModal, no grab; use `global.stage.connect('captured-event')` only while expanded and disconnect on close).
- Rendering is coalesced: at most one layout pass per 100 ms for data changes; morph frames are separate.

## Helper (helper-rs/, Rust service; the GJS helper in helper/ was replaced and removed)
- Bus name `dev.island.Helper`, path `/dev/island/Helper`, interface `dev.island.Helper`: method `GetView() -> s`, method `Command(s json) -> s`, signal `ViewChanged(s json)` emitted at most every 250 ms, only on change.
- View JSON: `{v:1, claude:{running, needs:[{sessionId,message,project,pid,sinceMs}], usage5h, usageWeek, resetAt5h, resetAtWeek}, timers:[...], downloads:{name,bytes,rate,active}|null}`.
- Claude needs-you: from Claude Code hooks. `island-hook.sh` (installed by phase 9 into `~/.claude/settings.json` hooks ONLY with the owner present) writes one small JSON event into `$XDG_RUNTIME_DIR/island/claude/<session_id>.json` (atomic rename): Notification hook -> `needs`, UserPromptSubmit / PreToolUse / PostToolUse / Stop / SessionEnd -> `clear`. Helper watches the folder (Gio.FileMonitor) so needs-you shows within 2 s. Stale entries (pid gone) expire.
- Running sessions: /proc scan ported from `~/Projects/clawd-pill/extension/helper/clawd-helper.mjs` (comm + argv[0] check), every 3 s. Usage: `~/.claude/usage/latest.json` (format: see clawd-pill `lib/model.js parseUsage`).
- Downloads: watch `~/Downloads` for `*.part` / `*.crdownload`, size growth per second.
- Timers: state in memory + persisted to `$XDG_RUNTIME_DIR/island/timers.json` so a helper restart keeps them; commands via `Command`.
- `island-helper ctl timer 10m "tea"` CLI for the owner (replaced island-ctl.js). Read-only to the rest of the system, never network, never kills.
- `helper-rs/island-helper.service`: user unit, `Restart=on-failure`, `ExecStart=%h/.local/bin/island-helper` (replaced the GJS helper and its unit; the old GJS helper was removed 2026-12-06).

## Safety rules (all owners)
- No blocking calls in the shell (no `*_sync` file/DBus/spawn in extension code). No pushModal. No markup from untrusted strings. Bound every incoming string.
- Every signal connection goes through the registry (`connectObject` or registry.connect) and is undone in disable.
- Never run anything against the live shell or live dconf. No `gsettings set`, `dconf`, `gnome-extensions enable/disable/prefs`, no headless browser or headless shell in builder agents. Tests run in node (fake shell) and `gjs -m` for pure modules only.
- Do not delete files. Commands must need no approval; if one would prompt, skip it and report "needs owner".

## Helper (as built, 2026-12-06)
- Command JSON: `{"cmd":"timer.start","ms":N,"label":"x"}` (args flat or in `args`); reply `{ok, id?, error?}`. Commands: timer.start / timer.pause / timer.resume / timer.cancel {id}, claude.clear {sessionId}.
- `sinceMs`, `endsAtMs`, `resetAt5h`, `resetAtWeek` are absolute epoch ms. Paused timer: `endsAtMs: 0` + `pausedRemainingMs`. Finished timer stays 15 s with `done: true` (show "Timer done" drop-in once per id).
- Usage fields null when `~/.claude/usage/latest.json` is older than 15 min.
- 80/95 % alerts are NOT in the view: SOURCES computes them with `crossings()` from `extension/lib/usage-alerts.js` (pure; replaced the GJS helper's lib-usage.js, now helper-rs/).
- Test on a private bus needs `GIO_USE_VFS=local`.

## Core wiring (as built) (CORE, 2026-12-06)
Numbers: `extension/lib/geometry.js` now holds the MEASURED values of docs/reference.md 6.5 (top offset 15, stadium r = h/2, expanded 557 wide with circular r 67, bubble 60x56 gap 12, measured springs, pinch, bulge, split timeline, content 230/230/200 ms). They replace the size and spring numbers in "Sizes and motion" above.
- Sizes: `sizeFor(mode, kind, preferred)` returns `{w, h, r, lead, trail}`; `lead`/`trail` are the wings left/right of the idle pill, which stays centred (wings may be asymmetric, default 82 px each, max 160). A view's `preferredSize('compact')` may return `{lead, trail}` (or `{w}`, split evenly); `preferredSize('expanded'|'drop')` may return `{h}` (expanded 84..240, control centre 240..360, drop 84..240). Expanded cards are 557 wide, centred, content side margin `EXPANDED_MARGIN` 17.
- Views: `createView(kind, ctx)` from `extension/views/index.js`, imported lazily (missing/broken module or a `null` view -> `core/fallback-view.js`). ctx = `{settings, actions, mode}`; CORE builds ONE instance per (kind, mode), so a view renders one mode. Kinds asked for: `idle` (clock; data `{hour, minute, format}`), `control-centre` (expanded idle; data `{hour, minute, format, cc}` where `cc` is SOURCES' control state), every activity kind (`music`, `hud`, `timer`, `download`, `charging`, `claude`, `claude-needs`), the drop-in kinds `notification`, `usage-alert`, `timer-done`, `greeting` (`{text}`), and `privacy` with mode `'overlay'` (8x8 dot placed by CORE). Modes: `compact` (also idle), `bubble`, `expanded`, `drop`, `overlay`. Optional `tick(nowMs)` (nowMs = Date.now()) is called once per second while the view is main or bubble. CORE sizes and positions `view.actor` (final layout, revealed by the shape), sets its opacity through `setVisibleProgress`, scales arriving content 0.8 -> 1 and blurs leaving content (Shell.BlurEffect).
- Actions: `core/actions.js` `Actions.register(name, fn) -> unregister`, `registerAll(obj, self)`, `run(name, ...args)` (args positional; unknown name = no-op, logged once). CORE registers `island.close|expand|toggle|dismiss|overview|openApp`. Sources: every module-level `actions` export (name -> fn) and any instance `actions` object are registered (fn called with the source instance as `this`).
- Sources: `extension.js` imports each of `./sources/{mpris,osd,notifications,privacy,power,helper-client,control}.js` lazily, one by one (not via sources/index.js, so one broken file disables only itself), after `startup-complete`. Default export (or each exported class with start+stop) -> `new Cls(emit, {settings, now, getAnchor})`, then `start()`; a throwing import/constructor/start or a rejected async start drops only that source (logged once). disable(): stop() in reverse order, then the registry is disposed.
- emit(kind, data): unknown kinds are ignored (logged once); data goes through `validateActivity`. Accepted kinds: the activity shapes above plus `cc` (control-centre state, data only) and `timer-done` (drop-in). Drop-in queue (`core/state.js`): `notification` 5 s (an update with the same id replaces its entry; `emit('notification', null)` clears all), `usage-alert` 5 s, `timer-done` 5 s, `greeting` 1 s; max 10. Drop-ins wait (not used up) while fullscreen, in the overview, while expanded, and while the `claude-needs` drop-in card shows (its 4 s only). `claude-needs` drops in for 4 s once per (sessionId, sinceMs), then stays compact as the orange pulse; arriving during fullscreen/overview it drops in afterwards. Priority rule (owner decision 2026-12-06): `claude-needs` blocks other drop-ins and the HUD ONLY during its own 4 s card; while it is the compact pulse, notification drop-ins and the HUD take the island transiently and the pulse returns after them (`pickLayout(..., {needsDrop})`: transient kinds outrank `claude-needs` unless `needsDrop`). CORE runs `notification.shown(data)` when a notification drop-in is really on screen (SOURCES sets `acknowledged = true`) and `notification.ended(data)` when it ends for good, not when it only goes back to the queue (SOURCES destroys `isTransient` notifications). An updated notification keeps its id. Timer `done` is kept by validation.
- Input: hover grows (x1.06); click = `clickIntent` (claude-needs -> `claude.jump(pid)`, notification -> `notification.activate(ref)` + dismiss, other drop-ins -> dismiss, else expand); long press 500 ms -> `island.openApp` (idle -> overview, music -> `media.raise`, claude -> jump). While expanded: `global.stage` `captured-event` (click outside closes and the click goes through; Esc when the shell has key focus) plus a temporary keybinding `close-shortcut` (schema default `['Escape']`), bound only while expanded, because the stage sees no keys while an app window has focus. `<Control><Alt>k` = schema key `toggle-shortcut`.
- Schema keys: `hide-top-bar`, `replace-osd`, `notifications-in-island`, `agent-approvals`, `greeting-enabled`, `greeting-text` ('hey Chris'), `toggle-shortcut`, `close-shortcut`.
- Guard trip (5 errors / 60 s): sources stopped, top bar restored, island quiet (root opacity 0, pill and bubble not reactive; never hide(), the layout manager owns `visible`); disable() still cleans up. The OSD source passes through to the stock OSD whenever the island cannot be seen (fullscreen, overview, faded/quiet).
- Top bar (as built after review): panelBox is re-tracked with `{affectsStruts:false, trackFullscreen:true}` (not left untracked), kept off screen with translation_y on the desktop, slid in for the overview; restore re-tracks the stock `{affectsStruts:true, trackFullscreen:true}`.
- enable() failure: any throw runs disable() on the half-built state and rethrows. Settings keys are checked with `settings_schema.has_key()`; a missing key uses its default (logged once), a missing shortcut key binds nothing. Shortcuts use `Meta.KeyBindingFlags.IGNORE_AUTOREPEAT`; `toggle-shortcut` is NORMAL mode only and ignored while the overview is visible.
- Install stage 1: `tools/install.sh` (target overridable with `ISLAND_INSTALL_DIR`, backups `ISLAND_BACKUP_DIR`) copies extension/ and compiles the schema; it enables nothing.
- Tests: `npm test` = `node tools/run-tests.mjs` (every test/<owner>/ node suite with its own fakes, every test/**/*.gjs.js, the Rust helper service test on a private bus, syntax check). `tools/check-live.sh` = read-only live snapshot.

## Integration (as built, 2026-12-06)
- Privacy dots (mock `.dots` + `render()`): numbers in `lib/geometry.js` (`DOTS`, `DOTS_CARD`, `withPrivacy`, `dotsPlace`, `dotsHeaderInset`). The privacy view (`overlay` mode) lays out its 9 px dots from x 0, gap 5, order screencast, mic, camera, and pops a new dot in (scale .2 -> 1, 500 ms); CORE sizes its actor to the dots' width x 9. Pill (idle, compact, greeting): box right edge 20 px from the shape's right end, centre y 28 + clamp((h - 56) / 2, -6, 6); the shape widens by dotsW + 16 on the trailing side (both sides for the idle clock, which stays centred) while the content keeps its un-widened size and place. Cards: header row per kind `[centreY, right]`: control centre [65.5, 42], music [68, 30], timer [43, 30], notification [39.5, 30], claude-needs [50.5, 30], others as notification; cards do not widen. Moves between places in 420 ms with cubic-bezier(.23,1,.32,1). CORE calls the optional view hook `setPrivacyInset(px)` (px = dotsW + 12, 0 without dots) on the main view: notification-style cards move the time, music expanded moves the waveform and narrows the title column, timer expanded ends its label px further left.
- `cc` state carries `airplane: {available, on}` from the shell's rfkill manager (`resource:///org/gnome/shell/ui/status/rfkill.js` `getRfkillManager()`, properties `airplane-mode` rw and `show-airplane-mode`, `notify::` signals; imported lazily). Action `cc.airplaneToggle`. The control centre shows plane, wifi, bt, moon as in the mock (no "more" button) when available; otherwise wifi, bt, moon, more.
- Press feedback (mock `:active`): `roundButton(..., pressScale)` eases scale around the centre on St.Button `notify::pressed`, 200 ms EASE_OUT_QUINT, back to 1 on release: control-centre toggles .92, power buttons .9, music controls .88, timer buttons .9.
- Right-click (button 3, released over the same pill or bubble) and `toggle-shortcut` (Ctrl+Alt+K) run `IslandState.toggleControlCentre()`: opens the control centre from any state (switching from an open activity card), closes it when it is the open card; the island then returns to the activity showing. Left click is unchanged. Action `island.controlCentre` does the same.
- Helper test mode: with `ISLAND_TEST_MODE=1`, `ISLAND_PROC_ROOT` names the folder scanned for running sessions (default `/proc`); own uid and pid liveness still come from `/proc`.
- Source <-> view cross-check: one table `test/contract-table.mjs` (fields and units per kind, action names); `test/sources/contract-crosscheck.test.mjs` runs the real sources and checks every emit against it and that every action is registered; `test/views/contract-crosscheck.test.mjs` feeds every view the table samples through a recording proxy and fails on any field read that no source emits, or any action name outside the table. Found and fixed: the notification card read `sinceMs`, which notifications never carry (now always "now").

