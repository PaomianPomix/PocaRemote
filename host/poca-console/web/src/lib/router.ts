import { useEffect, useState } from "react";

export type RouteId =
  | "overview"
  | "session"
  | "display"
  | "network"
  | "logs"
  | "admin"
  | "settings";

export const ROUTE_TITLES: Record<RouteId, string> = {
  overview: "概览",
  session: "会话",
  display: "显示",
  network: "网络",
  logs: "日志",
  admin: "服务管理",
  settings: "设置",
};

export interface ParsedRoute {
  route: RouteId;
  query: URLSearchParams;
}

const KNOWN: RouteId[] = [
  "overview",
  "session",
  "display",
  "network",
  "logs",
  "admin",
  "settings",
];

export function parseHash(hash: string): ParsedRoute {
  const raw = hash.replace(/^#\/?/, "");
  const [path, search = ""] = raw.split("?");
  const id = (path.split("/")[0] || "overview") as RouteId;
  return {
    route: KNOWN.includes(id) ? id : "overview",
    query: new URLSearchParams(search),
  };
}

export function href(route: RouteId, query?: Record<string, string>): string {
  const q = query ? new URLSearchParams(query).toString() : "";
  return `#/${route}${q ? `?${q}` : ""}`;
}

export function navigate(route: RouteId, query?: Record<string, string>): void {
  window.location.hash = href(route, query);
}

export function useRoute(): ParsedRoute {
  const [parsed, setParsed] = useState<ParsedRoute>(() => parseHash(window.location.hash));

  useEffect(() => {
    const onChange = () => setParsed(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  return parsed;
}
