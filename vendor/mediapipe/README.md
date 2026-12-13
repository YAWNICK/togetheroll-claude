# Vendored MediaPipe (head-tilt steering)

Unmodified files from two sources, used by `js/input/facetracker.js`:

| File | Source |
|---|---|
| `vision_bundle.mjs`, `wasm/vision_wasm_internal.js`, `wasm/vision_wasm_internal.wasm`, `LICENSE`, `NOTICE` | npm `@mediapipe/tasks-vision@1.4.0` (tarball integrity `sha512-XWynWyK9Zv9b7EjFt9gIRLe9GYUubpi0r7y8Tsr/4uoharaPxG1SpntU8l0XT47QenylzuvXnjQBzgnuAamc/g==`) |
| `face_landmarker.task` | `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task` |

Only the classic (non-module) wasm build is included, because `FilesetResolver.forVisionTasks(path)` loads `vision_wasm_internal.*` by default. The bundle, the wasm and the loader must come from the same version.

SHA-256:

```
17897aaa970254b67480e15e574a07eefff881b837e64e686e0b09ccd1db80e6  vision_bundle.mjs
6923fb81cd329cc178bf6431810b075a5318ed82d4727ed0c14b99b4657159bb  wasm/vision_wasm_internal.js
f576c8eb51efd419e700b13c5802cfb9df1d150e1ada442a73eb1194bb2683e3  wasm/vision_wasm_internal.wasm
64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff  face_landmarker.task
```

The bundle sends usage statistics to `https://odml.pa.googleapis.com/v1/log` every 60 s (task name, timings, OS type; no images). There is no option to turn this off. The pages' Content-Security-Policy (`connect-src 'self'`) blocks it instead of patching the bundle.

License: Apache-2.0 (see `LICENSE` and `NOTICE`).
