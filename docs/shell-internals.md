# GNOME Shell 51.1 internals for a Dynamic Island extension

Written 2026-12-06. Machine: Fedora, `gnome-shell --version` = 51.1, mutter 51, Wayland, one monitor
(DP-3, MSI MAG 342CQR E2, 3440x1440@180, scale 1; read from `org.gnome.Mutter.DisplayConfig.GetCurrentState`).
No battery on this PC (`/sys/class/power_supply` empty).

## How this was checked

- "Verified here" = I extracted the shell's own JS with
  `gresource extract /usr/lib64/gnome-shell/libshell-51.so /org/gnome/shell/ui/<file>.js` and read it.
  (The JS lives in `libshell-51.so`, not in `libgnome-shell*.so`.) Extracted copies were in the scratchpad only.
- Extension source read from `~/.local/share/gnome-shell/extensions/*` (appindicator from `/usr/share/gnome-shell/extensions/`).
- Typelib names (Meta, Shell) confirmed with `strings` on `/usr/lib64/mutter-51/Meta-51.typelib` and
  `/usr/lib64/gnome-shell/Shell-51.typelib`.
- **Nothing was run inside the live shell.** Everything under "behaviour" is read from source, "untested at runtime".
- Needs owner: nothing was skipped. Runtime tests (does a patched OSD fire, does the QS menu open from the island) need a nested or live shell and were not attempted.

---

## 1. Hiding the top bar

### Structure (verified here, `ui/layout.js`, `ui/panel.js`, `ui/main.js`)

- `Main.layoutManager.panelBox` is an `St.BoxLayout` named `panelBox`, created in `LayoutManager._init` and added with
  `this.addChrome(this.panelBox, {affectsStruts: true, trackFullscreen: true})`.
- `Main.panel` is `class Panel extends St.Widget` (ui/panel.js), child of `panelBox`
  (`Main.layoutManager.panelBox.add_child(this)`). It has `_leftBox`, `_centerBox`, `_rightBox` and `statusArea`.
- `_updateBoxes()` sets panelBox to primary monitor x/y and full width: `this.panelBox.set_size(this.primaryMonitor.width, -1)`.
- `panelBox` `notify::allocation` -> `_panelBoxChanged()` -> `_updatePanelBarrier()` (a `Meta.Barrier` on the right edge, height of the panel) and `hotCorner.setBarrierSize(panelBox.height)`.
- Struts: `_updateRegions()` loops `_trackedActors`, skips those without `affectsStruts`, builds `Meta.Strut({rect, side})`,
  then `workspace.set_builtin_struts(struts)` for every workspace.
  Comment in `addChrome`: "Changes to @actor's visibility will NOT affect whether or not the strut is present".
  So `panelBox.hide()` alone keeps the 32 px strut. Struts disappear only when the actor is untracked or removed.
- Order in `uiGroup`: `addChrome()` inserts the actor below `global.top_window_group` (so above `overviewGroup`
  and the panel); `addTopChrome()` inserts above everything including popups.
- No stage input-region code exists in 51's `layout.js` or any extracted file (`grep stage_input_region` = 0, also 0 in `libshell-51.so` strings).
  Input is pure Clutter picking: a non-`reactive` actor passes clicks through.

### What other code assumes the panel is mapped (verified here)

- `Panel.toggleQuickSettings()` / `toggleCalendar()` -> `_toggleMenu(indicator)`:
  `if (!indicator || !indicator.mapped) return;`. The keybindings `toggle-quick-settings` and `toggle-message-tray` (windowManager.js 747-759) go through this. **An unmapped (hidden) panelBox silently kills those shortcuts.**
- `MessageTray` constraint: `Main.layoutManager.panelBox.bind_property('visible', constraint, 'work-area', SYNC_CREATE)` (messageTray.js 740). Banner area = work area while panelBox is visible, full monitor when it is not.
- `Main.panel.closeCalendar()` / `closeQuickSettings()` are called from ~15 places (notificationDaemon, dateMenu, screenshot, network, system, backgroundApps, main.activateWindow). Panel and its `statusArea` must keep existing; these call `indicator.menu.close()` and bail if not mapped.
- `Panel._updatePanel()` sets `Main.messageTray.bannerAlignment` from where `dateMenu` sits in `Main.sessionMode.panel`.
- `Panel._onMenuSet`: when a panel menu opens whose box alignment equals `messageTray.bannerAlignment`, it sets `Main.messageTray.bannerBlocked = isOpen`.
- `overview.js` sets `Main.panel.style = 'transition-duration: Nms'` at lines 388, 594, 619, 642. Needs `Main.panel` alive.
- `Panel` adds pseudo-class `overview` on `Main.overview` `showing`/`hiding`.

### How Just Perfection hides it (`lib/API.js` `panelHide(mode)`, verified here)

```js
if (panelBox.get_parent() === this._main.layoutManager.uiGroup) {
    this._main.layoutManager.removeChrome(panelBox);
    this._main.layoutManager.overviewGroup.insert_child_at_index(panelBox, 0);
}
panelBox.translation_y = (mode === PANEL_HIDE_MODE.DESKTOP) ? 0 : panelHeight * direction;
...
panelBox.hide(); panelBox.show();   // "can fix windows going under panel"
```

It also connects `workareas-changed` and `panelBox notify::height` to re-run itself, adds a `no-panel` CSS class to `uiGroup`, calls `layoutManager._updateHotCorners()`, and shifts the overview search entry margin. `panelShow()` reverses it with `addChrome(panelBox, {affectsStruts: true, trackFullscreen: true})`.
Consequence: in JP's hidden mode the panel lives in `overviewGroup`, which is invisible outside the overview, so the panel is **unmapped on the desktop** and the QS/calendar shortcuts stop working there.
Current JP values (read-only gsettings): `panel true` (visible), `panel-in-overview false`, `osd true`, `osd-position 0`, `notification-banner-position 2` (= `XY_POSITION.TOP_END`, applied on enable via `messageTray.bannerAlignment = END`), `panel-notification-icon true`, `top-panel-position 0`, `panel-size 0`.

### Recommended hide recipe (reasoned from the source above, untested at runtime)

Do not use JP's approach and do not `panelBox.hide()`. Instead keep the panel mapped but invisible and out of the strut/input system:

```js
const pb = Main.layoutManager.panelBox;
Main.layoutManager.untrackChrome(pb);      // removes strut + visibility tracking, keeps it in uiGroup
pb.translation_y = -pb.height;             // off screen, still mapped -> menus/shortcuts still work
pb.reactive = false;                       // and click-through (verify Panel child stays unpickable)
// restore: pb.translation_y = 0; Main.layoutManager.trackChrome(pb, {affectsStruts: true, trackFullscreen: true});
```

`trackChrome(actor, params)` calls `_trackActor`, which throws `trying to re-track existing chrome actor` if called twice, so guard with a flag. Restore in `disable()`.
Caveat: menus anchored on panel buttons will then open off screen (see section 2). Hot-corner barrier size follows `panelBox.height`; check that the top-left hot corner still works or is wanted.

---

## 2. Quick Settings, date menu, and a hidden panel

### Classes (verified here, `ui/panel.js`, `ui/quickSettings.js`)

- `Main.panel.statusArea.quickSettings` = `QuickSettings extends PanelMenu.Button`, `setMenu(new QuickSettingsMenu(this, N_QUICK_SETTINGS_COLUMNS))`.
- `QuickSettingsMenu = class extends PopupMenu.PopupMenu` (quickSettings.js 739). Members: `_grid` (St.Widget with `QuickSettingsLayout`), `_overlay` (sub-menus of items live here), `_boxPointer`, `addItem(item, colSpan)`, `insertItemBefore(item, sibling, colSpan)`, `getFirstItem()`, `close()`.
- Item classes (exported): `QuickSettingsItem`, `QuickToggle`, `QuickMenuToggle`, `QuickSlider`, and `SystemIndicator` (St.BoxLayout with `quickSettingsItems = []`, `_addIndicator()`).
- Indicators built async in `QuickSettings._setupIndicators()` and stored as fields, so **they are `undefined` until that async function finishes** (wait for `Main.layoutManager` `startup-complete` and check each field):
  `_network`, `_bluetooth`, `_system`, `_camera`, `_volumeOutput`, `_volumeInput`, `_brightness`, `_remoteAccess`, `_location`, `_thunderbolt`, `_nightLight`, `_darkMode`, `_doNotDisturb`, `_backlight`, `_powerProfiles`, `_rfkill`, `_autoRotate`, `_unsafeMode`, `_backgroundApps`.
  Each has `.quickSettingsItems` (the toggle/slider actors).
- Items per module: `status/volume.js` `OutputIndicator` (`_output` = `OutputStreamSlider`, `.slider`, `getLevel()`, `getIcon()`, `showOSD()`), `InputIndicator` (`_input`), `status/brightness.js` `BrightnessItem` (uses `Main.brightnessManager`), `status/system.js` `PowerToggle` (UPower proxy), `status/network.js` (`NMWirelessToggle`, `NMWiredToggle`, `NMVpnToggle`, ... all `QuickMenuToggle`), `status/bluetooth.js`, `status/doNotDisturb.js` (`DoNotDisturbToggle`, binds `show-banners` inverted).
- Public add-on API: `Main.panel.statusArea.quickSettings.addExternalIndicator(indicator, colSpan = 1)`.
- Date menu: `Main.panel.statusArea.dateMenu` = `DateMenuButton extends PanelMenu.Button` (dateMenu.js 865). Members: `_clockDisplay` (St.Label bound to `GnomeDesktop.WallClock` `clock`), `_indicator` (`MessagesIndicator`, has `_settings` = `org.gnome.desktop.notifications`), `_calendar` (`Calendar.Calendar`), `_messageList` (`Calendar.CalendarMessageList`), `_eventsItem`, `_clock`.

### Opening a menu from a custom actor (source-read, untested)

- `PopupMenu.open()` does `this._boxPointer.setPosition(this.sourceActor, this._arrowAlignment)`; `BoxPointer._reposition` uses `sourceActor.get_transformed_extents()` and the work area of the monitor found via `Main.layoutManager.findIndexForActor(sourceActor)`. `BoxPointer.vfunc_allocate` only repositions `if (this._sourceActor && this._sourceActor.mapped)`.
- So the island can open the stock menu and then re-anchor it:
  `const m = Main.panel.statusArea.quickSettings.menu; m.open(); m._boxPointer.setPosition(islandActor, 0.5);`
  or assign `m.sourceActor = islandActor` before `open()`. Either needs a runtime test; the arrow alignment and the `mapped` check are the risk. `PopupMenuManager._findMenuForSource` matches `m.sourceActor === actor`, so changing `sourceActor` also changes hover-switching between menus.
- If the panel stays at its normal place but with `translation_y = -height`, a menu opened with its own button as source appears shifted up off screen. Re-anchor as above or open it with the island as source.
- Reusing items inside an own container is riskier: the items' sub-menus are added to `menu._overlay` by `_completeAddItem`, `QuickSettingsLayout` positions them using the grid, and the menu dims `_grid` through an effect. Prefer opening the stock menu over reparenting.
- Own read-outs are easy and stable: volume via `Gvc` (`import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js'`, `control.get_default_sink()`, `stream.volume / control.get_vol_max_norm()`, `stream.is_muted`), brightness via `Main.brightnessManager` (signals `changed`, `user-update`; `scales`, `globalScale`, `scale.value` 0..1).

### What breaks if the panel is hidden but these are used

- Unmapped panel: `toggleQuickSettings` / `toggleCalendar` return silently (see section 1).
- clipboard-history reads `Main.panel.statusArea.dateMenu._indicator._settings` on every notification (clipboard-history `extension.js` line ~1164). **Do not destroy or replace `dateMenu`**; just keep it hidden.
- `MessagesIndicator` counts `source.unseenCount - Main.messageTray.queueCount` and connects to `source-added/removed`, `queue-changed`. Keep it alive.
- Extensions that add panel buttons (Vitals, logomenu, sticky-notes, clipboard-history, appindicator) become unreachable by mouse while the panel is hidden. See section 9.

---

## 3. OSD (verified here, `ui/osdWindow.js`, `ui/shellDBus.js`, `ui/status/volume.js`, `misc/brightnessManager.js`)

`Main.osdWindowManager = new OsdWindow.OsdWindowManager()` (main.js 229). Methods on the instance:

```js
show(icon, label, levels)                 // levels = {[monitorIndex]: {level, maxLevel = -1}}
showOne(monitorIndex, icon, label, level, maxLevel)   // -> this.show(icon, label, {[monitorIndex]: {level, maxLevel}})
showAll(icon, label, level, maxLevel)     // -> this._showOsdWindow(i, ...) for every monitor, NOT through show()
hideAll()
_showOsdWindow(monitorIndex, icon, label, level, maxLevel)   // the single chokepoint
```

- Argument types: `icon` is a `Gio.Icon` (or null; `OsdWindow.show()` returns early if `!this._icon.gicon`), `label` is a string or null, `level` is a number 0..1 or null (null hides the bar), `maxLevel` is a number (undefined, `-1` or `null` when unspecified; `setMaxLevel(maxLevel = 1)`; amplified volume gives >1, `get_vol_max_amplified() / get_vol_max_norm()`).
- Callers in 51:
  - volume sliders: `Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: this.getIcon()}), null, level, maxLevel)` (volume.js 285-289; scroll over the indicator and headphone plug change).
  - brightness: `BrightnessManager._showOSD` -> `Main.osdWindowManager.show(Gio.Icon.new_for_string('display-brightness-symbolic'), null, {[monitorNumber]: {level}})`.
  - D-Bus `org.gnome.Shell.ShowOSD` (shellDBus.js 122; params `connector`, `label`, `level`, `max_level`, `icon` as serialized GIcon string -> `Gio.Icon.new_for_string`) -> `showOne` or `showAll`. This is the path media keys from gnome-settings-daemon use (docs only for g-s-d side, the shell side is verified).
  - `global.display` `show-osd` signal (mutter: input source switch, touchpad toggle ...) -> `showOne(monitorIndex, Gio.Icon.new_for_string(iconName), label)`.
- Intercept recipe (untested at runtime): patch the one chokepoint on the instance and restore by deleting your own property.

```js
const mgr = Main.osdWindowManager;
const orig = mgr._showOsdWindow;
mgr._showOsdWindow = function (monitorIndex, icon, label, level, maxLevel) {
    if (monitorIndex === Main.layoutManager.primaryIndex)
        island.onOsd({iconName: icon?.get_names?.()[0] ?? icon?.to_string?.(), label, level,
                      maxLevel: maxLevel > 0 ? maxLevel : 1});
    // stock OSD suppressed: return; or: return orig.call(this, monitorIndex, icon, label, level, maxLevel);
};
// disable(): if (mgr._showOsdWindow === ours) delete mgr._showOsdWindow;   // falls back to prototype
```

  This catches `show`, `showOne` and `showAll`, and runs once per monitor (single monitor here). It does not catch `hideAll`/`cancel`; patch those separately if you need the hide event.
- Do not patch `show`/`showOne`/`showAll` on the instance: Just Perfection does exactly that when its `osd` option is off (see section 9) and a naive save/restore pair will fight it.
- Icon note: `Gio.ThemedIcon` -> `icon.get_names()`; serialized strings from D-Bus become `Gio.ThemedIcon` or `Gio.FileIcon`. Handle both.

---

## 4. Notifications (verified here, `ui/messageTray.js`, `ui/notificationDaemon.js`, `ui/messageList.js`)

### Objects

- `Main.messageTray` = `class MessageTray extends St.Widget`. Signals: `queue-changed`, `source-added` (Source), `source-removed` (Source).
  Methods: `getSources()`, `add(source)`, `contains(source)`, `queueCount`, `bannerBlocked` (setter), `bannerAlignment` (getter/setter).
- `Source` (GObject, extends `MessageList.Source` which provides `title`, `icon`, `icon-name`): signals `destroy`, `notification-added` (Notification), `notification-removed`, `notification-request-banner` (Notification). Members: `notifications[]`, `policy`, `count`, `unseenCount`, `narrowestPrivacyScope`, `open()`, FDO sources also have `app` (`Shell.App`) via `FdoNotificationDaemonSource`.
- `Notification` (plain `GObject.Object` subclass): props `source`, `title`, `body`, `use-body-markup`, `gicon`, `icon-name`, `sound`, `datetime`, `privacy-scope`, `urgency`, `acknowledged`, `resident`, `for-feedback`, `is-transient`. Signals `action-added`, `action-removed`, `activated`, `destroy`. Methods `activate()`, `destroy(reason)`, `actions`.
- `Urgency = {LOW: 0, NORMAL: 1, HIGH: 2, CRITICAL: 3}`; `PrivacyScope = {USER: 0, SYSTEM: 1}`.
- To listen to everything: `Main.messageTray.getSources().forEach(hook)` plus `Main.messageTray.connect('source-added', (t, s) => hook(s))`, with `hook = s => s.connect('notification-added'|'notification-request-banner', ...)`. `notification-request-banner` fires on add and again on update (`acknowledged` set back to false); `notification-added` fires once.
  Note `Main.messageTray.add(source)` only emits `source-added` if `source.policy.enable` is true.

### The banner path (51)

1. `Source.addNotification(n)` emits `notification-added` then `notification-request-banner`.
2. `MessageTray._onNotificationRequestBanner(_source, n)` (bound in `_addSource` via `connectObject`, so it **cannot be replaced afterwards**) returns without queuing when:
   `n.acknowledged`, or `n.urgency === Urgency.LOW`, or `!n.source.policy.showBanners && n.urgency !== Urgency.CRITICAL`. Otherwise it pushes to `_notificationQueue`, sorts by urgency, emits `queue-changed`, calls `_updateState()`.
3. `_updateState()`: when `_notificationState === State.HIDDEN` and the queue has an item, and not (`_busy` or primary monitor in fullscreen unless `forFeedback`/CRITICAL), it calls `this._showNotification()` (looked up at call time, so an **instance patch works**).
4. `_showNotification()` shifts the queue, builds `new MessageList.NotificationMessage(...)`, adds it to `_bannerBin`, then `_updateShowingNotification()` which sets `this._notification.acknowledged = true`, plays the sound, animates, state SHOWING -> SHOWN, and `_notificationTimeout()` -> `_hideNotification()`.
5. DND: `NotificationGenericPolicy.showBanners` returns `new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'}).get_boolean('show-banners')`; per-app policy `NotificationApplicationPolicy` has its own `show-banners`. With DND on, the notification stays in the source list (calendar) and no banner is queued.

### Suppress the stock banner but keep the notification in the calendar (source-read, untested)

- Best: patch `_showNotification` on the instance so it consumes the queue entry and hands it to the island, without ever setting a banner state, and without touching `acknowledged`:

```js
const tray = Main.messageTray;
const orig = tray._showNotification;
tray._showNotification = function () {
    const n = this._notificationQueue.shift();
    this.emit('queue-changed');
    island.onNotification(n);        // n.title, n.body, n.source.title, n.gicon / n.source.icon, n.urgency
};
// disable(): if (tray._showNotification === ours) delete tray._showNotification;
```

  The notification remains unacknowledged and in `source.notifications`, so the calendar list and the unseen-dot (`MessagesIndicator`) behave normally. The island must apply the same gates (`acknowledged`, `LOW`, `policy.showBanners`, fullscreen/busy) itself if it wants stock behaviour; hooking `notification-request-banner` on sources gives it every event including those the tray drops.
- Do not use `messageTray.bannerBlocked = true`: it stops `_updateState`, so banners pile up and flush later, and `Panel._onMenuSet` overwrites the same flag whenever a panel menu opens.
- Do not set `acknowledged = true` to hide banners: it drops them from `unseenCount` (calendar dot) and is the signal other extensions (dash-to-dock `notificationsMonitor.js`) read.
- Do-not-disturb: key `show-banners` in `org.gnome.desktop.notifications`. Read it with `new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'})`; the QS toggle writes it. Do not write it from the island without the owner asking.
- Clicking the island entry should call `notification.activate()` (it activates the source app, see `FdoNotificationDaemonSource.open()` -> `this.app.activate()`), and close the calendar with `Main.panel.closeCalendar()`.

---

## 5. Screen recording, camera, microphone, power

### Screen recording / sharing (verified here, `ui/status/remoteAccess.js`, `ui/screenshot.js`)

- Built-in screencast: `Main.screenshotUI` (`ScreenshotUI extends St.Widget`) has the GObject property `screencast-in-progress`; listen with `Main.screenshotUI.connect('notify::screencast-in-progress', ...)` and read `Main.screenshotUI.screencast_in_progress`. `Main.screenshotUI.stopScreencast()` stops it. The panel's own timer indicator (`ScreenRecordingIndicator`) counts seconds with a 1 s `GLib.timeout_add` (no shell signal for elapsed time).
- Other recorders (OBS via PipeWire/portals, Remote Desktop): `const c = global.backend.get_remote_access_controller();` signal `new-handle(handle)`; `handle.is_recording` (bool, GJS name in the source is `handle.is_recording` for recording and `handle.isRecording` in `ScreenSharingIndicator`, an inconsistency inside the shell code), `handle` signal `stopped`, `handle.stop()`. Rule used by the shell: recording indicator is shown when `handles.size > 0`, but if `screencast_in_progress` it needs `> 1` (the screenshot-UI cast itself is a handle).
- The screencast D-Bus service (`org.gnome.Shell.Screencast`, `/org/gnome/Shell/Screencast`) has `ScreencastSupported`, `Screencast`, `ScreencastArea`, `StopScreencast`; wrapped in screenshot.js lines 32-33, 1523-1545.

### Camera and microphone indicators (verified here)

- Camera: `ui/status/camera.js`: `this._cameraMonitor = new Shell.CameraMonitor(); this._cameraMonitor.bind_property('cameras-in-use', this._indicator, 'visible', SYNC_CREATE)`. For the island: `const mon = new Shell.CameraMonitor(); mon.connect('notify::cameras-in-use', () => mon.cameras_in_use)`. (`Shell.CameraMonitor` and the `cameras-in-use` string exist in `Shell-51.typelib`.) The panel icon has style class `privacy-indicator`.
- Microphone: `InputIndicator` (volume.js) shows the mic icon only when an app records: `control.get_sources().some(s => s.state === Gvc.MixerStreamState.RUNNING) && control.get_source_outputs().some(o => !['org.gnome.VolumeControl','org.PulseAudio.pavucontrol'].includes(o.get_application_id()))`, re-evaluated on `stream-added`, `stream-removed`, `stream-changed` of the `Gvc.MixerControl` from `getMixerControl()`. A muted default source drops the `privacy-indicator` class (no privacy concern). Copy that logic rather than reading panel icon visibility.
- Location: `status/location.js` (not read in depth).

### Power / UPower (verified here, `ui/status/system.js`)

- Stock code: `Gio.DBusProxy.makeProxyWrapper(loadInterfaceXML('org.freedesktop.UPower.Device'))` on `Gio.DBus.system`, `org.freedesktop.UPower`, `/org/freedesktop/UPower/devices/DisplayDevice`, props `IsPresent`, `State`, `Percentage`, `IconName`, `ChargeThresholdEnabled`; signal `g-properties-changed`. `UPowerGlib` `UPower.DeviceState.CHARGING` etc.
- Panel object: `Main.panel.statusArea.quickSettings._system._systemItem.powerToggle` (QuickToggle; its `_proxy` is private). Better to make an own proxy to the same path.
- This PC has no battery, so `IsPresent` will be false; power-profiles is `status/powerProfiles.js` (`net.hadess.PowerProfiles`, not read in depth).

---

## 6. MPRIS (verified here, `ui/mpris.js`; `ui/messageList.js` 1521)

- `ui/mpris.js` exports `MprisPlayer` (GObject, signal `changed`, prop `can-play`; getters `status`, `trackTitle`, `trackArtists`, `trackCoverUrl`, `canGoNext`, `canGoPrevious`, `app`; methods `playPause()`, `next()`, `previous()`, `raise()`) and `MprisSource` (signals `player-added(MprisPlayer)`, `player-removed(MprisPlayer)`; getter `players`, filtered to `canPlay`).
- There is **no shared singleton**: `MessageView` in messageList.js does `_mediaSource = new Mpris.MprisSource()`, and `unlockDialog.js` makes its own. An island can `import * as Mpris from 'resource:///org/gnome/shell/ui/mpris.js'` and create its own `MprisSource` (the music-pill extension imports the same module; see section 9). Metadata is validated by the shell (artists array, title string, `mpris:artUrl`), `raise()` prefers `app.activate()` over the D-Bus `Raise` (focus-stealing prevention).
- Plain D-Bus alternative (used by dynamic-music-pill): watch `NameOwnerChanged` for the `org.mpris.MediaPlayer2.` prefix, one `Gio.DBusProxy` per player on `/org/mpris/MediaPlayer2` interface `org.mpris.MediaPlayer2.Player`, props `PlaybackStatus`, `Metadata` (`xesam:title`, `xesam:artist`, `mpris:artUrl`, `mpris:length`, `mpris:trackid`), `Position` via `org.freedesktop.DBus.Properties.Get` (not signalled; poll), signal `Seeked`. Methods `PlayPause`, `Next`, `Previous`; root interface `Raise`, `CanRaise`, `Identity`, `DesktopEntry`.
- Players to expect: Spotify, Chromium (`org.mpris.MediaPlayer2.chromium.instanceN`, reports "No active media" between tracks, so filter on `PlaybackStatus` and empty metadata), GNOME Video Player (`org.gnome.Showtime`).

---

## 7. Window activation, "jump to this terminal window" (verified here and typelib)

- `Main.activateWindow(window, time, workspaceNum)` (main.js 840): switches workspace if needed via `workspace.activate_with_focus(window, time)` else `window.activate(time)`, then `overview.hide()` and `panel.closeCalendar()`. `time` defaults to `global.get_current_time()`.
- Finding windows (names exist in `Meta-51.typelib`): `global.display.get_tab_list(Meta.TabList.NORMAL, workspace)` (workspace null = all), `global.get_window_actors().map(a => a.meta_window)`, `global.workspace_manager.get_active_workspace().list_windows()`, `global.display.focus_window`. Per window: `get_pid()`, `get_wm_class()`, `get_wm_class_instance()`, `get_gtk_application_id()`, `get_sandboxed_app_id()`, `get_title()`, `get_workspace()`, `is_skip_taskbar()`, `get_stable_sequence()`, `get_frame_rect()`, `unminimize()`. Map to an app with `Shell.WindowTracker.get_default().get_window_app(w)`.
- Signals useful for the island: `global.display` `window-demands-attention`, `window-marked-urgent`, `focus-window` notify (`notify::focus-window`), `in-fullscreen-changed`.
- PID caveat (reasoned, untested): terminals such as GNOME Terminal and Ptyxis run all windows in one server process, so `get_pid()` of a window is the server PID, not the shell or agent PID. To jump to the terminal that runs a given process, walk that process's parent chain via `/proc/<pid>/stat` up to a PID equal to some `window.get_pid()`; if several windows share it, disambiguate by title (set an OSC title from the agent) or `get_stable_sequence`. Wayland gives no tty-to-window mapping.

---

## 8. `addChrome` for a top-centre floating actor (verified here, `ui/layout.js`)

```js
export const LayoutManager ... {
  addChrome(actor, params)    // uiGroup.add_child(actor); keep below top_window_group; _trackActor(actor, params)
  addTopChrome(actor, params) // uiGroup.add_child(actor); above top_window_group (above popups too)
  trackChrome(actor, params)  // track a descendant; params default to ancestor's
  untrackChrome(actor)
  removeChrome(actor)
}
const defaultParams = { trackFullscreen: false, affectsStruts: false };   // the only two options in 51
```

- Only two params exist: `affectsStruts`, `trackFullscreen`. No input-region option in 51 (see section 1); use `reactive` per actor.
- `trackFullscreen: true` sets `actor.visible = !(global.window_group.visible && monitor.inFullscreen)` on the monitor the actor sits on, i.e. it hides in fullscreen. For an island that should stay over fullscreen video, use `addTopChrome(island, {trackFullscreen: false, affectsStruts: false})`. `addChrome` keeps it below popups and OSD windows, `addTopChrome` above them.
- Placement: `const m = Main.layoutManager.primaryMonitor;` (`Monitor` has `x, y, width, height, index, inFullscreen`; `Main.layoutManager.primaryIndex`; on 3440 wide: `x = m.x + Math.round((m.width - w) / 2)`, `y = m.y + margin`). Update on `Main.layoutManager.connect('monitors-changed', ...)` and `global.display.connect('workareas-changed', ...)`. Alternative: `Layout.MonitorConstraint({primary: true})` plus `x_align: CENTER`, `y_align: START`.
- Struts: with `affectsStruts: true` and a narrow actor touching the top edge, `_updateRegions` picks `Meta.Side.TOP` (the `else if (y1 <= monitor.y)` branch) and builds a strut rect of the actor's width only. Whether mutter honours a partial-width top strut for maximize is untested; use `affectsStruts: false` and decide separately whether windows may run under the island (they will, if the panel strut is also removed).
- Input: make the island root actor `reactive: false` and only the visible pill `reactive: true`, so the transparent area passes clicks. Hover needs `track_hover: true`.
- Overview: the island, added after `overviewGroup`, draws above the overview. `Main.overview` signals `showing`, `shown`, `hiding`, `hidden` for any reaction.
- Session modes: `Main.sessionMode.isLocked`/`hasWindows`; chrome added by an extension stays visible on the lock screen unless hidden on `Main.sessionMode` `updated`.

---

## 9. Other extensions and how an island must coexist

Enabled list (`gnome-extensions list --enabled`): dash-to-dock, user-theme, blur-my-shell, logomenu, compiz-alike-magic-lamp-effect, rounded-window-corners, just-perfection-desktop, sticky-notes, azclock, Vitals, coucou-above-panel, search-light, clipboard-history, dynamic-music-pill, appindicatorsupport. Installed but not enabled: slab-pill, background-engine, dropbeat.

| Extension | What it touches | How the island must coexist |
|---|---|---|
| just-perfection-desktop | `panelHide/panelShow` (moves `panelBox` to `overviewGroup`, `translation_y`), OSD (`osdWindowManager.show/showOne/showAll = () => {}` when `osd` off; `OsdWindow.prototype.show` for position), banner position (`messageTray.bannerAlignment`, `_bannerBin` y_align, saves `_hideNotification`), dateMenu indicator, panel sizes. Current: panel visible, OSD on, banner position TOP_END. | Do not both hide the panel. Pick one owner: either JP hides (then QS/calendar shortcuts are dead outside overview) or the island does with the recipe in section 1. Patch `_showOsdWindow` and `_showNotification`, which JP does not touch; on disable, delete your own property only. If the owner turns JP's `osd` off the OSD never reaches `_showOsdWindow` (JP replaced the public methods) - then the island gets no volume events, so tell the user to leave JP's OSD on. |
| blur-my-shell@aunetx | Panel blur is off (`panel blur false`); popup blur on: tracks `Main.osdWindowManager._osdWindows` and `Main.panel.statusArea.quickSettings.menu._overlay` (popup/index.js 82-86); also blurs dash, overview, lockscreen. | No conflict. Needs `Main.osdWindowManager._osdWindows` and `quickSettings.menu` to keep existing; do not destroy the stock OSD windows. Island background will not be blurred by it unless done by the island. |
| azclock@azclock.gitlab.com | Desktop clock widget: `addTopChrome` when `always-on-top` (currently false => `_backgroundGroup`), position from `location-data` (Top_Left, 0.025/0.05). Adds a notification source for updates. | No overlap (top-left, behind windows). Re-check only if its `always-on-top` is switched on and placed at top centre. |
| coucou-above-panel@christianafram.github.io | On `global.window_manager` `map`, moves the window of wm_class `coucou` from `window_group` into `global.top_window_group` ("Draws the Coucou island above the GNOME top bar"). 43 lines, shell 51 only. | **Another island-type window already lives top-centre above the panel.** Same screen area as the new island. Decide whether the new island replaces it (then disable it) or they stack; an actor added with `addTopChrome` sits above `top_window_group`, so it would cover a Coucou window. |
| Vitals@CoreCoding.com | `Main.panel.addToStatusArea('vitalsMenu', ..., position[1], position[0])`; `Main.panel._leftBox/_centerBox/_rightBox`; `position-in-panel 2`; `hot-sensors` temperature, fan, memory. | Panel button only; unreachable by mouse when the panel is hidden. Island could show the same data later; no code conflict. |
| dash-to-dock@micxgx.gmail.com | `dock-position BOTTOM`, `autohide true`, `intellihide true`, `dock-fixed false`, preferred monitor DP-3. Uses `Main.panel.height`, `Main.layoutManager.panelBox.x/y` (docking.js 174, 218, 2561), `layoutManager.addChrome/removeChrome(dock, {affectsStruts: dockFixed})`, `_queueUpdateRegions`, hides panel corners if present (`Main.panel._rightCorner` guarded with `?.`), reads `messageTray` sources for badges (`notificationsMonitor.js`: `source.notifications`, `acknowledged`, `resident`). | Bottom dock vs top island: no geometry clash. Keep `panelBox` allocated (do not set height 0 or destroy it); badge counts rely on `acknowledged`, another reason not to acknowledge notifications to hide banners. |
| dynamic-music-pill@andbal | Slated to be turned off. Pill injected into `Main.panel._leftBox` (`target-container 1`), 5 s watchdog re-injects it (`controller.js` ~265), `NameOwnerChanged` MPRIS scan, own `Gio.DBusProxy` per player, `Main.activateWindow(windows[0])`, `Raise` call via D-Bus, volume scroll through `Gvc` default sink, imports `ui/mpris.js`, blur through blur-my-shell's API, cava visualizer, lyrics, art cache in `~/.cache/dynamic-music-pill/art`. No OSD hooks (grep for `osdWindow` empty). | Useful paths to copy: `controller.js` `_doEnable`/`_add` (MPRIS proxies, `Seeked`, Position polling), art caching, `Raise` + `Main.activateWindow` logic ~660-690, filter of players. Two things in its settings are private data (`playback-history` holds the listening history) - do not copy or print it. Turn it off before testing so only one thing owns music state. |
| search-light@icedman.github.com | `Main.layoutManager.addChrome(mainContainer, {affectsStruts: false, trackFullscreen: false})`, **replaces `Main.overview.toggle` and `Main.overview.hide`** (extension.js 691-704), reads `Main.overview.searchEntry/searchController`, optional panel icon (`show-panel-icon false`), shortcut `<Super>Alt_L`. | If the island calls `Main.overview.toggle()` or `hide()` it goes through search-light's wrapper; that is fine but do not also wrap them. No geometry clash (its box is centred popup). |
| logomenu@aryan_k | `Main.panel.addToStatusArea('LogoMenu', indicator, 0, 'left')`, hides/shows `statusArea.activities`, calls `Main.overview.toggle()` and `dash.showAppsButton.checked = true`; custom Apple icon. | Panel button only. If the panel is hidden the island needs an overview/app-grid entry point of its own (`Main.overview.toggle()`). |
| appindicatorsupport@rgcjonas.gmail.com | System extension. `Main.panel.addToStatusArea(id, statusIcon, 1, ...)` per tray icon, uses `Main.panel.statusArea`, `_leftBox/_centerBox/_rightBox`, `menuManager`, theme colour of `Main.panel`. | Tray icons vanish from view with the panel; menus open anchored to buttons. The island can only show them by re-implementing StatusNotifier items; out of scope for v1. |
| clipboard-history@alexsaveau.dev | `Main.panel.addToStatusArea(..., 1)`, `Main.messageTray.add(source)`, and **reads `Main.panel.statusArea.dateMenu._indicator._settings.get_boolean('show-banners')`**. | Do not destroy/replace dateMenu or its `_indicator`. Its notifications are `isTransient` and go through the normal tray, so an island that takes over `_showNotification` will receive them too. |
| sticky-notes@johanan.in | `Main.panel.addToStatusArea('sticky-notes', ..., 0, 'right')`. | Panel button only. |
| rounded-window-corners, compiz-alike-magic-lamp, user-theme | No panel/OSD/tray hooks found. user-theme loads a shell theme (CSS) which can restyle `.panel`, `.osd-window`. | None. |
| slab-pill (disabled) | Not read in detail; per project notes it is the old top-bar pill. | Keep disabled while the island runs. |

### Cross-cutting rules for the island

1. Own exactly these shell hooks, each with a save-and-restore on `disable()` that only deletes its own instance property: `osdWindowManager._showOsdWindow`, `messageTray._showNotification`, `panelBox` tracking/translation.
2. Never destroy `Main.panel`, `statusArea.dateMenu`, `statusArea.quickSettings`, `Main.panel.menuManager`; four extensions and the shell itself call into them.
3. Anything that reads `Main.panel.statusArea.quickSettings._xyz` must wait for `startup-complete` and null-check.
4. Re-run the panel hide on `Main.sessionMode` `updated` (lock/unlock) and `Main.layoutManager` `monitors-changed`; JP does the same with `workareas-changed`.
5. Needs owner: all runtime verification (patched OSD firing, QS menu re-anchor, struts with a narrow top actor, shortcuts with a translated panel) and any change to Just Perfection or the other extensions' settings.
