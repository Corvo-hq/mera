import type { FastifyInstance } from "fastify";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { auth, HttpError, issueSession, requireAuth } from "../auth";
import { config } from "../config";
import { newToken, sha256 } from "../crypto";
import { db } from "../db";
import { body } from "./util";

/**
 * Desktop app sign-in (device authorization, like signing a TV in): the app asks for a pairing,
 * shows the short user code and opens /pair?code=… in the browser; the signed-in user approves it
 * there; the app's polling then receives a session token of its own. The app never sees the user's
 * browser cookie, and the session shows up (and can be signed out) under "Active sessions".
 */
const PAIR_MINUTES = 10;
const POLL_SECONDS = 2;
// no 0/O, 1/I/L: the code is read off one screen and typed or checked on another
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function newUserCode(): string {
  const c = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}
/** what people type: any case, with or without the dash or spaces */
export function normalizeUserCode(input: string): string {
  const c = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

function pairingByCode(code: string) {
  return db().get(
    "SELECT id, user_code, device_name, status, expires_at > datetime('now') AS live FROM device_pairings WHERE user_code = ?",
    normalizeUserCode(code),
  );
}

export async function deviceRoutes(app: FastifyInstance) {
  app.post("/api/devices/pair/start", async (req) => {
    const { name } = body(z.object({ name: z.string().trim().min(1).max(80) }), req.body);
    db().run("DELETE FROM device_pairings WHERE expires_at < datetime('now', '-1 day')");
    const deviceCode = newToken(32);
    let userCode = newUserCode();
    while (db().get("SELECT 1 FROM device_pairings WHERE user_code = ?", userCode)) userCode = newUserCode();
    db().run(
      "INSERT INTO device_pairings (id, user_code, device_name, expires_at) VALUES (?, ?, ?, datetime('now', ?))",
      sha256(deviceCode),
      userCode,
      name,
      `+${PAIR_MINUTES} minutes`,
    );
    return { deviceCode, userCode, verifyUrl: `${config.publicUrl}/pair?code=${userCode}`, expiresIn: PAIR_MINUTES * 60, interval: POLL_SECONDS };
  });

  /** the app polls; 202 while waiting, 200 with the token once, 410 when denied/expired/used */
  app.post("/api/devices/pair/poll", async (req, reply) => {
    const { deviceCode } = body(z.object({ deviceCode: z.string().min(20) }), req.body);
    const p = db().get("SELECT id, status, user_id, device_name, expires_at > datetime('now') AS live FROM device_pairings WHERE id = ?", sha256(deviceCode));
    if (!p) throw new HttpError(404, "Unknown pairing", "unknown_pairing");
    if (p.status === "pending" && p.live) return reply.code(202).send({ status: "pending" });
    if (p.status !== "approved" || !p.live) return reply.code(410).send({ status: p.status === "pending" ? "expired" : p.status === "approved" ? "expired" : p.status });
    // hand the token out exactly once
    const claimed = db().run("UPDATE device_pairings SET status = 'used' WHERE id = ? AND status = 'approved'", p.id);
    if (!claimed.changes) return reply.code(410).send({ status: "used" });
    const token = issueSession(p.user_id, `Mera Desktop (${p.device_name})`, req.ip);
    const user = db().get("SELECT id, name, email FROM users WHERE id = ?", p.user_id)!;
    return { status: "approved", token, user: { id: user.id, name: user.name, email: user.email } };
  });

  app.register(async (r) => {
    r.addHook("preHandler", requireAuth);

    r.get<{ Querystring: { code?: string } }>("/api/devices/pair", async (req) => {
      const p = pairingByCode(req.query.code ?? "");
      if (!p || !p.live || p.status !== "pending") throw new HttpError(404, "This code is not valid or has expired", "pair_not_found");
      return { userCode: p.user_code, deviceName: p.device_name };
    });

    r.post("/api/devices/pair/approve", async (req) => {
      const a = auth(req);
      const { code, approve } = body(z.object({ code: z.string().min(4), approve: z.boolean() }), req.body);
      const p = pairingByCode(code);
      if (!p || !p.live || p.status !== "pending") throw new HttpError(404, "This code is not valid or has expired", "pair_not_found");
      db().run("UPDATE device_pairings SET status = ?, user_id = ? WHERE id = ? AND status = 'pending'", approve ? "approved" : "denied", a.user.id, p.id);
      return { ok: true, status: approve ? "approved" : "denied" };
    });
  });
}
