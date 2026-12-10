# Vendor API reference (server-side Node.js / `ws`)

Researched 2026-12-10 from the official docs (llms.txt / .md / OpenAPI / AsyncAPI sources).
Our audio is PCM16 LE, 16 kHz, mono, raw. Anything I could not confirm in the docs is marked **UNVERIFIED**.

---

## 1. Soniox real-time STT (WebSocket)

Docs: https://docs.soniox.com/api-reference/stt/websocket-api.mdx and https://docs.soniox.com/authentication/websocket-authentication.mdx

**URL:** `wss://stt-rt.soniox.com/transcribe-websocket`
Regional (data residency) hosts exist, for example `api.eu.soniox.com` for REST. See https://docs.soniox.com/data-residency.

**Auth (changed):** send the key **with the connection**:
- Server (`ws`): header `Authorization: Bearer <SONIOX_API_KEY>`
- Browser: subprotocols `["soniox-api-key", <tempKey>]`
- `api_key` in the start message is **deprecated**. From **2027-01-15**, a connection that sends the key only there is refused. Do not send both header and protocol auth (that returns a 400 error frame).
- A bad key does **not** fail the handshake. `open` fires, then an error JSON frame arrives and the server closes the socket.

**Models (as of today):** `stt-rt-v6` is the only active real-time model. `stt-rt-v5` is deprecated and is removed 2026-12-15 (it then routes to v6). `stt-rt-v4` is an alias of v5. `stt-rt-v3` was removed 2026-02-28. There is no documented `latest` alias, so use `stt-rt-v6`.

**Start message** (first text frame):
```json
{
  "model": "stt-rt-v6",
  "audio_format": "pcm_s16le",
  "sample_rate": 16000,
  "num_channels": 1,
  "language_hints": ["zh", "en"],
  "language_hints_strict": false,
  "enable_speaker_diarization": true,
  "enable_language_identification": true,
  "enable_endpoint_detection": false,
  "context": {
    "general": [{ "key": "domain", "value": "..." }, { "key": "topic", "value": "..." }],
    "text": "free-form background text",
    "terms": ["Term1", "Term2"],
    "translation_terms": [{ "source": "Mr. Smith", "target": "..." }]
  },
  "translation": { "type": "one_way", "target_language": "en" },
  "client_reference_id": "optional-string<=256",
  "idle_timeout_ms": 20000,
  "enable_reconnect": false
}
```
- Two-way translation: `"translation": {"type":"two_way","language_a":"en","language_b":"zh"}`.
- `num_channels` and `sample_rate` are required for raw PCM. Other raw formats: `pcm_s8/16/24/32{le,be}`, `pcm_u*`, `pcm_f32/f64`. `"auto"` detects container formats.
- Context limit: **8,000 tokens** (about 10k chars). Going over returns `invalid_request`.
- Optional: `max_endpoint_delay_ms` (500–3000), `endpoint_sensitivity` (-1..1), `endpoint_latency_adjustment_level` (0..3), `enable_agent_text_input` (v6 only).
- Chinese language code: `zh`. **UNVERIFIED:** whether output can be forced to Traditional script. The docs list only `zh`.

**Audio:** binary frames, at most 2,097,144 bytes per message. One stream can carry up to 300 min of audio.

**Control messages (text frames):**
- `{"type":"keepalive"}`: send during silence. The idle timeout defaults to 20 s. Before the start message, send one at least every 40 s.
- `{"type":"finalize"}`: forces finalization. The response includes a `{"text":"<fin>","is_final":true}` token.
- `{"type":"ping","id":7}` gets `{"type":"pong","id":7}`.
- With endpoint detection on, a final `"<end>"` token marks an utterance end.

**Response shape:**
```json
{
  "tokens": [
    { "text": "Hello", "start_ms": 600, "end_ms": 760, "confidence": 0.97,
      "is_final": true, "speaker": "1", "language": "en",
      "translation_status": "original" }
  ],
  "final_audio_proc_ms": 760,
  "total_audio_proc_ms": 880
}
```
- `text` is a sub-word piece. Concatenate the pieces, because they carry their own leading spaces.
- `is_final=false` tokens are provisional. Each response re-sends the current non-final tail, so replace it rather than appending it.
- `speaker` is a **string** ("1", "2", ...).
- `language` is the language of `token.text`.
- `translation_status` is one of: `"none"` (not translated), `"original"` (spoken text that is being translated), or `"translation"` (translated text). Translated tokens also carry `source_language`.
- **Translated tokens have no `start_ms`/`end_ms`.** They follow their source tokens in sequence, and the mapping is not 1-to-1.
- `seq` is present only when `enable_reconnect` is set.

**End of stream:** send an **empty text frame** (`ws.send("")`). An empty *binary* frame does NOT end the stream. Keep reading until `{"tokens":[],..., "finished": true}`, after which the server closes the connection.

**Error frame:** `{"tokens":[],"error_code":503,"error_type":"service_unavailable","error_message":"...","more_info":"...","request_id":"..."}`. The connection closes after it. Branch on `error_type` (for example `unauthenticated` (401), `organization_balance_exhausted` (402), `permission_denied` (403), `invalid_request` / `model_not_available` (400)).

**REST / key test:** `GET https://api.soniox.com/v1/models` with header `Authorization: Bearer <key>`. Without a key it returns 401 (confirmed with an unauthenticated curl). The response is `{"models":[{"id","aliased_model_id","languages":[{code,name}],"transcription_mode":"real_time"|"async","one_way_translation","two_way_translation","two_way_translation_pairs","translation_targets","supports_language_hints_strict","supports_max_endpoint_delay","supports_endpoint_sensitivity",...}]}`. This is a cheap key check and also lists the valid model IDs.

---

## 2. Deepgram live streaming (Nova-3)

Docs: https://developers.deepgram.com/reference/speech-to-text/listen-streaming.md (AsyncAPI), https://developers.deepgram.com/docs/close-stream.md

**URL:** `wss://api.deepgram.com/v1/listen?<query>`
**Auth:** header `Authorization: Token <API_KEY>`. Browser alternative: subprotocols `["token", <key>]`. Temporary JWTs use `Bearer` (see https://developers.deepgram.com/reference/auth/tokens/grant.md).

**Query params for our audio:**
```
model=nova-3&encoding=linear16&sample_rate=16000&channels=1
&interim_results=true&smart_format=true&punctuate=true
&diarize_model=latest          # see note below
&language=multi&language_hint=zh&language_hint=en   # or language=zh-TW (monolingual)
&keyterm=Foo&keyterm=Bar%20Baz
&endpointing=300&utterance_end_ms=1000&vad_events=true
```
- **`diarize=true` is deprecated.** Use `diarize_model=latest` or `v1`. `v2` is rejected on streaming. Setting both `diarize` and `diarize_model` is rejected. `diarize=true` still works and routes to v1.
- **Multilingual code-switching:** `language=multi` (Nova-3, 55 languages). The multi list includes `zh`/`zh-CN`/`zh-Hans` (Mandarin Simplified) and `zh-HK` (Cantonese), **but not `zh-TW`/`zh-Hant`**. Mandarin Traditional (`zh-TW`, `zh-Hant`) exists only as a **monolingual** Nova-3 language. `language_hint` (repeatable) works only with `language=multi`. An invalid hint returns HTTP 400 at the handshake.
- **`keyterm`:** Nova-3 / Flux only. Repeat the param for each term. Commas or `:weight` are silently treated as one literal term. The limit is 500 tokens total. Mid-stream update: `{"type":"Configure","keyterms":[...]}` gets `ConfigureSuccess` or `ConfigureFailure`.
- Default `endpointing` is 10 ms.

**Server messages** (JSON, discriminated by `type`):
```json
{ "type": "Results", "channel_index": [0,1], "start": 12.3, "duration": 1.8,
  "is_final": true, "speech_final": false, "from_finalize": false,
  "channel": { "alternatives": [ {
      "transcript": "hello there", "confidence": 0.98,
      "languages": ["en"], "languages_hinted": ["zh","en"],
      "words": [ { "word": "hello", "punctuated_word": "Hello", "start": 12.31, "end": 12.6,
                   "confidence": 0.99, "speaker": 0, "language": "en" } ] } ] },
  "metadata": { "request_id": "...", "model_info": {"name","version","arch"}, "model_uuid": "..." } }
```
- `start`/`duration` are in **seconds** (floats). Word `start`/`end` are in seconds.
- `speaker` is an **integer** starting at 0, present on words only when diarization is on. Word `language` and alternative `languages` are present only with `language=multi`.
- `is_final=true` means the text for this audio span is finalized. `speech_final=true` means an endpoint was detected (end of utterance). Usual pattern: accumulate `is_final` segments and flush on `speech_final` or `UtteranceEnd`.
- Other messages: `Metadata` (`request_id`, `sha256`, `created`, `duration`, `channels`), `UtteranceEnd` (`channel`, `last_word_end`), `SpeechStarted` (`channel`, `timestamp`; needs `vad_events=true`), `Error` (`variant`, `description`, `message`). Fatal failures close the socket with no `Error` message, so check the close code and reason.

**Client control (text frames):** `{"type":"KeepAlive"}`, `{"type":"Finalize"}`, `{"type":"CloseStream"}`.
- **Keepalive:** the hosted API closes the connection after about 12 s with no client frame (`NET-0001`). It also closes after about 30 s with no audio and no KeepAlive. Send KeepAlive every 3–5 s during pauses. It must be a text frame.

**End of stream:** send `{"type":"CloseStream"}`. The server flushes the remaining results, sends a final `Metadata` message, and closes the connection.

**Key test:** `GET https://api.deepgram.com/v1/projects` with `Authorization: Token <key>`. Response: `{"projects":[{"project_id","name"}]}`.

**Translation:** none in `/v1/listen` (it has no translation params).

---

## 3. Speechmatics real-time

Docs: https://docs.speechmatics.com/api-ref/realtime-transcription-websocket.md, https://docs.speechmatics.com/get-started/authentication.md

**URL (the docs' current default):** `wss://global.rt.speechmatics.com/v2/` (auto-routed to the nearest region). Regional pins: `wss://eu.rt.speechmatics.com/v2`, `us.rt...`, `au.rt...`.
**`eu2.rt.speechmatics.com` is not in the current endpoint table.** EU2/US2 appear only as enterprise *batch* hosts (`eu2.asr.api.speechmatics.com`). Treat `eu2.rt` as **UNVERIFIED/legacy**.

**Auth:** header `Authorization: Bearer <API_KEY>` (server). Browser: `?jwt=<temporary key>`. Temp key: `POST https://mp.speechmatics.com/v1/jwts?type=rt` with body `{"ttl":60}` and the API key as Bearer. The docs show the `type=batch` example; that `type=rt` works the same way is from the docs text. Handshake errors: 401 for a bad key, 400 for a malformed request.

**StartRecognition** (first text frame):
```json
{
  "message": "StartRecognition",
  "audio_format": { "type": "raw", "encoding": "pcm_s16le", "sample_rate": 16000 },
  "transcription_config": {
    "language": "cmn_en",
    "model": "enhanced",
    "output_locale": "cmn-Hant",
    "diarization": "speaker",
    "speaker_diarization_config": { "max_speakers": 6, "prefer_current_speaker": false, "speaker_sensitivity": 0.5 },
    "enable_partials": true,
    "max_delay": 2,
    "max_delay_mode": "flexible",
    "additional_vocab": ["Soniox", { "content": "gnocchi", "sounds_like": ["nyohki"] }],
    "conversation_config": { "end_of_utterance_silence_trigger": 0.5 }
  },
  "translation_config": { "target_languages": ["en"], "enable_partials": true }
}
```
- Encodings: `pcm_s16le`, `pcm_f32le`, `mulaw`. Raw audio has no channels field, so mono is implied.
- `model` options: `standard` (default), `enhanced`, `melia-1` (multilingual), `oak-1` (medical multilingual). `operating_point` is deprecated.
- Language packs: `cmn` (Mandarin; `output_locale` `cmn-Hans` (default) or `cmn-Hant`), `cmn_en` (Mandarin+English bilingual), `en`, and others. `melia-1`/`oak-1` require `language:"multi"` plus `language_hints`, and they do **not** support translation, bilingual packs, `GetSpeakers`, or `end_of_utterance_silence_trigger`.
- `additional_vocab`: up to 20,000 items, which can add up to 15 s to session startup.
- `diarization`: `none` | `speaker` | `channel` | `channel_and_speaker`.
- `speaker_diarization_config.speakers: [{label, speaker_identifiers:[...]}]` lets you pre-label known speakers (up to 50 identifiers). Get identifiers from `GetSpeakers`, which returns `SpeakersResult`.

**Server flow:** `RecognitionStarted` (`id`, `language_pack_info`), then `AudioAdded {seq_no}` for each binary chunk, then `AddPartialTranscript` / `AddTranscript`, and finally `EndOfTranscript`. `Info`, `Warning`, and `Error` messages have `{type, reason, code?, seq_no?}`.

**AddTranscript / AddPartialTranscript:**
```json
{ "message": "AddTranscript", "format": "2.9",
  "metadata": { "start_time": 1.2, "end_time": 2.4, "transcript": "Hello world." },
  "results": [ { "type": "word", "start_time": 1.2, "end_time": 1.5, "is_eos": false,
                 "attaches_to": "none",
                 "alternatives": [ { "content": "Hello", "confidence": 0.98,
                                     "language": "en", "speaker": "S1" } ] } ] }
```
- Times are in seconds (float). `type` is `word` | `punctuation` | `entity`. Punctuation uses `attaches_to: "previous"`.
- Speaker labels: `"S1"`, `"S2"`, and so on, or `"UU"` when the speaker is unknown.
- Partials can be revised; finals (`AddTranscript`) are not. Partial `confidence` is meaningless.
- Translation messages: `AddPartialTranslation` / `AddTranslation` with `{language, results:[{content, start_time, end_time, speaker}]}`. **UNVERIFIED:** the exact nesting. The reference lists `content`, `start_time`, `end_time`, and `speaker` as fields.
- `EndOfUtterance` is sent when `end_of_utterance_silence_trigger` > 0, or on `ForceEndOfUtterance`.

**End:** `{"message":"EndOfStream","last_seq_no": <count of binary chunks sent>}`. Wait for `EndOfTranscript`, then close.
**Flow control:** watch `ws.bufferedAmount`. The server reads only as fast as its buffer allows.
**Key test:** `GET https://eu1.asr.api.speechmatics.com/v2/jobs/` with the Bearer key (batch jobs list; the example in the docs). Management API endpoints are also listed under `/api-ref/management/*`.

---

## 4. pyannoteAI (REST)

Docs: https://docs.pyannote.ai/llms.txt and OpenAPI https://docs.pyannote.ai/openapi.json

**Base:** `https://api.pyannote.ai`. **Auth:** `Authorization: Bearer <API_KEY>`.
**Rate limits:** 100 req/min for submitting jobs, creating streams, and media endpoints. 300 req/min for get/list jobs. Limits are per team and per endpoint, in a 60 s window.

**Key test:** `GET /v1/test` returns `{"status": string, "message": string}`.

**Media upload (temporary storage):**
1. `POST /v1/media/input` with body `{"url":"media://<key>"}`. The key must match `[a-zA-Z0-9\-_./]+`, with a 255-char max. The response is `{"url":"<presigned https PUT URL>"}`.
2. `PUT <presigned url>` with the raw file bytes. **UNVERIFIED:** required Content-Type. Use `application/octet-stream`.
3. Use `media://<key>` as `url` in jobs. It is readable for at least 24 h. `DELETE /v1/media` deletes it immediately. Uploads must be files (WAV etc.), not raw PCM. **UNVERIFIED:** raw headerless PCM acceptance. Wrap the audio in a WAV header.

**Voiceprint:** `POST /v1/voiceprint` with `{"url":"media://...","model":"precision-2"|"precision-3","webhook"?:"https://...","webhookStatusOnly"?:false}`.
- The response is `{"jobId","status"}`. The job output is `{"voiceprint":"<base64 string>","warning"?,"error"?}`.
- Requirements: one speaker only, **at most 30 s** of audio, one voiceprint per person.
- **pyannote stores no voiceprint DB**, and job output is deleted after 24 h, so store the voiceprint string yourself. The `voiceprint` string is at most 20,000 chars.

**Identify:** `POST /v1/identify`:
```json
{ "url": "media://meeting.wav",
  "voiceprints": [ { "label": "Alice", "voiceprint": "<base64>" } ],
  "matching": { "threshold": 50, "exclusive": true },
  "model": "precision-2", "numSpeakers": 3, "minSpeakers": 1, "maxSpeakers": 6,
  "turnLevelConfidence": false, "exclusive": false, "confidence": false, "webhook": "https://..." }
```
- `voiceprints`: 1–50 items. Labels must be unique and must not start with `SPEAKER_` (case-insensitive). Max label length is 100.
- `matching.threshold`: 0–100, default 0 (always match). `matching.exclusive` defaults to true, which stops two speakers from mapping to one voiceprint.

**Job polling:** `GET /v1/jobs/{jobId}` returns `{jobId, status, createdAt, updatedAt, output}`.
- `status` is one of `pending|created|running|succeeded|failed|canceled`.
- Output is kept for 24 h. Webhooks are the alternative (see the webhooks docs for signature verification). List jobs: `GET /v2/jobs`.

**Identify output:**
```json
{ "diarization": [ { "speaker": "SPEAKER_00", "start": 3.005, "end": 5.945 } ],
  "identification": [ { "speaker": "Alice", "start": 3.005, "end": 5.945,
                        "diarizationSpeaker": "SPEAKER_00", "match": "Alice" },
                      { "speaker": "SPEAKER_01", "start": 6.3, "end": 9.5,
                        "diarizationSpeaker": "SPEAKER_01", "match": null } ],
  "voiceprints": [ { "speaker": "SPEAKER_00", "match": "Alice", "confidence": { "Alice": 86 } } ],
  "exclusiveDiarization": [], "warning": "..." }
```
Times are in seconds. Confidence is on a 0–100 scale.

**Live:** `POST /v1/live` creates a stream and `GET /v1/live/{id}` gets its status. The WebSocket spec is at https://docs.pyannote.ai/asyncapi.yaml (Live-1 model). The docs describe live identification as diarization-only and call identification a "pre-recorded" feature. **UNVERIFIED:** voiceprint matching on live streams.

---

## 5. DeepL translate

Docs: https://developers.deepl.com/api-reference/openapi.json

- **Hosts:** Pro `https://api.deepl.com`, Free `https://api-free.deepl.com`. Free-plan keys end in `:fx`, so you can choose the host from the key suffix. **UNVERIFIED:** the `:fx` suffix is not stated in the pages I read, but it is widely used by the official client libraries.
- **Auth:** header `Authorization: DeepL-Auth-Key <key>`. The `auth_key` query or body auth is deprecated and being removed (Nov 2025 notice). GET `/translate` is deprecated, so use POST.
- **Endpoint:** `POST /v2/translate` with `Content-Type: application/json`:
```json
{ "text": ["你好", "Hello"], "target_lang": "EN-US", "source_lang": "ZH",
  "context": "optional, not billed", "model_type": "latency_optimized",
  "formality": "prefer_less", "split_sentences": "1", "preserve_formatting": false,
  "glossary_id": "...", "show_billed_characters": true }
```
  - `text` is an **array** and is required. The request is limited to 128 KiB.
  - `target_lang` is required. Traditional Chinese: `ZH-HANT`. Simplified: `ZH-HANS` (`ZH` is accepted as the base). English: `EN-US` or `EN-GB`; `EN` alone is deprecated as a target.
  - `source_lang` takes base codes only (`ZH`, `EN`), not variants. Omit it to auto-detect.
  - `model_type` values: `quality_optimized` | `prefer_quality_optimized` | `latency_optimized`.
- **Response:** `{"translations":[{"detected_source_language":"ZH","text":"...","billed_characters"?:n,"model_type_used"?:"..."}]}`. Entries are in the same order as the input.
- **Errors:** 429 or 5xx means retry with backoff. **456 means quota exhausted (do not retry).** 403 means a bad key. Log the `X-Trace-ID` header.
- **Key test:** `GET /v2/usage` returns `{"character_count","character_limit"}`. A missing header returns 403 with a JSON `message`.
- **Language list:** `GET /v3/languages?product=translate_text` (v2/languages is deprecated).
- DeepL now also has a **Voice WebSocket API** (speech transcription and translation, `voice.asyncapi.yaml`). I did not research it.

---

## 6. Google Calendar + Meet REST v2

### Calendar `events.list`
`GET https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=<RFC3339>&timeMax=<RFC3339>&singleEvents=true&orderBy=startTime&maxResults=50`
- `orderBy=startTime` **requires** `singleEvents=true`. `maxResults` defaults to 250, with a max of 2500. Use `pageToken`/`nextPageToken` to page.
- Scope: `https://www.googleapis.com/auth/calendar.readonly`. Narrower alternatives: `calendar.events.readonly` or `calendar.events.owned.readonly`.
- Meet info on each event:
  - `hangoutLink` (read-only, e.g. `https://meet.google.com/abc-mnop-xyz`)
  - `conferenceData.conferenceSolution.key.type == "hangoutsMeet"`
  - `conferenceData.conferenceId` (the meeting code for Meet)
  - `conferenceData.entryPoints[]` with `{entryPointType: "video"|"phone"|"sip"|"more", uri, label, meetingCode, pin, accessCode, passcode, password}`
- To get the meeting code, use the video entry point's `meetingCode`, or parse it from `hangoutLink`.

### Meet REST API v2 (base `https://meet.googleapis.com/v2`)
- **Scope:** `https://www.googleapis.com/auth/meetings.space.readonly`, or `meetings.space.created`, which only covers spaces your app created. **UNVERIFIED:** sensitivity classification for OAuth verification.
- **Resolve a meeting code to a space:** `GET /v2/spaces/{meetingCode}`. The `name` param accepts `spaces/{space}` or `spaces/{meetingCode}`. The response includes `name: "spaces/<id>"`. Google says not to persist meeting codes, because a code can become dissociated from its space.
- **Find the conference record:** `GET /v2/conferenceRecords?filter=space.meeting_code = "abc-mnop-xyz"`. URL-encode the filter.
  - Other filters: `space.name = "spaces/NAME"`, `start_time>="2024-01-01T00:00:00.000Z" AND start_time<="..."`, `end_time IS NULL` (ongoing).
  - `pageSize` defaults to 25, with a max of 100. Results are ordered by `startTime` descending.
  - **Caveat:** `list` returns **only conferences where the caller is the meeting organizer**. Participants can still `GET /v2/conferenceRecords/{id}` if they know the ID. One space (meeting code) can have multiple conference records, one per call instance, so pick by start/end time.
- **ConferenceRecord:** `{name:"conferenceRecords/{id}", startTime, endTime (unset while ongoing), expireTime, space:"spaces/{id}"}`. **Records are deleted 30 days after the conference ends.**
- **Participants:** `GET /v2/conferenceRecords/{id}/participants?pageSize=250`.
  - `pageSize` defaults to 100, with a max of 250. Results are ordered by join time, descending.
  - Filter fields: `earliest_start_time` and `latest_end_time` (for example `latest_end_time IS NULL` for participants still in the call).
  - The response is `{participants[], nextPageToken, totalSize?}`. `totalSize` is returned only with a field mask.
- **Participant:** `{name, earliestStartTime, latestEndTime, <one of> signedinUser{user:"users/{id}", displayName} | anonymousUser{displayName} | phoneUser{displayName (partially redacted number)}}`.
  - For robot or room accounts, `signedinUser.displayName` is the device name.
  - `users/{id}` is described as interoperable with the People API and Admin SDK.
  - Per-session join and leave times are under `/participants/{p}/participantSessions`.
