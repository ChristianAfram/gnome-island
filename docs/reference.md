# Dynamic Island design reference (iPhone 14 Pro and later) and desktop translation

Accessed 2026-12-06. Tag: **S** = sourced (URL given), **E** = estimated (my derivation or community approximation, no Apple number).
Apple does not publish spring values, corner radii or the top offset. Those are E everywhere.

## 1. Sizes in points

| Item | Value (pt) | Tag | Source |
|---|---|---|---|
| Idle island (hardware cutout) [§6: confirmed, 125 x 36.9] | ~126 x 37 (one designer file says 125 x 37) | E | https://www.appetiteui.com/glossary/dynamic-island |
| Compact leading / trailing, 14 Pro (393x852) | 52.33 x 36.67 each | S | Apple HIG Live Activities, "iOS dimensions" table: https://developer.apple.com/design/human-interface-guidelines/live-activities (read via its JSON, https://developer.apple.com/tutorials/data/design/human-interface-guidelines/live-activities.json) |
| Compact leading / trailing, Pro Max (430x932) | 62.33 x 36.67 each | S | same table |
| Compact total width, 14 Pro [§6: replaced, content-driven, may be asymmetric] | 52.33 + 126 + 52.33 = ~230 | E (derived; matches uxplanet and Appetite "230") | https://uxplanet.org/unlimited-guide-to-dynamic-island-48700ecc094f |
| Minimal (detached bubble) | width 36.67 to 45, height 36.67 (circle or oval) | S | same HIG table |
| Minimal bubble gap to attached pill [§6: replaced, 7.9] | ~7 (Appetite total 170 = 126 + gap + 37) | E | Appetite page |
| Minimal count | attached + up to 2 detached (one each side) | S | HIG text |
| Expanded, 14 Pro / Pro Max | 371 / 408 wide, height 84 to 160 | S | HIG table. System may truncate above 160. |
| Expanded height as drawn in Figma kits | 130 to 132 | E | Appetite page |
| Limited width (landscape) | 28 x 28 circle for compact and minimal | S | HIG text |
| Lock Screen layout margin | 14 | S | HIG text |
| Corner radius idle, compact, minimal [§6: confirmed, circular r = h/2] | full pill, r = height/2 = ~18.5 | E | Appetite page |
| Corner radius expanded [§6: replaced, 44.4 circular] | ~44 (continuous / squircle) | E | Appetite page |
| Top offset from screen edge [§6: replaced, 10.0] | ~11 | E (not in Apple docs) | none |
| Long-press expanded card | same as Expanded row | S | HIG: touch and hold on compact or minimal shows expanded |

Conflict: Infinum says expanded max is 144 pt, Apple's table says 160: https://infinum.com/blog/start-designing-for-dynamic-island-and-live-activities/ . Use Apple's 160. Appetite lists compact at 201 wide, which conflicts with Apple's 52.33 x 2 + island; I use the derived ~230.

## 2. Motion

| Item | Value | Tag | Source |
|---|---|---|---|
| Spring style | SwiftUI `.spring(response:dampingFraction:)` | E | Apple publishes none |
| Expand (width/height grows) [§6: replaced] | response 0.45 s, damping 0.75, overshoot ~2.8 %, settle ~660 ms | E (community tuning) | https://github.com/harveywuk/noctalia-island/pull/2 (it states it has no Apple measurement) |
| Collapse [§6: replaced] | response 0.36 s, damping 0.86, overshoot ~0.6 %, settle ~510 ms | E | same PR |
| Other reported values | response 0.55 / damping 0.825 (gist); response 0.7 / damping 0.7 (in-app tutorial); stiffness 400 / damping 30 (Framer Motion) | E | https://gist.github.com/DevAndArtist/ebb40a020c216ddcb195fca961b1b515 ; https://github.com/alexleeca/dynamic-island-animations (README gives no values) |
| Content during morph [§6: replaced] | old content fades out fast (~150 ms) and blurs slightly, new content fades in after about half the response (~225 ms); a redirected morph keeps its velocity | E (PR gives fade 150 / 225 ms) | harveywuk PR |
| Metaball split [§6: timeline measured] | bubble pulls out of the pill, neck thins, then detaches (SVG-gooey or two shapes with an alpha-threshold blur) | E, no timing source found | none |
| Notification drop | island grows to expanded card, holds, shrinks back; Apple: an alert "shows the expanded presentation" | S (behaviour) / E (timing) | HIG text |
| Hold time of an alert | ~4 s | E, untested | none |
| WWDC22 "Design dynamic Live Activities" and WWDC23 videos [§6: now measured] | not read (transcripts not fetched); no numbers taken from them | unverified | |

Spring conversion (mass 1): k = (2*pi/response)^2, c = 2 * damping * sqrt(k). Verified by arithmetic only.

## 3. Look

| Item | Value | Tag | Source |
|---|---|---|---|
| Background | opaque black (#000) in all island states, not customizable | S | HIG: "use a black opaque background" |
| Key line | thin tinted line appears around the island when the background is dark; colour from `keylineTint` | S | HIG text |
| Shadow | none known on the phone (black on black) | E | none |
| Compact text | SF Pro 15 pt, line height 22; icons 24 within a 36 box | S (secondary) | Infinum |
| Expanded title / subtitle | 17 semibold / 13 regular, secondary at ~60 % white | E | none |
| Content insets | HIG: keep content concentric to the corner; ~14 pt like the Lock Screen margin | S (rule) / E (value) | HIG |
| Colours | timer orange #FF9F0A, recording red #FF453A, charging / camera green #30D158, mic orange #FF9F0A, music visualizer tinted by artwork | E (Apple dark system colours from memory, not fetched) | none |

## 4. Interaction

| Gesture | Apple behaviour | Tag | Desktop mapping |
|---|---|---|---|
| Tap compact or minimal | opens the app | S (HIG) | long press = open app |
| Touch and hold | expanded presentation | S (HIG) | click = expand card |
| Activity ends | removed from the island at once | S | same |
| Alert update | expands automatically | S | notification card |

## 5. Desktop (3440x1440, scale 1)

Scale factor **1.5** pt to px (a phone pill at 1.0 looks tiny on 3440 px; 1.5 keeps it readable without dominating). Top offset 12 px. All values E.

| State | px (w x h) | Radius | Notes |
|---|---|---|---|
| Idle pill | 190 x 56 | 28 | black, no border |
| Compact activity [§6: replaced] | 346 x 56 | 28 | side wings 78 px each |
| Split bubble [§6: replaced, bubble 60 x 56, gap 12] | attached 190 x 56 + gap 10 + bubble 56 x 56 (oval up to 68 x 56) | 28 | |
| Notification card [§6: radius replaced, 67 circular] | 557 x 150 | 44 to 48 | 371 x 100 pt |
| HUD (volume) pill | 346 x 56 | 28 | icon, slider, value |
| Expanded card, music player [§6: radius replaced, 67 circular] | 557 x 240 | 56 | 371 x 160 pt |
| Expanded card, control centre | 640 x 320 | 56 | wider than Apple's max; our own |
| Top offset [§6: replaced, 15] | 12 | | |
| Compact text / icon | 22 / 36 px | | 15 pt and 24 pt scaled |
| Shadow when over bright content | 0 8px 24px rgba(0,0,0,.35) | | desktop only |

Springs for a custom solver (mass 1, then k = stiffness, c = damping):

| Use | response / damping fraction | stiffness | damping | settle |
|---|---|---|---|---|
| Grow (expand, notification) [§6: replaced] | 0.45 / 0.75 | 195 | 20.9 | ~660 ms |
| Shrink (collapse) [§6: replaced] | 0.36 / 0.86 | 305 | 30.0 | ~510 ms |
| Bubble split [§6: replaced] | 0.40 / 0.70 | 247 | 22.0 | ~700 ms (E) |

## 6. Measured from footage (2026-12-06)

Everything here was measured by me from Apple's own WWDC23 videos with ffmpeg + numpy (subpixel half-level edge crossings). Tag **M-dev** = measured on real iOS screenshots shown in the video, **M-mock** = measured on Apple's design animation in the video (rendered motion graphic, not a device capture). Annotated frames: `docs/ref-frames/01..08`.

### 6.1 Footage

| Id | Source | What it shows | Res / fps | Scale used |
|---|---|---|---|---|
| A | WWDC23 "Design dynamic Live Activities" (10194), 11:08-11:22, `https://devstreaming-cdn.apple.com/videos/wwdc/2023/10194/5/1F92A457-3B0A-4F2A-A29C-9EC6753BEC87/downloads/wwdc2023-10194_hd.mp4` (page https://developer.apple.com/videos/play/wwdc2023/10194/) | Blank island on a white phone mock: idle -> compact -> expanded -> idle -> split into minimal. All motion data comes from here. | 1920x1080, 29.97 fps | mock screen 1059 px = 393 pt -> 2.695 px/pt |
| A2 | same video 7:55-8:08 | Island morphing between content states (call, Face ID, music...) with a slow camera zoom | 1080p, 29.97 fps | ~2.69 px/pt (zoom drifts) |
| B | WWDC23 "Meet ActivityKit" (10184), 1:05-2:08, 4K HLS `.../2023/10184/4/A7390924-2731-4B9B-925E-1CBDFB186C3E/cmaf/hvc/2160p_11600/hvc_2160p_11600.m3u8` | Static iOS 17 screenshots in a 14/15 Pro frame: compact (flight activity), minimal attached + detached, expanded at max height. No island motion (only phones slide in). | 3840x2160 | screen 1404 px = 393 pt -> 3.5725 px/pt |
| C | same 10194 video, 7:54 (4K) | Product render of an iPhone 15 Pro with the hardware cutout | 4K | screen 2255.7 px = 393 pt -> 5.740 px/pt |

Checks that the scales are right: the device expanded card in B measures **370.96 pt** (HIG: 371); island height in B is 36.94 pt on every state (HIG compact height 36.67). Note: the WWDC22 URL in the brief (wwdc2022/10194) does not exist; the session is WWDC23 10194. The HIG page has no videos (checked its JSON).

### 6.2 Geometry (pt; desktop px at 1.5 px/pt)

| Item | Measured | How | Tag | Confidence |
|---|---|---|---|---|
| Idle pill | **125.0 x 36.9 pt** (C: 124.9 x 36.45; A: 124.7 x 36.8; B: hardware right end at +62.8 pt from centre -> 125.6 wide) | edge crossings on centre row / column | M-dev + M-mock | high (+-0.7 pt) |
| Idle ratio | w/h = **3.40** (3.39 to 3.43); width = **0.318 x screen width** | | | high |
| Idle centring | centred on screen (C: -0.26 pt) | | M-dev | high |
| Top offset (screen top edge to island top) | **10.0 pt** (B compact 10.06, B expanded 10.04); C render 10.8; A mock 11.2 | bezel/wallpaper edge vs island top | M-dev | medium-high (depends on where the device frame puts the display edge) |
| Island height in every state | **36.9 pt** (131.9-132.0 px in B for compact, attached minimal, detached minimal) | | M-dev | high |
| Island grows from the top | expanded top = idle top (same y) in A and B; height grows downward | | M | high |
| Compact (device example, flight activity) | **253.2 x 36.9 pt**, **asymmetric**: leading edge 135.7 pt left of screen centre, trailing edge 117.5 pt right -> wings beyond the 63 pt half-pill: leading 72.7 pt, trailing 54.5 pt | | M-dev | high for this example; width is content-driven |
| Compact (blank, mock) | 220.1 x 36.8 pt, symmetric | | M-mock | high for the mock |
| Minimal, attached | island extends on the **leading side only**: total 155.2 pt (+29.4 pt left of the idle pill); right end stays at +62.8 pt | | M-dev | high |
| Minimal, detached bubble | **40.2 x 36.9 pt** (device); mock 43.3 x 35.0 | | M-dev | high (device) |
| Gap attached -> detached | **7.9 pt** (device 28.1 px); mock 7.2 pt | | M-dev | high |
| Expanded (max height, flight activity) | **371.0 x 160.4 pt**, side margins **11.2 / 11.2 pt** | | M-dev | high |
| Expanded (mock) | 368.2 x 148.8 pt | | M-mock | |
| Corner, idle / compact / minimal | **true stadium, circular ends, r = h/2** (B compact: circle RMS 0.27 px vs continuous 0.54 px; bubble 0.30 vs 0.62) | fitted circle vs Apple continuous-corner Bezier to ~130 subpixel edge points of the top-left corner | M-dev | high |
| Corner, expanded | **circular r = 44.4 pt** (158.5 px; circle RMS 0.70 px vs continuous 0.94 px; the edge is flat from 1.0 r on, a continuous corner would curve to 1.53 r) | same fit | M-dev | medium-high |
| Corner, expanded (mock) | continuous (squircle) r = 41.0 pt (continuous RMS 0.55 vs circle 1.03) | same fit | M-mock | the mock differs from the device; follow the device |
| Black | **#000000** inside the island (device and mock, max channel 0-1) | pixel stats | M | high |
| Edge / keyline / shadow on device | none visible (B, red wallpaper): no ring, no shadow beyond 1-2 px of antialiasing | profiles across the edge | M-dev | medium (keyline is app-tinted per HIG and this activity shows none) |
| Shadow in the mock | faint under idle (~2 %), soft under expanded (~22 % darker at contact, fading over ~40 pt) | | M-mock | styling of the white mock, not the device |

Continuous-corner Bezier constants used for the fit: reverse-engineered `UIBezierPath(roundedRect:cornerRadius:)` table (1.528665 r extent) from https://liamrosenfeld.com/posts/apple_icon_quest/ (community source, not Apple).

### 6.3 Motion (all from footage A/A2, Apple design animation, 29.97 fps -> +-17 ms per sample)

Spring model fitted by least squares: x(t) = x0 + (x1 - x0) * step(t - t0) with an underdamped step response from rest; free t0, omega, zeta. response = 2*pi/omega, stiffness k = omega^2, damping c = 2*zeta*omega (mass 1). Fits on width and height separately.

| Morph | response | dampingFraction | stiffness / damping (m=1) | overshoot | settle (1 % of travel) | fit RMS |
|---|---|---|---|---|---|---|
| (a) idle -> compact, width | **0.77 s** | **0.51** | 66.1 / 8.27 | **15.6 %** (then -2.1 %, +0.6 %) | 1.08 s | 2.2 px of 257 |
| (a) height during it | not a spring to a new size: **bulge +11.5 %** (36.8 -> 41.0 pt) peaking 0.30 s after start, symmetric about the centre line (top edge moves up 2 pt too), back at 0.47 s, dips -2 % at 0.77 s | | | | | |
| (b) compact -> expanded, phase 1 | first **contracts toward idle** (220 -> 145 pt wide) in 10 frames (**333 ms**), no overshoot | | | | | |
| (b) phase 2 width | **0.79 s** | **0.71** | 63.7 / 11.4 | 4.1 % | 0.83 s | 5 px of 600 |
| (b) phase 2 height | 0.80 s | 0.74 | 61.8 / 11.6 | 3.2 % | 0.84 s | 2.3 px of 299 |
| (c) expanded -> idle, width and height (A) | **0.64 s** | **0.78** | 95.7 / 15.2 | 2.1 % (undershoots below idle size) | 0.67 s | 0.16 px |
| (c) second collapse (A2, 7:55 clip) | 0.57 s | 0.76 (w) / 0.80 (h) | 122 / 16.8-17.7 | 2.5 % / 1.5 % | 0.60 s | 2.8 px (zoom drift) |
| (d) split into minimal | grows like (a) (peak 0.50 s, height bulge +18 %); **neck** forms at the bubble's future gap from 0.50 s: neck height 100 % -> 91 -> 80 -> 69 -> 59 -> 52 -> 32 % -> breaks at **0.73 s** (7 frames, 233 ms); after the break the pill shrinks to its size in ~0.43 s and the bubble in ~0.27 s, both without overshoot; the gap overshoots (23 px, settles 19.5 px) | | | | | |
| state -> state with content (A2) | always passes through a **pinch toward idle** (~0.45 s down, then blooms); same pattern 4 times in the clip | | | | | |

Caveat: A is an animation made for the talk, not a capture of SpringBoard. Its responses (0.57-0.8 s) are slower than the community values in section 2. Playback speed of the talk is assumed real-time. No real-device motion capture was found in Apple's own footage (B is static).

### 6.4 Content during morphs (A2, call card -> Face ID, frames 186-218)

| Item | Measured |
|---|---|
| Old content out | starts fading the same frame the shape starts moving; **gone in 7 frames (~230 ms)**, while the shape is at ~45 % of its contraction; it blurs strongly while fading (strip 08) |
| Empty phase | ~15 frames (500 ms) of plain black pill through the pinch |
| New content in | first visible **~230 ms after the shape starts growing**, full opacity after ~200 ms, reached near the overshoot peak |
| Content scale | content scales with the container: glyph/island height ratio 0.31 at first frame, then a steady 0.47-0.49 |
| Edge blur | the island edge softens with speed (10-90 % edge width 2 -> 21 px at peak speed, back to 1-2 px at rest). Looks like render motion blur, so do not copy it as a fixed blur |

### 6.5 Final table for the builder (desktop, 1.5 px per pt)

| Item | pt (measured) | desktop px | Replaces (old value, sections 1/2/5) | Confidence |
|---|---|---|---|---|
| Idle pill | 125 x 37 | **190 x 56** (keeps ratio 3.40) | 190 x 56: **confirmed** | high |
| Corner, idle/compact/minimal | r = h/2, circular | **28** | 28 / "~18.5 pt": **confirmed** (stadium, not squircle) | high |
| Top offset | 10.0 | **15** | 12 px / "~11 pt": **replaced** | medium-high |
| Compact height | 36.9 | 56 | confirmed | high |
| Compact wing (beyond idle pill, each side, content-driven) | trailing 54.5, leading 72.7 (example); blank mock 47.5 each | ~82 per short wing (single icon or short text), up to ~110 for a chip; sides may differ | 78 px each, symmetric 346: **replaced** (asymmetric allowed) | medium |
| Minimal bubble | 40.2 x 36.9 | **60 x 56** | 56-68 x 56: **narrowed** | high |
| Minimal gap | 7.9 | **12** | 10 px / "~7 pt": **replaced** | high |
| Attached minimal | +29.4 on leading side | +44 on the leading side | new | high |
| Expanded width | 371.0 | **557** | 557: **confirmed** | high |
| Expanded max height | 160.4 | 240 | 240: confirmed | high |
| Expanded side margin | 11.2 | 17 | new | high |
| Expanded corner | 44.4, circular | **67**, circular | "~44 continuous" / 44-56 px: **replaced** (circular, 67 px) | medium-high |
| Island colour | #000 | #000 | confirmed | high |
| Device shadow / keyline | none | none on the phone; keep the desktop shadow only as our own choice | "none known": confirmed | medium |
| Spring idle -> compact | response 0.77, damping 0.51 | k 66.1, c 8.27 | grow 0.45 / 0.75: **replaced** | medium-low (mock only) |
| Height bulge while growing sideways | +11.5 % at 0.30 s, symmetric | +6 px up and down | new | medium-low |
| Spring compact -> expanded | 0.33 s pinch toward idle, then response 0.79, damping 0.72 | k 63.7, c 11.4 | grow 0.45 / 0.75: **replaced** | medium-low |
| Spring collapse | response 0.60 (0.57-0.64), damping 0.78 | k 109.7, c 16.3 | shrink 0.36 / 0.86: **replaced** | medium |
| Split | neck 233 ms from the overshoot peak, break at 0.73 s, pieces settle with no overshoot in 0.27-0.43 s | | 0.40 / 0.70: **replaced** by this timeline | medium-low |
| Content out / in | out 230 ms with blur from motion start; in starts 230 ms after growth starts, 200 ms fade, scales with the shape | | 150 / 225 ms: **replaced** | medium |

Not measured: real-device motion (no device capture in Apple footage), alert hold time, landscape 28 pt circle, Pro Max sizes, keyline thickness.
