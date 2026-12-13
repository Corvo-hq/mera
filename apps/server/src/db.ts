import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { config } from "./config";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL UNIQUE,
  avatar_url TEXT,
  locale TEXT NOT NULL DEFAULT 'zh-TW',
  theme TEXT NOT NULL DEFAULT 'system',
  timezone TEXT NOT NULL DEFAULT 'Asia/Taipei',
  onboarded_at TEXT,
  default_agent_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS email_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS provider_credentials (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  secrets_enc TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (workspace_id, provider)
);
CREATE TABLE IF NOT EXISTS voiceprints (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  embedding_enc TEXT,
  dims INTEGER NOT NULL DEFAULT 0,
  pyannote_enc TEXT,
  sample_seconds REAL NOT NULL DEFAULT 0,
  consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS friends (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, friend_id)
);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  card_types_json TEXT NOT NULL DEFAULT '[]',
  builtin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  summary TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS knowledge_files (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  meeting_id TEXT REFERENCES meetings(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT 'text/plain',
  text TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  objective TEXT NOT NULL DEFAULT '',
  agent_id TEXT,
  language TEXT NOT NULL DEFAULT 'auto',
  translate_to TEXT,
  capture_source TEXT NOT NULL DEFAULT 'tab+mic',
  status TEXT NOT NULL DEFAULT 'draft',
  started_at TEXT,
  ended_at TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  meet_url TEXT,
  google_event_id TEXT,
  attendees_json TEXT NOT NULL DEFAULT '[]',
  speaker_roles_json TEXT NOT NULL DEFAULT '[]',
  participants_json TEXT NOT NULL DEFAULT '[]',
  report_status TEXT NOT NULL DEFAULT 'none',
  report_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS segments (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  speaker_label TEXT,
  text TEXT NOT NULL,
  lang TEXT,
  translation TEXT,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS segments_meeting ON segments(meeting_id, seq);
CREATE TABLE IF NOT EXISTS speaker_map (
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  speaker_label TEXT NOT NULL,
  user_id TEXT,
  display_name TEXT NOT NULL,
  role TEXT,
  source TEXT NOT NULL,
  score REAL,
  PRIMARY KEY (meeting_id, speaker_label)
);
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  trigger_segment_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS report_versions (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  focus TEXT,
  model TEXT NOT NULL DEFAULT '',
  summary_json TEXT,
  review_json TEXT,
  is_current INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS followups (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  report_version_id TEXT,
  text TEXT NOT NULL,
  owner TEXT,
  due TEXT,
  done INTEGER NOT NULL DEFAULT 0,
  segment_ids_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  sections_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS vocabulary (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS usage_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  meeting_id TEXT,
  kind TEXT NOT NULL,
  amount REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS google_tokens (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  tokens_enc TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  user_id TEXT,
  workspace_id TEXT,
  created_at INTEGER NOT NULL,
  code_verifier TEXT,
  nonce TEXT,
  next TEXT
);
`;

export type Row = Record<string, any>;

export class Db {
  readonly raw: DatabaseSync;
  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.raw.exec(SCHEMA);
    this.migrate();
  }

  /** Additive, idempotent migrations for databases created by earlier versions. */
  private migrate() {
    const cols = (t: string) => new Set(this.all<{ name: string }>(`PRAGMA table_info(${t})`).map((c) => c.name));
    const add = (t: string, col: string, def: string) => {
      if (!cols(t).has(col)) this.raw.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${def}`);
    };
    add("users", "job_title", "TEXT NOT NULL DEFAULT ''");
    // Google sign-in: PKCE, the OpenID nonce, and where to go back to
    add("oauth_states", "code_verifier", "TEXT");
    add("oauth_states", "nonce", "TEXT");
    add("oauth_states", "next", "TEXT");
    add("users", "referral_source", "TEXT");
    add("users", "prefs_json", "TEXT NOT NULL DEFAULT '{}'");
    add("sessions", "user_agent", "TEXT NOT NULL DEFAULT ''");
    add("sessions", "ip", "TEXT NOT NULL DEFAULT ''");
    add("sessions", "last_seen_at", "TEXT");
    add("share_links", "expires_at", "TEXT");
    add("share_links", "snapshot_json", "TEXT");
    add("meetings", "audio_state", "TEXT NOT NULL DEFAULT 'none'");
    add("meetings", "audio_expires_at", "TEXT");
    add("meetings", "analysis_status", "TEXT NOT NULL DEFAULT 'none'");
    add("meetings", "analysis_error", "TEXT");
    add("speaker_map", "contact_id", "TEXT");
    this.raw.exec(`CREATE TABLE IF NOT EXISTS meeting_speakers (
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      speaker_label TEXT NOT NULL,
      talk_ms INTEGER NOT NULL DEFAULT 0,
      turns INTEGER NOT NULL DEFAULT 0,
      clips_json TEXT NOT NULL DEFAULT '[]',
      embedding_enc TEXT,
      embedder TEXT,
      sample_seconds REAL NOT NULL DEFAULT 0,
      guess_json TEXT,
      PRIMARY KEY (meeting_id, speaker_label)
    )`);
    this.raw.exec(`CREATE TABLE IF NOT EXISTS voice_contacts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    // desktop app sign-in: the app shows a short code, a signed-in browser approves it
    this.raw.exec(`CREATE TABLE IF NOT EXISTS device_pairings (
      id TEXT PRIMARY KEY,
      user_code TEXT NOT NULL UNIQUE,
      device_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    this.raw.exec(`CREATE TABLE IF NOT EXISTS contact_voiceprints (
      id TEXT PRIMARY KEY,
      contact_id TEXT NOT NULL REFERENCES voice_contacts(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      embedding_enc TEXT NOT NULL,
      dims INTEGER NOT NULL,
      sample_seconds REAL NOT NULL DEFAULT 0,
      meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
      consent_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    // v0.1 allowed one voiceprint per person; now several (e.g. one per language)
    const vp = this.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'voiceprints'");
    if (vp && /user_id TEXT NOT NULL UNIQUE/.test(vp.sql)) {
      this.raw.exec("PRAGMA foreign_keys = OFF");
      this.tx(() => {
        this.raw.exec(`CREATE TABLE voiceprints_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          language TEXT NOT NULL DEFAULT 'zh-TW',
          provider TEXT NOT NULL,
          embedding_enc TEXT,
          dims INTEGER NOT NULL DEFAULT 0,
          pyannote_enc TEXT,
          sample_seconds REAL NOT NULL DEFAULT 0,
          consent_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`);
        this.raw.exec(`INSERT INTO voiceprints_v2 (id, user_id, language, provider, embedding_enc, dims, pyannote_enc, sample_seconds, consent_at, created_at)
          SELECT v.id, v.user_id, COALESCE((SELECT locale FROM users u WHERE u.id = v.user_id), 'zh-TW'), v.provider, v.embedding_enc, v.dims, v.pyannote_enc, v.sample_seconds, v.consent_at, v.created_at FROM voiceprints v`);
        this.raw.exec("DROP TABLE voiceprints");
        this.raw.exec("ALTER TABLE voiceprints_v2 RENAME TO voiceprints");
        this.raw.exec("CREATE INDEX IF NOT EXISTS voiceprints_user ON voiceprints(user_id)");
      });
      this.raw.exec("PRAGMA foreign_keys = ON");
    }
    // after the voiceprints rebuild above, which copies only the columns it knows
    add("voiceprints", "source", "TEXT NOT NULL DEFAULT 'enroll'");
    add("voiceprints", "meeting_id", "TEXT");
    // The self-hosted voiceprint provider was renamed "corvo" → "builtin" with the product rename to Mera.
    for (const t of this.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name)) {
      if (cols(t).has("provider")) this.raw.exec(`UPDATE ${t} SET provider = 'builtin' WHERE provider = 'corvo'`);
    }
    // Reports that failed before failure reasons were coded.
    this.raw.exec(`UPDATE meetings SET report_error = CASE WHEN started_at IS NULL THEN 'NO_TRANSCRIPT_NOT_STARTED' ELSE 'NO_TRANSCRIPT_SILENT' END
      WHERE report_status = 'failed' AND (report_error LIKE '沒有逐字稿內容%' OR report_error LIKE 'No transcript to summarize%')`);
    this.raw.exec(`UPDATE workspaces SET settings_json = replace(settings_json, '"voiceprint":"corvo"', '"voiceprint":"builtin"') WHERE settings_json LIKE '%"voiceprint":"corvo"%'`);
  }
  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }
  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }
  run(sql: string, ...params: SQLInputValue[]) {
    return this.raw.prepare(sql).run(...params);
  }
  tx<T>(fn: () => T): T {
    this.raw.exec("BEGIN");
    try {
      const r = fn();
      this.raw.exec("COMMIT");
      return r;
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
  }
}

let _db: Db | null = null;
export function db(): Db {
  if (!_db) _db = new Db(config.dbPath);
  return _db;
}
/** For tests: use an in-memory DB. */
export function setDb(d: Db) {
  _db = d;
}

export const j = {
  parse<T>(s: string | null | undefined, fallback: T): T {
    if (!s) return fallback;
    try {
      return JSON.parse(s) as T;
    } catch {
      return fallback;
    }
  },
  str: (v: unknown) => JSON.stringify(v ?? null),
};
