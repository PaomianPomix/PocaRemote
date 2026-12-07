import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ActionName,
  ActionResult,
  ConnectionSource,
  ConsoleState,
  LogEntry,
} from "./types";
import { createDemoStore, DEMO_DRIVER_STATES, type DemoDriverState, type DemoMode, type DemoStore } from "./demo";

function readDemoMode(): DemoMode | null {
  const fromSearch = new URLSearchParams(window.location.search).get("demo");
  const hash = window.location.hash;
  const qIndex = hash.indexOf("?");
  const fromHash =
    qIndex >= 0 ? new URLSearchParams(hash.slice(qIndex + 1)).get("demo") : null;
  const raw = fromSearch ?? fromHash;
  if (!raw) return null;
  if (raw === "online" || raw === "session") return raw;
  return "idle";
}

/** 仅演示模式：?demo=...&driver=staged 可固定驱动卡状态，便于视觉评审截图。 */
function readDemoDriver(): DemoDriverState | null {
  const read = (search: URLSearchParams) => search.get("driver");
  const fromSearch = read(new URLSearchParams(window.location.search));
  const hash = window.location.hash;
  const qIndex = hash.indexOf("?");
  const fromHash =
    qIndex >= 0 ? read(new URLSearchParams(hash.slice(qIndex + 1))) : null;
  const raw = fromSearch ?? fromHash;
  if (!raw) return null;
  return (DEMO_DRIVER_STATES as string[]).includes(raw)
    ? (raw as DemoDriverState)
    : null;
}

/** 仅演示模式：?demo=...&secure=1 强制显示「安全桌面」全局提示条，便于视觉验收。 */
function readDemoSecure(): boolean | null {
  const read = (search: URLSearchParams) => search.get("secure");
  const fromSearch = read(new URLSearchParams(window.location.search));
  const hash = window.location.hash;
  const qIndex = hash.indexOf("?");
  const fromHash =
    qIndex >= 0 ? read(new URLSearchParams(hash.slice(qIndex + 1))) : null;
  const raw = fromSearch ?? fromHash;
  if (!raw) return null;
  return raw === "1" || raw === "true";
}

interface ConsoleContextValue {
  state: ConsoleState | null;
  source: ConnectionSource;
  demo: boolean;
  pending: ActionName | null;
  act: (name: ActionName, body?: unknown) => Promise<ActionResult>;
  refresh: () => void;
  loadLogs: (source: string, lines?: number) => Promise<LogEntry[]>;
  demoStore: DemoStore | null;
}

const ConsoleContext = createContext<ConsoleContextValue | null>(null);

/** 兼容旧版本/第三方 daemon 的时间字段（t 或 ts）。 */
function normalizeState(raw: ConsoleState): ConsoleState {
  const rawHistory = (raw.session?.metricsHistory ?? []) as unknown as Array<
    Record<string, unknown>
  >;
  if (rawHistory.length === 0) return raw;
  return {
    ...raw,
    session: {
      ...raw.session,
      metricsHistory: rawHistory.map((point) => ({
        t: String(point.t ?? point.ts ?? ""),
        bitrateKbps:
          typeof point.bitrateKbps === "number" ? point.bitrateKbps : null,
        rttMs: typeof point.rttMs === "number" ? point.rttMs : null,
      })),
    },
  };
}

export function ConsoleProvider({ children }: { children: React.ReactNode }) {
  const [demoMode] = useState<DemoMode | null>(() => readDemoMode());
  const demoRef = useRef<DemoStore | null>(
    demoMode
      ? createDemoStore(demoMode, {
          driver: readDemoDriver() ?? undefined,
          secureDesktop: readDemoSecure() ?? undefined,
        })
      : null,
  );
  const [state, setState] = useState<ConsoleState | null>(() =>
    demoRef.current ? demoRef.current.getState() : null,
  );
  const [source, setSource] = useState<ConnectionSource>(
    demoRef.current ? "demo" : "offline",
  );
  const [pending, setPending] = useState<ActionName | null>(null);
  const refreshRef = useRef<() => void>(() => {});

  useEffect(() => {
    const store = demoRef.current;
    if (store) {
      const id = window.setInterval(() => {
        store.tick();
        setState(store.getState());
      }, 1000);
      return () => window.clearInterval(id);
    }

    let cancelled = false;
    let timer = 0;

    const poll = async () => {
      try {
        const res = await fetch("/api/state", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as ConsoleState;
        if (cancelled) return;
        setState(normalizeState(json));
        setSource("live");
      } catch {
        if (!cancelled) setSource("offline");
      } finally {
        if (!cancelled) timer = window.setTimeout(poll, 1000);
      }
    };

    refreshRef.current = () => {
      window.clearTimeout(timer);
      void poll();
    };
    void poll();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const act = useCallback(
    async (name: ActionName, body?: unknown): Promise<ActionResult> => {
      const store = demoRef.current;
      setPending(name);
      try {
        if (store) {
          const result = await store.act(name, body);
          setState(store.getState());
          return result;
        }
        const res = await fetch(`/api/${name}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: body === undefined ? "{}" : JSON.stringify(body),
        });
        const json = (await res.json().catch(() => ({}))) as ActionResult;
        if (!res.ok) {
          return {
            error: json.error ?? {
              code: `http_${res.status}`,
              message: "请求未被接受",
            },
          };
        }
        refreshRef.current();
        return { ok: true, ...json };
      } catch {
        return { error: { code: "unreachable", message: "控制台未连接" } };
      } finally {
        setPending(null);
      }
    },
    [],
  );

  const loadLogs = useCallback(async (sourceId: string, lines = 200) => {
    const store = demoRef.current;
    if (store) return store.getLogs(sourceId);
    try {
      const res = await fetch(
        `/api/logs?source=${encodeURIComponent(sourceId)}&lines=${lines}`,
        { cache: "no-store" },
      );
      if (!res.ok) return [];
      const json = (await res.json()) as { lines?: LogEntry[] };
      return json.lines ?? [];
    } catch {
      return [];
    }
  }, []);

  /** 演示模式立即取一次本地状态；真实模式立即重拉 /api/state。 */
  const refresh = useCallback(() => {
    const store = demoRef.current;
    if (store) {
      setState(store.getState());
      return;
    }
    refreshRef.current();
  }, []);

  const value = useMemo<ConsoleContextValue>(
    () => ({
      state,
      source,
      demo: demoRef.current !== null,
      pending,
      act,
      refresh,
      loadLogs,
      demoStore: demoRef.current,
    }),
    [state, source, pending, act, refresh, loadLogs],
  );

  return (
    <ConsoleContext.Provider value={value}>{children}</ConsoleContext.Provider>
  );
}

export function useConsole(): ConsoleContextValue {
  const ctx = useContext(ConsoleContext);
  if (!ctx) throw new Error("useConsole must be used inside ConsoleProvider");
  return ctx;
}

/** 每秒重渲染，用于倒计时/耗时等派生显示。 */
export function useTick(intervalMs = 1000): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return tick;
}
