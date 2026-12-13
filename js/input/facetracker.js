// Webcam face tracking for head-tilt steering.
//
// Uses MediaPipe Face Landmarker (vendor/mediapipe, pinned 1.4.0, Apache-2.0). It is loaded
// only when head steering is switched on, so riders who steer by cadence never download it.
// Everything runs in the browser: video frames never leave the page.
//
// Frame rate: we ask the camera for 15 fps and also throttle in code, because many webcams
// only offer fixed modes and some browsers ignore the request. 15 Hz adds ~33 ms average delay,
// which is small next to the steering spring, while staying well above twice the pedaling
// sway frequency (~1–2 Hz), so the sway can't alias into a slow fake "lean".
//
// Events:  'pose'   { t, pose, landmarks, width, height, ms }   pose = { roll, yaw } | null
//          'state'  { state, message }   state: 'off' | 'starting' | 'running' | 'error'

import { Emitter } from '../util/emitter.js';
import { facePose } from '../game/headsteering.js';

export const TRACK_HZ = 15;
const MIN_HZ = 10;
const VENDOR = new URL('../../vendor/mediapipe/', import.meta.url);
const VIDEO_CONSTRAINTS = {
  facingMode: 'user',
  width: { ideal: 640 },
  height: { ideal: 480 },
  frameRate: { ideal: TRACK_HZ },
};

export function cameraSupport() {
  if (typeof window === 'undefined' || !window.isSecureContext) {
    return { ok: false, reason: 'The camera needs a secure page (https or localhost).' };
  }
  if (!navigator.mediaDevices?.getUserMedia) return { ok: false, reason: 'This browser does not offer camera access.' };
  return { ok: true };
}

export function cameraErrorText(err) {
  switch (err?.name) {
    case 'NotAllowedError': case 'SecurityError':
      return 'Camera blocked: allow it in the site settings.';
    case 'NotFoundError': case 'OverconstrainedError':
      return 'No camera found.';
    case 'NotReadableError': case 'AbortError':
      return 'Camera busy: is another app using it?';
    default:
      return err?.message || String(err);
  }
}

let landmarkerPromise = null;

/** Load MediaPipe once (GPU first, CPU if the GPU delegate is unavailable). */
function loadLandmarker() {
  landmarkerPromise ??= (async () => {
    const { FaceLandmarker, FilesetResolver } = await import(new URL('vision_bundle.mjs', VENDOR).href);
    const fileset = await FilesetResolver.forVisionTasks(new URL('wasm', VENDOR).href);
    const options = (delegate) => ({
      baseOptions: { modelAssetPath: new URL('face_landmarker.task', VENDOR).href, delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: false,
    });
    try {
      const lm = await FaceLandmarker.createFromOptions(fileset, options('GPU'));
      return { lm, delegate: 'GPU' };
    } catch (err) {
      console.warn('[camera] GPU delegate unavailable, using CPU', err);
      const lm = await FaceLandmarker.createFromOptions(fileset, options('CPU'));
      return { lm, delegate: 'CPU' };
    }
  })();
  landmarkerPromise.catch(() => { landmarkerPromise = null; }); // allow a retry after a failure
  return landmarkerPromise;
}

export class FaceTracker extends Emitter {
  /**
   * @param video  a <video> element to play the camera into (it doubles as the preview).
   *               Keep it in the page: some browsers stop decoding detached or offscreen video.
   */
  constructor(video, { hz = TRACK_HZ } = {}) {
    super();
    this.video = video;
    this.hz = Math.max(MIN_HZ, hz);
    this.state = 'off';
    this.delegate = null;
    this.stream = null;
    this.paused = false;
    this._session = 0; // bumps on every start/stop, so stale async work can tell it is obsolete
    this._frameHandle = null;
    this._nextDue = 0;
    this._lastTs = 0;
    this._errors = 0;
    this.rateHz = 0; // measured inference rate
    this.inferenceMs = 0; // smoothed time per inference
  }

  _setState(state, message = '') {
    this.state = state;
    this.emit('state', { state, message });
  }

  get running() { return this.state === 'running'; }

  async start() {
    if (this.state === 'starting' || this.state === 'running') return;
    const support = cameraSupport();
    if (!support.ok) {
      this._setState('error', support.reason);
      throw new Error(support.reason);
    }
    const session = ++this._session;
    this._setState('starting', 'Starting camera…');
    // Ask for the camera first (the permission prompt follows the click right away), while the
    // model downloads in parallel.
    const model = loadLandmarker();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: VIDEO_CONSTRAINTS, audio: false });
    } catch (err) {
      if (session === this._session) this._setState('error', cameraErrorText(err));
      throw err;
    }
    if (session !== this._session) { stream.getTracks().forEach((t) => t.stop()); return; }
    this.stream = stream;
    const v = this.video;
    v.muted = true;
    v.playsInline = true;
    v.srcObject = stream;
    try {
      await v.play();
      const { lm, delegate } = await model;
      if (session !== this._session) return;
      this.landmarker = lm;
      this.delegate = delegate;
    } catch (err) {
      if (session === this._session) {
        this._release();
        this._setState('error', err?.name === 'NotAllowedError' ? cameraErrorText(err) : `Face tracking failed to load: ${err?.message || err}`);
      }
      throw err;
    }
    const s = stream.getVideoTracks()[0]?.getSettings?.() ?? {};
    console.info(`[camera] ${s.width ?? v.videoWidth}×${s.height ?? v.videoHeight} @ ${s.frameRate ?? '?'} fps, tracking at ≤${this.hz} Hz (${this.delegate})`);
    this._errors = 0;
    this._nextDue = 0;
    this._lastTs = 0;
    this._rateWindow = { t0: performance.now(), n: 0 };
    this._setState('running', `Camera on · ${this.delegate}`);
    this._schedule(session);
  }

  stop() {
    this._session++;
    this._release();
    if (this.state !== 'off') this._setState('off');
  }

  /** While paused the camera stays on, but no frames are analyzed. */
  setPaused(p) { this.paused = p; }

  _release() {
    this._cancelFrame();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
    }
  }

  _schedule(session) {
    const v = this.video;
    const cb = (now) => this._onFrame(session, now);
    if (typeof v.requestVideoFrameCallback === 'function') {
      const id = v.requestVideoFrameCallback(cb);
      this._frameHandle = () => v.cancelVideoFrameCallback(id);
    } else {
      const id = requestAnimationFrame(cb);
      this._frameHandle = () => cancelAnimationFrame(id);
    }
  }

  _cancelFrame() {
    this._frameHandle?.();
    this._frameHandle = null;
  }

  _onFrame(session, now) {
    if (session !== this._session || this.state !== 'running') return;
    this._schedule(session);
    if (this.paused || this.video.readyState < 2 || !this.video.videoWidth) return;

    // Throttle to `hz`, but tolerate frame-time jitter, and don't burst after a stall.
    const period = 1000 / this.hz;
    if (now < this._nextDue - 4) return;
    this._nextDue = now - this._nextDue > period ? now + period : this._nextDue + period;

    const ts = Math.max(now, this._lastTs + 1); // detectForVideo needs increasing timestamps
    this._lastTs = ts;
    let result;
    const t0 = performance.now();
    try {
      result = this.landmarker.detectForVideo(this.video, ts);
      this._errors = 0;
    } catch (err) {
      console.warn('[camera] face tracking frame failed', err);
      if (++this._errors >= 10) {
        this.stop();
        this._setState('error', `Face tracking stopped: ${err?.message || err}`);
      }
      return;
    }
    const ms = performance.now() - t0;
    this.inferenceMs = this.inferenceMs ? this.inferenceMs * 0.9 + ms * 0.1 : ms;
    const w = this._rateWindow;
    w.n++;
    if (now - w.t0 >= 2000) {
      this.rateHz = (w.n * 1000) / (now - w.t0);
      this._rateWindow = { t0: now, n: 0 };
    }

    const width = this.video.videoWidth;
    const height = this.video.videoHeight;
    const landmarks = result?.faceLandmarks?.[0] ?? null;
    const pose = landmarks ? facePose(landmarks, width, height) : null;
    this.emit('pose', { t: now / 1000, pose, landmarks, width, height, ms });
  }
}
