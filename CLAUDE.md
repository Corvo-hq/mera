# Working on Mera

- **Tests are part of every change.** Read `docs/TESTING.md` first. Add or update tests in the same change;
  each test must protect real behaviour or a real bug (no coverage-only, tautological or snapshot-only tests).
  Fix bugs by writing the failing regression test first.
- Run `npm run typecheck && npm test` before committing; run `npm run test:e2e` when UI flows change.
- UI strings live in `apps/web/scripts/locales.py` (zh-TW and en); regenerate with `python3 scripts/locales.py`
  from `apps/web`. The parity test fails if a language is missing a key.
- The owner may be in a live meeting on the running services (`mera`, `mera-speech`, `mera-voiceprint`).
  Do not restart them, rebuild `apps/web/dist`, or touch `~/.local/share/mera` without the owner's go;
  test on another port with a copy of the data (`MERA_DATA_DIR`, `MERA_WEB_DIST`, `PORT`).
