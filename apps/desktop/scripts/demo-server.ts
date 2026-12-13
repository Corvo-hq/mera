/**
 * A throwaway Mera server with demo data, for looking at the desktop app (screenshots, trying a
 * page). Never touches the running Mera: its own port and a temporary data folder, removed on exit.
 * Mock speech and AI, so no GPU or key. Signs a desktop in and writes its config:
 *
 *   npx tsx apps/desktop/scripts/demo-server.ts /tmp/desktop.json [light|dark]
 *   MERA_DESKTOP_CONFIG=/tmp/desktop.json MERA_OPEN=meeting:<id> target/debug/mera   (or projects, project:<id>)
 *
 * Prints one line of JSON (base, meeting ids) when ready, then runs until stopped (SIGTERM / SIGINT
 * remove its data). The desktop's end-to-end tests start it too.
 */
import { writeFileSync } from "node:fs";
import { startServer, waitFor } from "../../server/test/support/harness";
import { b64, concat, silence, speak, VOICES } from "../../server/test/support/voices";
import { MOCK_SCRIPT } from "../../server/src/asr/mock";

const [configPath, theme] = process.argv.slice(2);
if (!configPath) throw new Error("usage: demo-server.ts <desktop.json> [light|dark]");

const srv = await startServer("desktop-demo");
const me = await srv.login("yuankai@example.com");
await me.patch("/api/me", { onboarded: true, name: "Yuankai" });
await me.patch("/api/settings/workspace", { asr: "mock", voiceprint: "mock", llm: "mock", liveCards: true, postMeetingAnalysis: true, audioRetention: "7d", speakerThreshold: 0.9 });
// my own voice (A), so the analysis names me; B and C stay unknown
await me.post("/api/voiceprints/enroll", { consent: true, samples: [b64(speak(VOICES.A, 4000, 1)), b64(speak(VOICES.A, 4000, 2))] });

const project = (await me.post("/api/projects", { name: "試點計畫", objective: "確認兩週試點的範圍、時程與預算" })).body;
const voice: Record<string, keyof typeof VOICES> = { "1": "A", "2": "B", "3": "C" };
const audio = () => concat([silence(300), ...MOCK_SCRIPT.flatMap((l, i) => [speak(VOICES[voice[l.speaker]], l.ms, i + 3), silence(400)]), silence(1500)]);

const meetings: Record<string, string> = {};
for (const [key, title, objective, withProject] of [
  ["pilot", "試點計畫啟動會議", "確認試點範圍\n談定時程與預算", true],
  ["client", "客戶訪談", "了解客戶的會議量與疑慮", false],
] as const) {
  const m = (await me.post("/api/meetings", { title, objective, projectId: withProject ? project.id : null })).body;
  const run = await me.runMeeting(m.id, audio());
  if (run.fatal) throw new Error(JSON.stringify(run.fatal));
  await me.post(`/api/meetings/${m.id}/report`, {});
  await waitFor(async () => (await me.get(`/api/meetings/${m.id}/report`)).body.status === "ready", 60_000);
  await waitFor(async () => !(await me.get(`/api/meetings/${m.id}/speakers/analysis`)).body.running, 60_000);
  meetings[key] = m.id;
}
await me.post("/api/meetings", { title: "下週產品週會", objective: "排定 Q1 優先順序" });

// people: Ann is a friend, Bob asked you, you asked Carol; Dan is there to be added
const people: Record<string, Awaited<ReturnType<typeof srv.login>>> = {};
for (const [email, name, username] of [
  ["ann@example.com", "Ann Chen", "ann"],
  ["bob@example.com", "Bob Lin", "bob"],
  ["carol@example.com", "Carol Wu", "carol"],
  ["dan@example.com", "Dan Ho", "dan"],
] as const) {
  people[username] = await srv.login(email);
  await people[username].patch("/api/me", { onboarded: true, name, username });
}
const myName = (await me.get("/api/me")).body.user.username;
await me.post("/api/friends", { username: "ann" });
await people.ann.post("/api/friends", { username: myName });
await people.bob.post("/api/friends", { username: myName });
await me.post("/api/friends", { username: "carol" });

// a desktop signed in by pairing
const start = (await (await fetch(`${srv.base}/api/devices/pair/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "demo" }) })).json()) as any;
await me.post("/api/devices/pair/approve", { code: start.userCode, approve: true });
const poll = (await (await fetch(`${srv.base}/api/devices/pair/poll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceCode: start.deviceCode }) })).json()) as any;
writeFileSync(configPath, JSON.stringify({ server: srv.base, token: poll.token, userName: "Yuankai", ...(theme && theme !== "system" ? { theme } : {}) }));

console.log(JSON.stringify({ base: srv.base, project: project.id, meetings }));
const stop = async () => {
  await srv.close();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
setInterval(() => {}, 1 << 30);
