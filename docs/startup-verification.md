# Startup verification

## macOS 1.10.0 — Dock single-launch regression

The launcher regression covers three cold launches with overlapping second clicks. Each produces one official activation request, one verified injector and one startup presentation. Paused and disabled launches omit the presentation. An already-open ordinary window is activated in place. Upgrade fixtures verify retirement of the owned LaunchAgent, rollback, and preservation of the existing runtime when the injector cannot be stopped safely. When the new runtime fails to reattach, the old runtime resumes with the original theme manifest. Startup poster preparation begins after a successful runtime switch.

A signed native launcher in an isolated profile displayed its own artwork window on macOS. WindowServer observations confirmed that the window disappears when the ready signal arrives, closes at the startup deadline while the launcher is still running, and stays absent when the prepared artwork is missing. An older saved 4K MP4 theme with a separate fallback image was upgraded twice. It kept the original video bytes and saved mask, generated one 1440 × 810 first-frame poster, and reused that poster on the second upgrade.

An isolated Apple Silicon launcher benchmark ran ten launches per version and media type. It used the same ready-signal fixture, a saved image and a synthetic 3840 × 2160 H.264 file. The launcher used a 1440-pixel JPEG prepared from the video’s first frame. Times are median / p90.

| Media | 1.9.15 launcher duration | 1.10.0 launcher duration | 1.10.0 requests startup panel presentation |
|---|---:|---:|---:|
| Image | 773 / 776 ms | 741 / 785 ms | 34 / 38 ms |
| 4K MP4 | 774 / 780 ms | 765 / 783 ms | 31 / 35 ms |

The fixture sets the ready signal independently of either launcher. Total launcher CPU was about 20 ms in 1.9.15 and 70 ms in 1.10.0. The preview raised the launcher’s median peak resident memory from about 32 MiB to 58–60 MiB until it exited. Physical Dock activation of the signed-in official app, the Home and task visual checks, and end-to-end cold-launch and video timings require a desktop session where Codex can be closed between runs. The running Codex session was preserved.

A second benchmark retained the installed official Codex 26.1201.41126 app and bundled Node signature checks. Ten interleaved samples on each revision used an isolated launcher and stopped at the application activation call. The artwork request median / p90 went from 714 / 731 ms to 26 / 27 ms. The activation call remained after signature verification, at 714 / 731 ms before and 711 / 715 ms after. The benchmark measures when the launcher requests the cached artwork and when it can activate the app. A rejected signature still stops activation, and an interrupted theme transaction defers artwork until the saved theme has been recovered.

For a real Dock run, match `startupArtworkRequestedAtMs` in `direct-launch.log` with `requestedAt` in `direct-launch-timing.json`. From that timestamp, measure `startupArtworkPresentedAtMs`, `frames.interfaceReadyAt` (the first verified observation of the visible composer), and `frames.videoFrameReadyAt` (the decoded frame). The timing file selects the renderer that released the startup view and falls back to a verified visible surface. Reduce Motion hands off to the poster without waiting on a video frame.

In a standalone Chromium fixture, the production renderer applied the image to the synthetic Home route, rejected previous artwork with the same theme ID, and advanced the original 3840 × 2160 MP4 on the synthetic task route. A browser-dispatched click reached the fixture control through the skin. A separate read-only check on the currently installed Xskin 1.9.16 session verified the visible composer, mask, and progressing video on the existing Codex route.

Verification now compares the artwork and video fingerprints and the stylesheet revision using a small expectation record. An eight-sample local comparison with a synthetic 4K PNG and 240 MiB MP4 measured a 127.2 ms median to build the full injection payload and 104.8 ms to prepare the verification record. Both paths validated the same image and MP4 bytes. These timings cover preparation within the verifier.

A separate real-app baseline came from one completed launch of Codex 26.1201.41126 with the Xskin 1.9.16 video-palette runtime. The official Codex Dock entry and legacy login observer were active. The launch record matched the live Codex process and reported the wallpaper mask at 7.64 seconds, the first decoded 1920 × 1080 video frame at 9.36 seconds, and completed verification with progressing video at 10.76 seconds. Use this as a baseline for the installed configuration. The timing record covers the surviving app process; it cannot establish how many app processes were started.

## Windows 1.6.0 — Original-app automatic startup

Validated on 2026-10-22 on Windows with the registered Microsoft Store `OpenAI.Codex` package 26.1016.6573.0.

- The installed 1.6.0 app and managed engine match the tested source. Automatic apply is enabled and the background monitor is running with the Xskin panel closed.
- The official app exited through Windows Restart Manager without a force flag and stayed closed until its registered AppsFolder entry was opened through the Windows Shell Open verb. An ordinary native main process was observed before the automatic handoff created one stable background-enabled process and a new verified browser connection.
- The saved original 3840×2160 video advanced by 46 frames with zero additional dropped frames in the initial sample. A later read-only 30-second check decoded 902 frames with one additional dropped frame; the same main process and browser connection remained active.
- The selected uniform 62% mask verified. Theme, media, preferences and Codex configuration hashes were unchanged. The official ASAR digest was also unchanged.
- Real Windows GUI fixtures prove that closing a tray-style window leaves it running, the session-end request exits it, and a refused shutdown is not forced. Identity/age/session guards, duplicate/loop prevention, pause, monitor lifecycle, upgrade rollback and owned-shortcut migration are covered by the Windows regression suite.

The native entry was activated through the Windows Shell, without synthesizing a physical mouse click. A new Windows login was not tested. The later playback check was read-only and preserved the running app. Cold launch includes official app loading, the one-time handoff and video decoding; no fixed startup latency or sustained-resource reduction is claimed.

## macOS 1.6.1 — Native Work detection and earlier automatic apply

Validated on 2026-10-22 on Apple Silicon with official Codex 26.1016.51333 and its signed Node.js v24.21.0.

- Full macOS regression tests pass, with additional native-notification and late React-shell checks. A completed document can gain its shell later without entering the previous five-second rejection cooldown. Pending auxiliary windows receive no theme or video, and their guards are cancelled before disconnection.
- Opened the original `/Applications/ChatGPT.app` through Launch Services without debugging arguments. The enabled service completed its automatic handoff; independent live verification and `doctor --require-live` passed.
- Two fresh application launches showed the saved artwork after approximately 8 and 12 seconds, with decoded original 3840 × 2160 video shortly afterwards. These timings include the handoff and application loading, use whole-second request timestamps, and are observations rather than a controlled performance benchmark or zero-latency guarantee.
- Subsequent main-window, Dot card and hidden Work checks passed. Main-window and Dot video decoded and advanced; hidden Work remained intentionally suspended without decoding. The selected uniform 62% mask and transparent inner messaging layers verified.
- The installed Xskin app and engine report 1.6.1. The enabled service is loaded, configuration and selected media remain byte-identical, and the official application signature remains valid.

The entire Mac was not rebooted. Home/task visual navigation and visible embedded Work playback were not manually inspected. Background preloading remains disabled; the app starts on demand. Windows was not rebuilt for this macOS release.

## macOS 1.6.0 — Windows parity and original-app automatic apply

Validated on 2026-10-22 on Apple Silicon with official Codex 26.1016.51333 and its signed Node.js v24.21.0.

- Full macOS regression suite passes, including fresh-launch PID/start-time/age checks, the 30-second loop guard, skipped existing/debug sessions, refused graceful quits, active/paused engine upgrades, and failed-upgrade rollback.
- The installed 1.6.0 engine and `doctor --require-live` pass. A live Dot surface decodes and advances the original 3840 × 2160 video, with visible card clipping and the selected mask verified. The hidden Codex surface retains a decoded paused frame; the preloaded hidden Work surface is explicitly host-suspended without decoding. Native inner messaging layers are clear.
- The enabled LaunchAgent is loaded, and previously managed Dock entries now point to the original official app and its bundle identity. Replacing the engine retained the same running official application process.
- Configuration, theme JSON, poster, and original video remain byte-identical across the upgrade. The official application signature remains valid.

The fresh-launch flow is covered by executable fixtures; this session did not close and cold-reopen the user’s active Codex app. Computer Use refused to control the Codex application, so Home/task visual navigation and visible Work activation were not manually inspected. Hidden Work verification is evidence of correct suspension, not proof of visible Work video playback. Windows-only PowerShell, Flutter, Store activation, and GPU-accounting changes were not run on this Mac. No continuous-playback resource reduction or fixed startup latency is claimed.

## Historical 1.5.x measurements

Tested on 2026-10-21 with macOS 26.6.2 on Apple Silicon and official Codex 26.1013.40934.

## 1.5.1 — Dock launch regression

The reported failure was reproduced in Dock preferences: the displayed file URL pointed to **Codex (Xskin)**, but its internal bookmark resolved to the original official app and its bundle identifier remained `com.openai.codex`. The resulting process had no background connection.

The fix clears the old bookmark and file timestamps, sets the managed bundle identity, and repairs existing entries instead of treating their displayed URL as proof of success. The original Dock backup remained byte-for-byte unchanged during the live repair.

The new test resolves the effective target from Dock preferences, including its bookmark when present, then opens that target through normal Launch Services without forcing a new instance. Xskin remained closed. Native process identities were observed for 15 seconds.

| Check | Result |
| --- | --- |
| Effective Dock target and bundle identity | Correct managed entry |
| Distinct Codex application processes during startup | 1 |
| Opening the resolved Dock entry again | Same process; no restart |
| Video | Original H.264, 3840 × 2160, 60 fps; decoded and advancing |
| Overlay | 62%, uniform and full-window |
| Main, sidebar, and header backgrounds | Transparent beneath one overlay |
| Native Xskin app | Closed |
| First overlay ready | 6.361 s |
| First decoded 4K frame | 7.002 s |
| Startup verification completed | 7.137 s |
| Independent verification completed | 7.922 s |

The full macOS suite and live Home/task route verification passed, including stale, corrupt, and mismatched bookmark regression checks. The test exercises the Dock's resolved target through Launch Services; it does not synthesize a physical Dock mouse click.

## 1.5.0 — Historical direct-file baseline

The previous test opened the managed app file directly and therefore missed the stale Dock bookmark. It verified media application but did **not** establish correct Dock routing. Its first decoded 4K frame was observed at 7.048 seconds and independent verification finished at 8.136 seconds.

## Historical 1.5.x limits and other checks

These measurements come from one cold application launch per version on this Mac, not a performance guarantee. Application loading and media decoding still take time; no instantaneous first frame is claimed.

Opening the original official app directly leaves it running without an automatic background. Use the repaired managed Dock entry for background-enabled launches. Automatic quit-and-relaunch behavior remains removed.

The media import, rollback, configuration round-trip, safe injector shutdown, early document bootstrap, and four-language checks passed. Public archives exclude local videos, private screenshots, credentials, and test state. Official application files and signatures remain unchanged.
