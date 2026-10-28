import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  ApiError,
  accessTokenRemaining,
  apiSend,
  logoutRequest,
  onSessionEnded,
  onTokenRefreshed,
  refreshSession,
  setSession,
} from "../lib/api";
import type { TokenResponse, User } from "../lib/types";

type AuthState =
  | { status: "loading"; user: null }
  | { status: "signed-out"; user: null; reason?: string }
  | { status: "signed-in"; user: User }
  // The session could not be checked because the server is unreachable. Nothing is cleared.
  | { status: "unreachable"; user: null; message: string };

interface AuthContextValue {
  state: AuthState;
  user: User | null;
  isAdmin: boolean;
  login: (username: string, password: string) => Promise<User>;
  startSession: (response: TokenResponse) => void;
  logout: () => Promise<void>;
  retryRestore: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const CHANNEL = "fa-auth";

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [state, setState] = useState<AuthState>({ status: "loading", user: null });
  const channel = useRef<BroadcastChannel | null>(null);

  const signOutLocally = useCallback(
    (reason?: string) => {
      setSession(null);
      queryClient.clear();
      setState({ status: "signed-out", user: null, reason });
    },
    [queryClient],
  );

  // Signing out in one tab signs out the others.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(CHANNEL);
    bc.onmessage = (event) => {
      if (event.data === "logout") signOutLocally("You signed out in another tab.");
    };
    channel.current = bc;
    return () => bc.close();
  }, [signOutLocally]);

  useEffect(() => {
    onSessionEnded((reason) => signOutLocally(reason));
    onTokenRefreshed((response) => setState({ status: "signed-in", user: response.user }));
    return () => {
      onSessionEnded(null);
      onTokenRefreshed(null);
    };
  }, [signOutLocally]);

  // Restore the session on load: the refresh cookie (if any) yields a new access token.
  useEffect(() => {
    if (state.status !== "loading") return;
    let cancelled = false;
    refreshSession()
      .then((response) => !cancelled && setState({ status: "signed-in", user: response.user }))
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) setState({ status: "signed-out", user: null });
        else
          setState({
            status: "unreachable",
            user: null,
            message: err instanceof ApiError ? err.message : "Cannot reach the server.",
          });
      });
    return () => {
      cancelled = true;
    };
  }, [state.status]);

  // Renew the access token shortly before it expires, so requests never wait on a refresh.
  useEffect(() => {
    if (state.status !== "signed-in") return;
    const delay = Math.max(accessTokenRemaining() - 60_000, 5_000);
    const id = window.setTimeout(() => {
      refreshSession().catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401) signOutLocally("Your session has ended. Please sign in again.");
      });
    }, delay);
    return () => window.clearTimeout(id);
  }, [state, signOutLocally]);

  const startSession = useCallback((response: TokenResponse) => {
    setSession(response);
    setState({ status: "signed-in", user: response.user });
  }, []);

  const login = useCallback(
    async (username: string, password: string) => {
      const response = await apiSend<TokenResponse>("POST", "/auth/login", { username, password });
      queryClient.clear();
      startSession(response);
      return response.user;
    },
    [queryClient, startSession],
  );

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } catch {
      /* the local session is cleared regardless */
    }
    channel.current?.postMessage("logout");
    signOutLocally();
    // The next person to sign in starts on their own home page, not on the last page viewed.
    navigate("/", { replace: true });
  }, [signOutLocally, navigate]);

  const retryRestore = useCallback(() => setState({ status: "loading", user: null }), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      user: state.user,
      isAdmin: state.user?.role === "admin",
      login,
      startSession,
      logout,
      retryRestore,
    }),
    [state, login, startSession, logout, retryRestore],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}
