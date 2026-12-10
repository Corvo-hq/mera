import { buildApp } from "./app";
import { config } from "./config";

const app = await buildApp();
await app.listen({ port: config.port, host: config.host });
app.log.info(`Ravenote server on http://localhost:${config.port} (public URL ${config.publicUrl})`);
