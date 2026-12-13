/** Google as a sign-in and Calendar provider: whose OAuth client, and where Google is. */
import { env } from "../config";
import { getProviderConfig, isConfigured } from "./registry";

/**
 * Where Google is. MERA_GOOGLE_BASE_URL points every endpoint at one stand-in server (tests);
 * otherwise Google's own.
 */
export function googleEndpoints() {
  const base = env("GOOGLE_BASE_URL")?.replace(/\/$/, "");
  return base
    ? { auth: `${base}/o/oauth2/v2/auth`, token: `${base}/token`, revoke: `${base}/revoke`, issuers: [base], calendar: `${base}/calendar/v3`, meet: `${base}/v2` }
    : {
        auth: "https://accounts.google.com/o/oauth2/v2/auth",
        token: "https://oauth2.googleapis.com/token",
        revoke: "https://oauth2.googleapis.com/revoke",
        issuers: ["https://accounts.google.com", "accounts.google.com"],
        calendar: "https://www.googleapis.com/calendar/v3",
        meet: "https://meet.googleapis.com/v2",
      };
}

/**
 * The OAuth client: the deployment's own (MERA_GOOGLE_CLIENT_ID / _SECRET, set once on the server;
 * nobody else sees or sets it), else the one a workspace entered in its settings (self-hosted).
 */
export function googleClientConfig(workspaceId: string | null): { clientId: string; clientSecret: string; managed: boolean } | null {
  const id = env("GOOGLE_CLIENT_ID")?.trim();
  const secret = env("GOOGLE_CLIENT_SECRET")?.trim();
  if (id && secret) return { clientId: id, clientSecret: secret, managed: true };
  if (!workspaceId || !isConfigured(workspaceId, "google")) return null;
  const c = getProviderConfig(workspaceId, "google")!;
  return { clientId: c.clientId, clientSecret: c.clientSecret, managed: false };
}

/** The server set Google up itself: no client ID for anyone to enter. */
export const googleManaged = () => googleClientConfig(null)?.managed === true;
export const googleAvailable = (workspaceId: string | null) => googleClientConfig(workspaceId) !== null;

