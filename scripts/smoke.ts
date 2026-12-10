/**
 * End-to-end smoke test against a running Ravenote server using the mock ASR / mock voiceprint / mock LLM
 * providers (no API keys needed). Synthesizes distinct "voices" so the voiceprint pipeline is exercised.
 *
 *   CORVO_DEV_LOGIN=1 npm run start        # in one terminal (dev login returns the email code)
 *   npm run smoke                          # BASE=http://localhost:8787 by default
 */
import WebSocket from "ws";
import { MOCK_SCRIPT } from "../apps/server/src/asr/mock";

const BASE = process.env.BASE ?? "http://localhost:8787";
let cookie = "";
const log = (...a: unknown[]) => console.log("•", ...a);
function assert(c: unknown, msg: string): asserts c {
  if (!c) {
    console.error("✗", msg);
    process.exit(1);
  }
}

async function api<T = any>(method: string, path: string, body?: unknown, raw = false): Promise<T> {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = r.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${await r.text()}`);
  return (raw ? Buffer.from(await r.arrayBuffer()) : r.headers.get("content-type")?.includes("json") ? r.json() : r.text()) as T;
}

/** A synthetic voice: harmonic source at f0, shaped by formants, with syllable-rate amplitude modulation. */
function voice(seconds: number, f0: number, formants: number[], seed = 1): Int16Array {
  const sr = 16000;
  const n = Math.floor(seconds * sr);
  const out = new Int16Array(n);
  const harmonics = Math.floor(7000 / f0);
  const amps = Array.from({ length: harmonics }, (_, k) => formants.reduce((s, F) => s + Math.exp(-(((k + 1) * f0 - F) ** 2) / (2 * 180 ** 2)), 0.02));
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = f0 * (1 + 0.03 * Math.sin(2 * Math.PI * 5 * t + seed));
    phase += (2 * Math.PI * f) / sr;
    let s = 0;
    for (let k = 0; k < harmonics; k++) s += amps[k] * Math.sin((k + 1) * phase);
    const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.7 * t + seed);
    out[i] = Math.max(-32767, Math.min(32767, (s / 3) * env * 9000));
  }
  return out;
}
const VOICES: Record<string, [number, number[]]> = { "1": [118, [700, 1200, 2600]], "2": [215, [350, 2200, 3000]], "3": [160, [500, 900, 2400]] };
const b64 = (a: Int16Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64");

async function main() {
  const email = `smoke+${Date.now()}@corvo.test`;
  const start = await api("POST", "/api/auth/email/start", { email });
  assert(start.devCode, "server must run with CORVO_DEV_LOGIN=1 for the smoke test");
  const me = await api("POST", "/api/auth/email/verify", { email, code: start.devCode });
  log("signed in", me.user.email, "role", me.workspace.role, "asr", me.capabilities.asr);

  // Onboarding: language/theme → voiceprint (3 read-aloud passages) → default agent → done
  await api("PATCH", "/api/me", { locale: "zh-TW", theme: "dark" });
  const passages = await api("GET", "/api/voiceprints/passages");
  assert(passages["zh-TW"].length === 3, "3 enrollment passages");
  const [f0, fm] = VOICES["1"];
  const enroll = await api("POST", "/api/voiceprints/enroll", { consent: true, sampleRate: 16000, samples: [1, 2, 3].map((s) => b64(voice(6, f0, fm, s))) });
  log("voiceprint", enroll.voiceprint.provider, `${enroll.voiceprint.dims}-d`, `${enroll.voiceprint.sampleSeconds}s`);
  const agents = await api("GET", "/api/agents");
  assert(agents.length >= 3, "built-in agents");
  await api("PATCH", "/api/me", { onboarded: true, defaultAgentId: agents.find((a: any) => a.key === "sales").id });

  // Project + knowledge
  const project = await api("POST", "/api/projects", { name: "Pilot customers", objective: "Land 3 paid pilots this quarter" });
  await api("POST", `/api/projects/${project.id}/files`, { name: "pricing.md", mime: "text/markdown", text: "# Pilot\nTwo-week pilot, up to 10 seats, no bot joins calls." });
  await api("POST", "/api/vocabulary", { term: "Ravenote" });

  // Live translation on, mock everything
  await api("PATCH", "/api/settings/workspace", { translation: "llm", liveCards: true, speakerMinSeconds: 3 });
  const meeting = await api("POST", "/api/meetings", {
    objective: "確認對方是否願意試點；了解他們目前每週花多少時間整理會議",
    projectId: project.id,
    translateTo: "en",
    captureSource: "mic",
    speakerRoles: [{ role: "client", name: "Speaker 2" }],
  });
  log("meeting", meeting.id);

  // Stream synthetic audio following the mock script timeline, in 100 ms frames, faster than realtime.
  const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/ws/meetings/${meeting.id}`, { headers: { cookie } });
  const events: any[] = [];
  ws.on("message", (d) => events.push(JSON.parse(d.toString())));
  await new Promise((r) => ws.once("open", r));
  ws.send(JSON.stringify({ type: "start" }));
  await new Promise((r) => setTimeout(r, 200));
  let t = 300;
  const timeline: Int16Array[] = [new Int16Array(300 * 16)];
  for (const line of MOCK_SCRIPT) {
    const [lf0, lfm] = VOICES[line.speaker];
    timeline.push(voice(line.ms / 1000, lf0, lfm, line.ms));
    timeline.push(new Int16Array(400 * 16));
    t += line.ms + 400;
  }
  timeline.push(new Int16Array(2000 * 16));
  const all = new Int16Array(timeline.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of timeline) all.set(a, o), (o += a.length);
  for (let i = 0; i < all.length; i += 1600) {
    ws.send(Buffer.from(all.buffer, i * 2, Math.min(1600, all.length - i) * 2));
    if (i % 16000 === 0) await new Promise((r) => setTimeout(r, 15));
  }
  await new Promise((r) => setTimeout(r, 1500));
  ws.send(JSON.stringify({ type: "stop" }));
  await new Promise((r) => ws.once("close", r));

  const finals = events.filter((e) => e.type === "segment" && e.segment.isFinal);
  const speakers = events.filter((e) => e.type === "speakers").pop()?.speakers ?? [];
  const translations = events.filter((e) => e.type === "translation");
  const cards = events.filter((e) => e.type === "card");
  const phases = events.filter((e) => e.type === "phase").map((e) => e.phase);
  log(`segments ${finals.length}, translations ${translations.length}, cards ${cards.length}, phases ${phases.join("→")}`);
  log("speaker map", speakers.map((s: any) => `${s.speakerLabel}=${s.displayName}(${s.source}${s.score ? ` ${s.score.toFixed(2)}` : ""})`).join(", ") || "(none)");
  assert(finals.length === MOCK_SCRIPT.length, `all ${MOCK_SCRIPT.length} lines transcribed`);
  assert(translations.length > 0, "live translation produced");
  assert(cards.length > 0, "guidance cards produced");
  assert(speakers.some((s: any) => s.speakerLabel === "1" && s.isSelf), "owner recognised by voiceprint as speaker 1");

  // Correct a label (meeting-scoped)
  await api("POST", `/api/meetings/${meeting.id}/speakers`, { speakerLabel: "3", name: "Alex (Legal)", role: "client" });

  // Report is generated automatically on stop
  let rep: any;
  for (let i = 0; i < 40; i++) {
    rep = await api("GET", `/api/meetings/${meeting.id}/report`);
    if (rep.status === "ready" || rep.status === "failed") break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert(rep.status === "ready", `report ready (${rep.status} ${rep.error ?? ""})`);
  log("report v" + rep.version.version, "| goals", rep.review.goals.length, "| follow-ups", rep.followups.length, "| speakers", rep.stats.map((s: any) => `${s.name} ${Math.round(s.share * 100)}%`).join(", "));
  const regen = await api("POST", `/api/meetings/${meeting.id}/report`, { focus: "pilot success metrics" });
  for (let i = 0; i < 40 && regen.status !== "ready"; i++) {
    const r2 = await api("GET", `/api/meetings/${meeting.id}/report`);
    if (r2.versions.length >= 2 && r2.status === "ready") break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const after = await api("GET", `/api/meetings/${meeting.id}/report`);
  assert(after.versions.length >= 2, "regenerated report keeps version history");
  if (after.followups[0]) await api("PATCH", `/api/followups/${after.followups[0].id}`, { done: true });

  const md = await api<string>("GET", `/api/meetings/${meeting.id}/export.md`);
  const docx = await api<Buffer>("GET", `/api/meetings/${meeting.id}/export.docx`, undefined, true);
  assert(md.includes("#") && docx.subarray(0, 2).toString() === "PK", "exports (md + docx)");
  log("export md", md.length, "chars; docx", docx.length, "bytes");

  const share = await api("POST", `/api/meetings/${meeting.id}/shares`, { sections: ["summary", "followups"] });
  const pub = await (await fetch(`${BASE}/api/public/shares/${share.token}`)).json();
  assert(pub.summary && !pub.review, "share link exposes only chosen sections");
  await api("DELETE", `/api/shares/${share.id}`);
  assert((await fetch(`${BASE}/api/public/shares/${share.token}`)).status === 404, "revoked share link is gone");

  const tok = await api("POST", "/api/mcp/tokens", { name: "smoke" });
  const mcp = async (method: string, params: unknown = {}) =>
    (await (await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as any;
  assert((await mcp("initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name === "corvo", "MCP initialize");
  const tr = await mcp("tools/call", { name: "get_transcript", arguments: { meeting_id: meeting.id } });
  assert(tr.result.content[0].text.includes("Alex (Legal)"), "MCP transcript reflects the corrected label");
  log("MCP tools", (await mcp("tools/list")).result.tools.map((x: any) => x.name).join(", "));

  const usage = await api("GET", "/api/usage");
  log("usage", JSON.stringify(usage));
  console.log("\n✓ smoke test passed");
}

main().catch((e) => {
  console.error("✗", e);
  process.exit(1);
});
