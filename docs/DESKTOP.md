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
- `gpui_platform` depends on its Linux backend with default features off: without
  `features = ["wayland", "x11"]` an app silently runs **headless** (no window, no error). The first
  trial here measured that by mistake (7.6 MB, 0% CPU); real numbers are under "v0" below.
- `Window` implements `HasWindowHandle`, so the capture-exclusion calls above can be made on the
  native window ourselves (GPUI has no option for it).
- Risks: 0.x API (0.2 → 0.3 renamed `Application::new()` to `gpui_platform::application()`), docs are
  mostly examples; pin the version and keep UI code in one crate.

Alternatives if GPUI blocks us: **Slint** (stable 1.x, small binaries, declarative UI, good
Windows/macOS/Linux), **Iced** (Elm-style, wgpu), **Tauri** (reuses the React UI, bigger and
WebView-based). Recommendation: GPUI, with Slint as the fallback.

## v0 (apps/desktop)

The screens follow the design the owner picked (2026-12-13): neutral greys in a light and a dark
theme, the coral accent only for recording (the dot, the stop button), no badges or separators;
hierarchy comes from weight, grey and space. All behaviour lives in `src/controller.rs`; views in
`src/views/` only read it and call it. Screenshots: `docs/ui/desktop-{light,dark}-*.png`.

| Design rule | Where |
| --- | --- |
| Light/dark tokens; follows the system, or set it with "Appearance" at the bottom of the window (remembered in `desktop.json`) | `views/theme.rs`, `Controller::cycle_theme` |
| Every text colour on every background ≥ 4.5:1 (WCAG AA), speaker colours included | test `all_text_is_readable_in_both_themes` |
| Theme switch fades 250 ms; screen changes fade in and rise 6 px (320 ms) | `views/anim.rs` (`ThemeFade`), `main_window.rs` (`appear`) |
| Pairing: the code, a sweeping bar, minutes left | `main_window.rs` |
| Recording card: timer, 32-bar level meter (last 3.2 s, -50…-10 dB), pause/resume, "stop and write the notes" | `Controller::levels`, `meter()` |
| Caption window slides in from the right (400 ms) and back out when the recording ends; the dot breathes (1.6 s) while live and turns grey when paused | `overlay.rs`, `main.rs` |
| Captions type themselves out (40 chars/s, faster when behind); grey until final; translations fade in | `anim::Typewriter` |
| "Name" next to an unknown voice (in either window) opens a name field in the main window; saving names it on the server, the other unknown voices keep their numbers | `Controller::{start_naming,name_speaker}`, `POST /api/meetings/:id/speakers` |
| Motion is skipped when the system asks for reduced motion | `cx.reduce_motion()` |
| Window frame: the system's where it offers one (X11, KDE, Windows, macOS); GNOME on Wayland gives apps none, so the app draws a title bar (drag to move, double-click to maximize, right-click for the window menu, minimize / maximize / close), resize edges, corners and a shadow. Closing the main window stops a recording and quits. `MERA_DRAW_FRAME=1` draws it anywhere (to check it) | `views/chrome.rs` |
| The caption window drags by its left side and closes with ✕ for the rest of the recording; "Show the captions window" in the recording card brings it back | `Controller::{hide,show}_overlay` |

| Piece | Where | Notes |
| --- | --- | --- |
| Sign in | `controller.rs`, server `routes/devices.ts`, web `/pair` | the app shows a code and opens `/pair?code=…`; the signed-in browser approves; the session token is saved 0600 in `~/.config/mera/desktop.json` |
| Meetings | `controller.rs` | list (last 50), new meeting + record, continue a meeting that wasn't ended |
| Capture | `crates/mera-capture` | Linux: default sink monitor + default source via `parec`; Windows: WASAPI loopback + mic (cpal); macOS: mic only (ScreenCaptureKit system audio is not in v0). `MERA_CAPTURE_FILE=<wav>` plays a file instead (demos, tests) |
| Streaming | `crates/mera-client` | WebSocket session with reconnect/backoff, resumes from the server's `resumedFromMs` without losing or repeating audio |
| Caption window | `views/overlay.rs`, `main.rs` | who is speaking, Unknown N, last lines + translation, timer, pause/stop. Wayland: a layer-shell overlay where the compositor has it (KDE, sway, Hyprland); GNOME Wayland has no way for an app to stay on top, so it is a normal window and says "Alt+Space → Always on Top". X11: above all windows |
| Hidden from screen sharing | `exclusion.rs` | Windows 10 2004+: `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`; macOS: `NSWindow.sharingType = none` (ScreenCaptureKit apps on macOS 15+ may still see it); Linux: not possible, the window says so |
| Tray | `tray.rs` | Linux: StatusNotifierItem (`ksni`; GNOME needs the AppIndicator extension); Windows/macOS: `tray-icon`. Show / Record / Stop / Quit |
| Strings | `i18n.rs` | the web app's locales (`apps/web/scripts/locales.py`), all of them: the web's keys as they are (`report.tabs.summary`), the desktop's own under `desktop.`; zh-TW unless the system language is another one, then English |
| Side bar | `views/main_window.rs` (`shell`) | the pages, the recording in progress (click to go back to it), who is signed in, appearance, sign out. Under 760 px it becomes a row of links at the top |
| Meeting report | `report.rs` (state), `views/report.rs`, `Controller::{go,generate,export,create_share,…}`, `crates/mera-client/src/{dto,api}.rs` | click a meeting in the list. Summary, review (goals, key moments, "you could say", next time, emotion chart), speaker stats, follow-ups (ticks save at once and go back if the server refuses), transcript, cards. Every point's ❝ opens the transcript at the lines it came from. Write / write again with a focus, earlier versions, copy the summary, download Word or Markdown into Downloads (`MERA_DOWNLOAD_DIR`), share links (sections, expiry, copy, revoke), delete. Reads the same server API as the web; while a report is being written it looks again every 2.5 s |
| Who spoke | `speakers.rs` (state), `views/speakers.rs`, `Controller::{speaker_dialog,rename_speaker,save_voice,merge_speakers,confirm_guess,play_clip,…}` | on the report's speaker tab, what the post-meeting analysis found: each voice with how it was named (voiceprint, AI guess and its evidence, you), clips to listen to, and the corrections: who is this (a name, you, a teammate or friend, a library contact; with a role), keep the AI's guess, merge two speakers into one, save a voice to the library (as a new contact, onto a contact, or as yourself; someone else's only with the consent box ticked), run the analysis again, delete the recording. Clicking a speaker's name in the transcript opens "who is this?" too |
| Recognition | `voice.rs` (state), `views/recognition.rs`, `voice_ctl.rs` | Settings → Recognition: your voiceprints (one per language; re-record, delete), the voiceprint library (rename a contact, delete a sample or a contact), and the post-meeting analysis (on/off, how long recordings are kept; admins) |
| Your voiceprint | `voice.rs`, `mera-client/src/enroll.rs`, `Capture::microphone` | pick a language (with the consent line and "before you record"), read three passages from the microphone alone while the server's reading guide (`/ws/enroll`) lights each word as it is heard, moving on by itself once the passage is read with ≥ 5 s of speech; then build it (`/api/voiceprints/enroll`) and let the recording go. "Keep going / done reading" after 3.5 s of quiet, pause, start again, back |
| Projects | `projects.rs` (state), `views/projects.rs`, `Controller::{load_projects,create_project,add_files,move_here,summarize_project,…}`, `files.rs` | the list (cards with meeting and file counts, a new project) and one project: the roll-up of its meetings (written again on demand), reference files (picked or dropped on the box; Markdown, text, CSV, JSON and PDF are read on this computer and only their text is sent, as the web does), its meetings, move other meetings in, start recording a meeting in it, edit, delete (admins; the meetings stay). Viewers see no buttons that change things |
| Settings | `settings.rs` (state), `settings_ctl.rs`, `views/settings.rs`, `avatar.rs` | every tab the web has: profile (name, username, job title, a picture cut square to 256 px on this computer), general (theme, interface language — the app switches at once and remembers it — AI and translation language, time zone), meetings (what records: what plays + the microphone, or the microphone alone for in-person meetings; live suggestions and how often; what is written after), recognition + vocabulary, team (rename, roles, remove, invites; by role), AI agents (yours: instructions pasted or loaded from a file, cards; the built-in ones to read; the default), providers (choose for speech, voiceprints, AI — local Claude Code / Codex included — and translation; keys typed into a field that shows only dots, sent to the server and never shown back, only masked; test; threshold and minimum speech; live cards; allowed email domains), integrations (Google Calendar connected in the browser, MCP URL and access tokens shown once), usage, account (sign-in methods, devices, sign out the others, delete the account only with the email typed) |
| Before and during a meeting | `prep.rs` (state), `prep_ctl.rs`, `views/prepare.rs`, `Controller::{begin,record_into}`, `views/overlay.rs` | "Set up first…" (meetings list and a project): the goal, the AI agent (its cards shown), project, spoken language, live translation, what records (what plays + the microphone, or the microphone alone), who is in it (teammates and friends) and their roles (someone here or a typed name), background files read on this computer (only their text is sent); then it records at once. A quick recording uses your defaults (translation, microphone only). While recording: the goal, agent and translation on the main window with every card the agent has suggested (newest first; a continued meeting gets its earlier ones), and the newest card on the caption window until it is put away; translated lines under each caption. Continuing a meeting records what it was set up to record |
| Friends, language, first run | `friends.rs` (state, links, QR code), `friends_ctl.rs`, `views/friends.rs`, `views/onboarding.rs` | Friends: your link to copy and its QR code, adding someone by username or a pasted link, requests to you first (accept or decline), friends and your requests still waiting; unfriending or taking a request back is asked first. A count of waiting requests on the side bar. The language (繁體中文 / English) switches the whole app at once from the side bar, the sign-in screen or the first run, and signed in your account keeps it. A new account starts with the first run: name, job title, where you heard of Mera, then your voiceprint, which can wait ("Skip for now"); asked once |
| Clips | `crates/mera-capture/src/playback.rs` | Linux: `paplay` (else `pw-play`); Windows / macOS: the default output through cpal. `MERA_PLAYER=<command>` uses another player |

Measured 2026-12-13 on this machine (release, `strip`, fat LTO; Xvfb, so Mesa's software renderer
instead of the GPU):

| | |
| --- | --- |
| binary | 23.1 MB (`target/release/mera`; 22.8 MB before the designed screens) |
| idle, signed in | 0.7% of one core; RSS 195 MB, of which ~44 MB is the app's own memory and the rest mapped GPU driver code (Mesa llvmpipe's LLVM 43 MB, NVIDIA libraries wgpu probes) |
| recording (file source, local ASR on the server) | 2.7% of one core; ~64 MB own memory, RSS 250 MB |

Cross-checks: `cargo check --target x86_64-pc-windows-gnu -p mera-desktop` passes (needs a
`windres`; a stub is fine for `check`). macOS can't be checked from Linux (GPUI's Apple build script
runs only on a Mac); `mera-capture` and `mera-client` check for `aarch64-apple-darwin`.

### Run it

```sh
cargo run -p mera-desktop --release
```

Or put it in the application menu (GNOME, KDE…): `cargo build --release -p mera-desktop`, then
`apps/desktop/linux/install.sh` (copies it to `~/.local/bin/mera` with the icon and
`~/.local/share/applications/mera.desktop`; `--remove` takes them out again).

To look at a page with demo data, without touching the running Mera: `npx tsx apps/desktop/scripts/demo-server.ts /tmp/d.json`
starts a throwaway server (its own port and data, mock speech and AI) with two finished meetings, signs a desktop
in and prints the meeting ids; then `MERA_DESKTOP_CONFIG=/tmp/d.json MERA_OPEN=meeting:<id>:review target/debug/mera`.

Sign in with the address you open Mera at (e.g. `http://localhost:8787`). Linux needs PulseAudio or
PipeWire's `parec` (installed with `pulseaudio-utils`/`pipewire-pulse`).

## Building Rust here

`cargo` needs a C compiler/linker. Normal setup: `sudo apt install build-essential pkg-config
libxkbcommon-dev libxcb1-dev` (fontconfig is loaded at runtime, see `.cargo/config.toml`).
This machine has no system gcc, so builds use Zig's clang through `~/.local/share/mera-dev/bin/cc`
(put that directory before `~/.cargo/bin` in `PATH`); libraries without `-dev` symlinks are linked
from `~/.local/share/mera-dev/lib`.
