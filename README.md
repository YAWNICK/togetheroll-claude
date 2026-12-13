# togetheroll

**An indoor cycling game in the browser where your legs steer.**
There's no road and no fixed line to follow. You ride through an endless low-poly landscape, and your pedaling cadence decides where you go.

▶ **Play:** https://yawnick.github.io/togetheroll-claude/

| Cadence | What happens |
|---|---|
| **80 rpm** | ride straight |
| **slower** | turn right |
| **faster** | turn left |

The trainer runs in **ERG mode**. You set the watts, and the trainer holds them at any cadence, so changing cadence changes direction without changing effort. Ride through the gates. Whether you go around the lake or weave through the forest is up to you.

Prefer to keep your legs out of it? Switch to **head-tilt steering**: a webcam watches your head, and tilting it toward a shoulder turns that way (see below).

Right now the game is single player, runs entirely in the browser, and has no backend.

---

## Connecting your trainer (Tacx Flux 2 Smart and others)

1. Use **Chrome or Edge** on desktop (Windows, macOS, ChromeOS) or **Chrome on Android**. On Linux, Chrome keeps Web Bluetooth behind a flag: open `chrome://flags/#enable-experimental-web-platform-features`, set it to **Enabled** and relaunch. Firefox and Safari don't support Web Bluetooth. On iPhone or iPad, the [Bluefy](https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055) browser works.
2. Wake the trainer up by pedaling a few strokes.
3. Close other apps that might be connected to the trainer, such as Zwift, Tacx Training or the Tacx Utility. A trainer only accepts a limited number of Bluetooth connections.
4. Click **Connect trainer** and pick your trainer (e.g. `Tacx Flux 2 12345`) in the browser's dialog.

### Supported protocols
| Protocol | Notes |
|---|---|
| **FTMS** (Bluetooth Fitness Machine Service) | The standard. Used first when available. The Flux 2 gets it with newer firmware, so update it with the Tacx Utility app. |
| **Tacx FE-C over BLE** | Tacx's own Bluetooth channel (ANT+ FE-C pages over a custom service). Used automatically if FTMS is missing or refuses control. In *Settings → Bluetooth protocol* you can try it first instead. |
| Cycling Power Service | Read-only. Only used as a cadence source if the control service doesn't report cadence. |

ERG target changes are throttled and merged into one write (at most one every 300 ms), so holding ↑ doesn't flood the trainer. If the Bluetooth link drops, the game reconnects by itself and re-sends the current target.

The protocol code was checked against the specs and open-source browser trainer apps such as [Auuki/Flux](https://github.com/dvmarinoff/Auuki). It was tested here against a simulated trainer, **not** a real Flux 2. If something doesn't work with your trainer, the browser console (F12) logs lines starting with `[trainer]`.

## Controls

| Key | Action |
|---|---|
| `Space` | steering on/off (off = ride straight, handy when you stop or start pedaling) |
| `R` | head-tilt steering: make the current head position "straight" |
| `↑` / `↓` | ERG target ±5 W (`Shift`: ±25 W) — or use the slider / buttons |
| `W` / `S` | simulator cadence ±5 rpm |
| `C` | camera: chase, far, top-down |
| `P` | pause |

There is also a **simulator** for riding without a trainer. It behaves like an ERG trainer and also sends data only once per second.

## How cadence steering works

Trainers report cadence only about **once per second**. Steering straight from those samples would jerk every second. So the game smooths them like this:

```
sample → spike guard → critically-damped spring (≈0.7 s) → deadzone + sensitivity → short spring → steering
```

- **Spring smoothing:** the displayed cadence glides toward each new sample with continuous velocity, so the bike never snaps when a sample arrives. *Smoothing* in Settings sets how long the glide takes.
- **Spike guard:** a single implausible jump (> 35 rpm) waits for the next sample to confirm it, so a one-off glitch never yanks you sideways.
- **Turning radius, not turn rate:** steering sets a curve radius (down to 9 m at full lock), so you turn more at speed and not at all when stopped.
- **Trees and rocks never pin you:** a glancing hit slides you off the trunk with most of your speed. A head-on hit stops you, then the bike swings around the obstacle as you keep pedaling. It goes the way you're steering, or toward the next gate if you're riding straight. Even when you're wedged between two trees, it keeps swinging the same way until you face out of the gap.
- **Auto-pause:** when you stop pedaling, steering goes neutral. It switches back on once you're near the straight cadence again, so spinning up from 0 rpm doesn't send you into a hard right turn. You can turn this off in Settings, and `Space` always works.

Adjustable in Settings: straight cadence (default 80), sensitivity (how many rpm off-center gives a full turn), deadzone, smoothing, auto-pause threshold, invert.

## Head-tilt steering (webcam)

Pick **Steer with → Head tilt (camera)** on the start screen or in Settings. Tilt your head toward your left shoulder to turn left, toward the right one to turn right. Your cadence no longer steers, so you can pedal however you like.

```
camera (15 fps) → face landmarks → roll of the eye line → One Euro filter → minus "straight" → deadzone + full-turn angle → short spring → steering
```

- **Roll only:** the angle of the line between your outer eye corners. You keep looking at the screen, and it barely depends on where the camera sits.
- **Calibration:** when the camera starts, the first second you hold your head still counts as straight, so a crooked camera doesn't matter. Press `R` (or *Recenter*) after moving the camera or yourself.
- **15 fps is plenty:** it adds ~33 ms of delay on average, small next to the steering spring, and it's still well above twice the frequency of pedaling sway (your head rocks once per crank turn, ~1–2 Hz). The game asks the camera for 15 fps and also skips frames in code, since many webcams ignore the request.
- **Pedaling sway** is mostly absorbed by the deadzone (default ±3°). If your head moves more than that, raise the deadzone or the smoothing.
- **Face lost** (drinking, looking down, standing up): the last steering is held for a moment, then you ride straight. Looking far to the side pauses steering too.
- **Tuning page:** [`tools/headtrack.html`](tools/headtrack.html) shows the camera with a live plot of raw tilt, filtered tilt and steering, plus how much your head wobbles. Run it on the bike at a few cadences. Values you set there are used by the game, and *Record* saves a CSV.
- Adjustable in Settings: deadzone, tilt for a full turn (default 15°), smoothing, invert, camera picture on/off.

**Privacy:** the video is analyzed in your browser by [MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) and never leaves your computer. The library and model are served from this site (`vendor/mediapipe`), not from a CDN. MediaPipe has built-in usage logging (task name, timings, OS type; no images) that it sends to Google. The page's Content-Security-Policy (`connect-src 'self'`) blocks it, so the browser console shows one blocked request about a minute after the camera starts. That is expected.

Head tracking needs a webcam and a secure page (`https` or `localhost`). The ~19 MB of model files only download the first time you pick head tilt, and the browser caches them.

Speed is virtual. A physics model (aero drag, rolling resistance, gravity, 85 kg rider + bike) turns your actual power into speed. Slopes count at 50% by default (*Hill effect*). Sand and lakes are slow on purpose, which gives you a reason to steer around them.

## The world: why it's procedural and seeded

I chose an **endless procedural world that is deterministic per world name (seed)**:

- Chunks (64 × 64 m) are generated as you approach and thrown away when you leave. Coming back regenerates exactly the same terrain and trees, so the game stores nothing and memory stays flat no matter how far you ride.
- A **new world name gives a brand-new world**, so a ride is never the same. **The same name gives the same world**, so you can re-ride or share one (`?seed=mossy-glade-123` in the URL).
- A seeded **gate trail** gives the riding a purpose and tests your steering. Gates are placed with random turns, never in water, and trees are cleared around each gate. *Easy / Medium / Hard* changes gate width, spacing and how sharp the turns are. Missing a gate breaks your streak. The active gate has a tall beacon, and the minimap and arrow point to it.
- **For later multiplayer** (the *together* in togetheroll): riders on the same seed already share the same world without any world data going over the network.

Hand-made courses can be added later on top of the same world code.

## Development

No build step: plain ES modules plus vendored copies of [three.js](https://threejs.org) r180 (MIT, in `vendor/three`) and [MediaPipe Tasks Vision](https://www.npmjs.com/package/@mediapipe/tasks-vision) 1.4.0 with the `face_landmarker.task` float16 model (Apache-2.0, in `vendor/mediapipe`, loaded only for head-tilt steering).

```sh
python3 -m http.server 8080   # then open http://localhost:8080
npm test                      # unit tests (Node 20+, no dependencies)
```

Web Bluetooth needs a secure context. `localhost` counts as one, and GitHub Pages serves HTTPS.

### Hosting on GitHub Pages
The site is plain static files with relative paths and a `.nojekyll`, so it can be served from any branch as-is:
**Settings → Pages → Build and deployment → Source: "Deploy from a branch" → Branch: `main` (or the feature branch) / `(root)` → Save.**
A minute later it's live at `https://<user>.github.io/togetheroll-claude/`.

```
js/trainer/   ftms.js, fec.js, cps.js   protocol encode/parse (pure, unit-tested)
              bluetooth.js              Web Bluetooth connection, write queue, reconnect
              simulator.js              keyboard-driven pretend trainer
js/game/      steering.js               cadence → steering pipeline (pure, unit-tested)
              headsteering.js           head pose → steering pipeline (pure, unit-tested)
              collision.js              trees/rocks: push-out + swing around (pure, unit-tested)
              physics.js, telemetry.js  power → speed, sample freshness/data rate
js/world/     noise.js, terrain.js      seeded noise, heights, forests, lakes, objects
              gates.js                  gate trail generation + crossing detection
js/render/    scene/chunks/rider/gates3d/camera (three.js)
js/input/     facetracker.js            webcam + MediaPipe face landmarks, 15 Hz
js/ui/        hud.js, minimap.js, settings.js, camerapreview.js
tools/        headtrack.html            head tracking test / tuning page
```

## Ideas for next steps
- More steering modes to choose from (e.g. power surges, left/right balance on trainers that report it).
- Head tilt: tune the defaults on real rides; maybe a hybrid with cadence for long turns.
- Hand-made short courses with time trials.
- Multiplayer on a shared seed.
- Heart-rate strap support, ride export (.fit).
