import { buildApp } from "./app";
import { config } from "./config";
import { db } from "./db";
import { sweepExpiredAudio } from "./voice/meeting-audio";
import { analyzeMeeting } from "./realtime/analysis";

const app = await buildApp();
await app.listen({ port: config.port, host: config.host });
app.log.info(`Mera server on http://localhost:${config.port} (public URL ${config.publicUrl})`);

// Meeting recordings past their retention are deleted hourly (and once at start).
const sweep = () => {
  const n = sweepExpiredAudio();
  if (n) app.log.info(`[audio] deleted ${n} expired meeting recording(s)`);
};
sweep();
setInterval(sweep, 60 * 60_000).unref();

// An analysis cut short by a restart is picked up again.
for (const r of db().all("SELECT id FROM meetings WHERE analysis_status = 'running' AND status = 'ended'")) void analyzeMeeting(r.id);
