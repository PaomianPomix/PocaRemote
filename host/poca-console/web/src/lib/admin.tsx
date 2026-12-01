// 服务端管理会话：管理员登录/登出、管理 API 调用（真实 daemon 代理），
// 以及 ?demo= 时的离线演示数据分支。令牌只由 daemon 持有，本层从不接触令牌。
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AdminActiveSession,
  AdminAuditRow,
  AdminCapMatrix,
  AdminDevice,
  AdminGroup,
  AdminRole,
  AdminSessionInfo,
  AdminUser,
  CapabilityKind,
  CapabilityState,
} from "./types";
import { useConsole } from "./store";
import { createDemoAdminStore, type DemoAdminResult, type DemoAdminStore } from "./demo";

/** 统一的管理请求错误：code 来自 daemon 的中文错误映射。 */
export class AdminApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code = "admin_error", status = 0) {
    super(message);
    this.name = "AdminApiError";
    this.code = code;
    this.status = status;
  }
}

export function adminErrorMessage(error: unknown): string {
  if (error instanceof AdminApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "操作失败，请重试";
}

async function requestJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      cache: "no-store",
      headers:
        body === undefined
          ? { accept: "application/json" }
          : { accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new AdminApiError("控制台未连接", "unreachable");
  }
  const json = (await response.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  };
  if (!response.ok) {
    throw new AdminApiError(
      json?.error?.message ?? `请求未被接受（HTTP ${response.status}）`,
      json?.error?.code ?? `http_${response.status}`,
      response.status,
    );
  }
  return json as T;
}

export interface CreateUserInput {
  name: string;
  password: string;
  role: AdminRole;
  group_id: number | null;
}

export interface UpdateUserInput {
  role?: AdminRole;
  group_id?: number | null;
  disabled?: boolean;
  password?: string;
}

export interface AdminApi {
  listUsers(): Promise<AdminUser[]>;
  createUser(input: CreateUserInput): Promise<void>;
  updateUser(id: number, patch: UpdateUserInput): Promise<void>;
  deleteUser(id: number): Promise<void>;
  listGroups(): Promise<AdminGroup[]>;
  createGroup(input: { name: string; parent_id: number | null }): Promise<void>;
  updateGroup(id: number, patch: { name?: string; parent_id?: number | null }): Promise<void>;
  deleteGroup(id: number): Promise<void>;
  listDevices(): Promise<AdminDevice[]>;
  approveDevice(id: number): Promise<void>;
  revokeDevice(id: number): Promise<void>;
  deleteDevice(id: number): Promise<void>;
  capabilities(kind: CapabilityKind, id: number): Promise<AdminCapMatrix>;
  setCapability(
    kind: CapabilityKind,
    id: number,
    capKey: string,
    allow: boolean | null,
  ): Promise<CapabilityState>;
  listAudit(limit: number): Promise<AdminAuditRow[]>;
  listSessions(): Promise<AdminActiveSession[]>;
}

const liveApi: AdminApi = {
  async listUsers() {
    const json = await requestJson<{ users: AdminUser[] }>("GET", "/api/admin/users");
    return json.users ?? [];
  },
  async createUser(input) {
    await requestJson("POST", "/api/admin/users", input);
  },
  async updateUser(id, patch) {
    await requestJson("PATCH", `/api/admin/users/${id}`, patch);
  },
  async deleteUser(id) {
    await requestJson("DELETE", `/api/admin/users/${id}`);
  },
  async listGroups() {
    const json = await requestJson<{ groups: AdminGroup[] }>("GET", "/api/admin/groups");
    return json.groups ?? [];
  },
  async createGroup(input) {
    await requestJson("POST", "/api/admin/groups", input);
  },
  async updateGroup(id, patch) {
    await requestJson("PATCH", `/api/admin/groups/${id}`, patch);
  },
  async deleteGroup(id) {
    await requestJson("DELETE", `/api/admin/groups/${id}`);
  },
  async listDevices() {
    const json = await requestJson<{ devices: AdminDevice[] }>("GET", "/api/admin/devices");
    return json.devices ?? [];
  },
  async approveDevice(id) {
    await requestJson("POST", `/api/admin/devices/${id}/approve`);
  },
  async revokeDevice(id) {
    await requestJson("POST", `/api/admin/devices/${id}/revoke`);
  },
  async deleteDevice(id) {
    await requestJson("DELETE", `/api/admin/devices/${id}`);
  },
  async capabilities(kind, id) {
    const json = await requestJson<{ capabilities: AdminCapMatrix }>(
      "GET",
      `/api/admin/capabilities?kind=${kind}&id=${id}`,
    );
    return json.capabilities;
  },
  async setCapability(kind, id, capKey, allow) {
    const json = await requestJson<{ state: CapabilityState }>(
      "PUT",
      `/api/admin/capabilities/${kind}/${id}/${capKey}`,
      { allow },
    );
    return json.state ?? (allow === null ? "default" : allow ? "allow" : "deny");
  },
  async listAudit(limit) {
    const json = await requestJson<{ audit: AdminAuditRow[] }>(
      "GET",
      `/api/admin/audit?limit=${limit}`,
    );
    return json.audit ?? [];
  },
  async listSessions() {
    const json = await requestJson<{ sessions: AdminActiveSession[] }>(
      "GET",
      "/api/admin/sessions",
    );
    return json.sessions ?? [];
  },
};

function assertDemo(result: DemoAdminResult): void {
  if (!result.ok) throw new AdminApiError(result.error ?? "操作失败", "demo_error");
}

function makeDemoApi(store: DemoAdminStore): AdminApi {
  return {
    async listUsers() {
      return store.listUsers();
    },
    async createUser(input) {
      assertDemo(store.createUser(input));
    },
    async updateUser(id, patch) {
      assertDemo(store.updateUser(id, patch));
    },
    async deleteUser(id) {
      assertDemo(store.deleteUser(id));
    },
    async listGroups() {
      return store.listGroups();
    },
    async createGroup(input) {
      assertDemo(store.createGroup(input));
    },
    async updateGroup(id, patch) {
      assertDemo(store.updateGroup(id, patch));
    },
    async deleteGroup(id) {
      assertDemo(store.deleteGroup(id));
    },
    async listDevices() {
      return store.listDevices();
    },
    async approveDevice(id) {
      assertDemo(store.approveDevice(id));
    },
    async revokeDevice(id) {
      assertDemo(store.revokeDevice(id));
    },
    async deleteDevice(id) {
      assertDemo(store.deleteDevice(id));
    },
    async capabilities(kind, id) {
      const result = store.capabilities(kind, id);
      if (!result.ok || !result.matrix) {
        throw new AdminApiError(result.error ?? "读取能力矩阵失败", "demo_error");
      }
      return result.matrix;
    },
    async setCapability(kind, id, capKey, allow) {
      const result = store.setCapability(kind, id, capKey, allow);
      if (!result.ok || !result.state) {
        throw new AdminApiError(result.error ?? "设置能力失败", "demo_error");
      }
      return result.state;
    },
    async listAudit(limit) {
      return store.listAudit(limit);
    },
    async listSessions() {
      return store.listSessions();
    },
  };
}

function readParam(name: string): string | null {
  const fromSearch = new URLSearchParams(window.location.search).get(name);
  const hash = window.location.hash;
  const qIndex = hash.indexOf("?");
  const fromHash = qIndex >= 0 ? new URLSearchParams(hash.slice(qIndex + 1)).get(name) : null;
  return fromSearch ?? fromHash;
}

interface LoginInput {
  serverUrl: string;
  name: string;
  password: string;
  remember: boolean;
}

interface AdminContextValue {
  session: AdminSessionInfo | null;
  loading: boolean;
  loaded: boolean;
  busy: boolean;
  demo: boolean;
  sessionError: string | null;
  login: (input: LoginInput) => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
  refreshSession: (options?: { retry?: boolean }) => Promise<void>;
  api: AdminApi;
}

const AdminContext = createContext<AdminContextValue | null>(null);

export function AdminProvider({ children }: { children: React.ReactNode }) {
  const { demo } = useConsole();
  const [demoStage] = useState(() => (readParam("admin") === "login" ? "login" : "active"));
  const demoStoreRef = useRef<DemoAdminStore | null>(null);
  if (demo && !demoStoreRef.current) {
    demoStoreRef.current = createDemoAdminStore({ loggedIn: demoStage !== "login" });
  }
  const demoStore = demoStoreRef.current;
  const [session, setSession] = useState<AdminSessionInfo | null>(
    () => demoStore?.getSession() ?? null,
  );
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // 只在用户真正打开服务管理页时才读会话（可能触发 DPAPI 懒恢复 + /api/me 复核）。
  const [loaded, setLoaded] = useState(Boolean(demoStore));
  const [busy, setBusy] = useState(false);

  const api = useMemo<AdminApi>(() => (demoStore ? makeDemoApi(demoStore) : liveApi), [demoStore]);

  const refreshSession = useCallback(
    async (options?: { retry?: boolean }) => {
      if (demoStore) {
        setSession(demoStore.getSession());
        setLoading(false);
        setLoaded(true);
        return;
      }
      setLoading(true);
      try {
        const json = await requestJson<{ admin: AdminSessionInfo }>(
          "GET",
          `/api/admin/session${options?.retry ? "?retry=1" : ""}`,
        );
        setSession(json.admin);
        setSessionError(null);
      } catch (error) {
        setSession(null);
        setSessionError(adminErrorMessage(error));
      } finally {
        setLoading(false);
        setLoaded(true);
      }
    },
    [demoStore],
  );

  const login = useCallback(
    async (input: LoginInput): Promise<{ ok: boolean; error?: string }> => {
      setBusy(true);
      try {
        if (demoStore) {
          const result = demoStore.login({
            name: input.name,
            password: input.password,
            remember: input.remember,
          });
          if (!result.ok) return { ok: false, error: result.error };
          setSession(demoStore.getSession());
          setSessionError(null);
          return { ok: true };
        }
        const json = await requestJson<{ admin: AdminSessionInfo }>("POST", "/api/admin/login", {
          serverUrl: input.serverUrl,
          name: input.name,
          password: input.password,
          remember: input.remember,
        });
        setSession(json.admin);
        setSessionError(null);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: adminErrorMessage(error) };
      } finally {
        setBusy(false);
      }
    },
    [demoStore],
  );

  const logout = useCallback(async () => {
    setBusy(true);
    try {
      if (demoStore) {
        demoStore.logout();
        setSession(demoStore.getSession());
        return;
      }
      const json = await requestJson<{ admin: AdminSessionInfo }>("POST", "/api/admin/logout", {});
      setSession(json.admin);
    } catch (error) {
      setSessionError(adminErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }, [demoStore]);

  const value = useMemo<AdminContextValue>(
    () => ({
      session,
      loading,
      loaded,
      busy,
      demo: Boolean(demoStore),
      sessionError,
      login,
      logout,
      refreshSession,
      api,
    }),
    [session, loading, loaded, busy, demoStore, sessionError, login, logout, refreshSession, api],
  );

  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
}

export function useAdmin(): AdminContextValue {
  const ctx = useContext(AdminContext);
  if (!ctx) throw new Error("useAdmin must be used inside AdminProvider");
  return ctx;
}
