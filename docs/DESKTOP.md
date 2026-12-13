# Desktop app: framework evaluation

Status: evaluation done, app not started (waiting for the owner's go).

## Why a desktop app at all

The web app covers recording, transcripts, reports, speaker separation and a floating caption
window (Document Picture-in-Picture). What a browser cannot do:

| Need | Web | Desktop |
| --- | --- | --- |
| Record system audio without picking a tab each time (Zoom/Teams apps, not just browser tabs) | no | yes |
| Caption window hidden from **entire-screen** sharing | no (hidden only when sharing a tab/window) | macOS `NSWindow.sharingType = .none`, Windows `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`; Linux has no standard way |
| Start with the OS, global hotkey, tray | no | yes |
| Screen recording for meeting context | per-tab with a prompt each time | yes, with OS permission once |

## GPUI (checked 2026-12-13)

- GPUI left the Zed repo on 2026-12-09: own repo, Apache-2.0, `gpui` 0.3.0 + `gpui_platform` 0.3.0 on crates.io.
  Platforms: macOS (Metal), Windows (DirectX 11), Linux (Vulkan, Wayland + X11), web; iOS experimental.
- `gpui-component` (Longbridge, used in Longbridge Pro) gives inputs, lists, tables, theming.
- Built and ran on this machine (Ubuntu, Wayland, NVIDIA): a 380×240 always-on-top window
  (`WindowKind::PopUp`) with CJK text. Release binary 12.7 MB (before LTO/strip), ~7.6 MB RSS, ~0% CPU idle.
- `Window` implements `HasWindowHandle`, so the capture-exclusion calls above can be made on the
  native window ourselves (GPUI has no option for it).
- Risks: 0.x API (0.2 → 0.3 renamed `Application::new()` to `gpui_platform::application()`), docs are
  mostly examples; pin the version and keep UI code in one crate.

Alternatives if GPUI blocks us: **Slint** (stable 1.x, small binaries, declarative UI, good
Windows/macOS/Linux), **Iced** (Elm-style, wgpu), **Tauri** (reuses the React UI, bigger and
WebView-based). Recommendation: GPUI, with Slint as the fallback.

## Proposed v0

`apps/desktop` (GPUI) on the shared crates:

- `crates/mera-protocol`: the realtime protocol, contract-tested against the server (done).
- `crates/mera-capture`: system audio + mic → 16 kHz PCM16. Linux: PulseAudio/PipeWire monitor
  (`parec`, no native build deps); Windows: WASAPI loopback; macOS: ScreenCaptureKit audio.
- `crates/mera-client`: sign-in (device code from the web app), meetings list, WebSocket session.
- Window: always-on-top caption panel (who is speaking, Unknown N, last lines), hidden from capture
  where the OS allows; tray with start/stop.

## Building Rust here

`cargo` needs a C compiler/linker. Normal setup: `sudo apt install build-essential pkg-config`.
This machine has no system gcc, so builds use Zig's clang through `~/.local/share/mera-dev/bin/cc`
(put that directory before `~/.cargo/bin` in `PATH`).
