import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { MeDTO } from "@ravenote/shared";
import { api, ApiError } from "./api";
import { setLocale } from "../i18n";
import { applyTheme } from "./theme";

interface AuthState {
  me: MeDTO | null;
  loading: boolean;
  refresh: () => Promise<MeDTO | null>;
  setMe: (me: MeDTO | null) => void;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState>(null as unknown as AuthState);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<MeDTO | null>(null);
  const [loading, setLoading] = useState(true);

  const setMe = useCallback((m: MeDTO | null) => {
    setMeState(m);
    if (m) {
      setLocale(m.user.locale);
      applyTheme(m.user.theme);
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const m = await api.get<MeDTO>("/api/me");
      setMe(m);
      return m;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMeState(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [setMe]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    await api.post("/api/auth/logout").catch(() => {});
    setMeState(null);
  }, []);

  return <Ctx.Provider value={{ me, loading, refresh, setMe, logout }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
/** Use inside the authenticated shell only. */
export const useMe = () => {
  const { me } = useContext(Ctx);
  if (!me) throw new Error("useMe outside authenticated area");
  return me;
};
