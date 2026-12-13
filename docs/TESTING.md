# Testing Mera

## Principles

Every change ships with tests, and every test must earn its place:

- **It protects real behaviour or a real bug.** If the code it covers broke, a user would notice. A test
  that would still pass with the feature deleted, that re-states the implementation, or that only
  checks a snapshot, does not belong here.
- **Test at the lowest layer that can see the bug.** Pure logic → unit test. Anything crossing the
  HTTP/WebSocket/DB boundary → integration test against the real server. What only shows in a
  browser (clicks, dialogs, permissions) → E2E.
- **No mocks of our own code.** Integration tests boot the real Fastify app with its own SQLite file.
  External services are replaced at their protocol boundary (a fake WhisperLiveKit WebSocket, the
  scripted `mock` ASR, the spectral `mock` embedder), never by stubbing our functions.
- **Bugs get a regression test first.** Reproduce it in a test that fails, then fix.
- **Never spend money or GPU in the default run.** `npm test` forces the LLM to the mock (keys from
  `.env.local` are blanked) and uses no GPU service.

## Layout

| Where | What | Run |
| --- | --- | --- |
| `apps/server/test/unit/` | pure logic: ASR event normalisation, OpenCC/punctuation, voice matching thresholds, speaker alignment / carry-over / clips, identity heuristics, encrypted recording format, retention policy, preflight evaluation, exports | `npm test` |
| `apps/server/test/integration/` | real server + DB + WebSocket: post-meeting speaker separation → save to library → next meeting recognises them; permissions; retention deletion; keyless local ASR (regression for e49ac24) | `npm test` |
| `apps/server/test/support/` | `harness.ts` (boot server on a random port with a temp data dir, dev sign-in, run a whole meeting over the WS), `voices.ts` (deterministic synthetic voices) | — |
| `apps/web/src/**/*.test.ts` | UI logic: i18n parity (zh-TW ⇄ en), capture error mapping, read-along pointer, floating captions view (names, Unknown N numbering) | `npm test` |
| `crates/*/tests/` | Rust: the realtime protocol contract (`mera-protocol` parses every message in `packages/shared/fixtures/realtime-server.jsonl`, sends the wire names the server expects, PCM framing); `mera-client` against a scripted WS server (reconnect without loss or reordering, 4401 not retried, pause drops audio) and against a real spawned server (`tests/server.rs`: pair, stream `intro-zh.wav`, transcript + saved duration; `MERA_IT_ASR=local` uses the local speech service and checks the words) | `npm run test:rust` |
| `crates/*/src` unit tests | resampling/mixing/framing, WAV file source (real-time pace, silence after the file), backoff, caption numbering, config file | `npm run test:rust` |
| `apps/desktop/src` | the app without its window: pairing/revoked session/denied flows, session events → phase/timer/captions, naming a voice (others keep their numbers; a failed save keeps the field), theme cycle remembered across restarts and sign-in, level meter scale and pause, pairing minutes left, both themes' text contrast ≥ 4.5:1, captions typing out (catch-up, revisions, no split characters), theme fade, meeting times in local time, shared strings parity; `e2e.rs` drives the Controller against a spawned server: sign in by pairing, record the fixture through the real capture path, name an unknown voice through the server, pause/resume/stop, meeting ended | `npm run test:rust` |
| `apps/server/test/integration/protocol-contract.test.ts` | a real meeting's WS messages must all be shapes the Rust fixture covers; re-record with `UPDATE_FIXTURES=1 npm test`, then run `npm run test:rust` | `npm test` |
| `apps/web/e2e/` | Chrome against a fresh build served by the real server: speaker panel, save to library with consent, library page (`speakers.e2e.ts`); floating live captions in Document PiP with Chrome's fake mic: unknown voices, rename, pause, closes with the page (`pip.e2e.ts`) | `npm run test:e2e` |

`npm test` (unit + integration, all packages) takes a few seconds. `npm run test:e2e` builds the web app
into a temp dir and needs Chrome (`CHROME_PATH`, default `/usr/bin/google-chrome`).

## Fixtures

- Synthetic voices (`test/support/voices.ts`): pitch + formants, so the mock embedder tells A, B and C
  apart exactly the same way on every run. Ground truth is the mock ASR script (`src/asr/mock.ts`):
  speaker "1" is A, "2" is B, "3" is C.
- Real speech for manual checks (GPU, not in `npm test`): `scripts/bench-asr.ts` (ASR accuracy) and
  `scripts/real-voice-check.ts <dir>` (whole meeting → post-meeting speaker analysis; prints who said each line vs. who Mera says).
  Findings from these runs become unit tests with the recorded numbers (see "turns Sortformer actually returned").

## Not covered automatically (check by hand when touched)

- Real GPU models (WhisperLiveKit, Sortformer `/diarize`, ECAPA) — `services/*`; use `scripts/bench-asr.ts`.
- The LLM identity guess with a real model (the rule-based guess is unit-tested).
- Browser tab-audio capture (needs a human to pick a tab).
- Desktop windows: rendering and clicks (checked by driving the app on Xvfb with XTest; see `docs/ui/desktop-{light,dark}-*.png`), the tray, real devices (`parec`/WASAPI), capture exclusion on Windows/macOS.
