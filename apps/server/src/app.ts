import Fastify from "fastify";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { config } from "./config";
import { authFromToken, HttpError, SESSION_COOKIE } from "./auth";
import { EnrollGuide } from "./realtime/enroll-guide";
import { loadMeeting } from "./dto";
import { seed } from "./seed";
import { accountRoutes } from "./routes/account";
import { contentRoutes } from "./routes/content";
import { settingsRoutes } from "./routes/settings";
import { googleRoutes } from "./routes/google";
import { mcpRoutes } from "./mcp";
import { speakerRoutes } from "./routes/speakers";
import { deviceRoutes } from "./routes/devices";
import { LiveMeeting } from "./realtime/session";

export async function buildApp(opts: { logger?: boolean } = {}) {
  seed();
  const app = Fastify({
    logger: opts.logger === false ? false : { level: process.env.LOG_LEVEL ?? "info", transport: undefined },
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: true,
  });
  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 4 * 1024 * 1024 } });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code });
    if (err.validation) return reply.code(400).send({ error: err.message, code: "invalid_body" });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    app.log.error(err);
    return reply.code(500).send({ error: err.message || "Internal error" });
  });

  app.get("/api/health", async () => ({ ok: true, name: "mera", version: "0.1.0" }));

  await app.register(accountRoutes);
  await app.register(contentRoutes);
  await app.register(settingsRoutes);
  await app.register(googleRoutes);
  await app.register(mcpRoutes);
  await app.register(speakerRoutes);
  await app.register(deviceRoutes);

  // Realtime meeting socket
  app.register(async (r) => {
    r.get<{ Params: { id: string } }>("/ws/meetings/:id", { websocket: true }, (socket, req) => {
      try {
        const a = authFromToken(req.cookies?.[SESSION_COOKIE]);
        if (!a) {
          socket.send(JSON.stringify({ type: "error", message: "Not signed in", fatal: true }));
          return socket.close(4401, "unauthenticated");
        }
        const meeting = loadMeeting(req.params.id, a, "edit");
        if (meeting.status === "ended") {
          socket.send(JSON.stringify({ type: "error", message: "This meeting has ended", fatal: true }));
          return socket.close(4409, "ended");
        }
        new LiveMeeting(socket, meeting, a, { info: (m) => req.log.info(m), warn: (m) => req.log.warn(m) });
      } catch (e) {
        socket.send(JSON.stringify({ type: "error", message: (e as Error).message, fatal: true }));
        socket.close(4400, "error");
      }
    });
  });

  // Voiceprint enrollment reading guide
  app.register(async (r) => {
    r.get<{ Querystring: { language?: string } }>("/ws/enroll", { websocket: true }, (socket, req) => {
      const a = authFromToken(req.cookies?.[SESSION_COOKIE]);
      if (!a) {
        socket.send(JSON.stringify({ type: "error", message: "Not signed in" }));
        return socket.close(4401, "unauthenticated");
      }
      const language = req.query.language === "en" ? "en" : "zh-TW";
      new EnrollGuide(socket, a, language, { warn: (m) => req.log.warn(m) });
    });
  });

  // Production: serve the built web app (SPA fallback)
  if (existsSync(config.webDist)) {
    // wildcard: look files up per request, so a rebuild of the web app (new hashed names) is served
    // without restarting; a missing file falls through to the handler below
    await app.register(fastifyStatic, { root: config.webDist, wildcard: true });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.url.startsWith("/ws/") || req.url === "/mcp") return reply.code(404).send({ error: "Not found" });
      return reply.sendFile("index.html");
    });
  }
  return app;
}
