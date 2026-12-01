import type { Level, SessionPath } from "./types";

const CLOCK = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const CLOCK_MIN = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function fmtClock(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : CLOCK.format(d);
}

export function fmtClockMin(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : CLOCK_MIN.format(d);
}

export function nowIso(): string {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
  return `${local}${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

export function fmtMbps(kbps: number | null | undefined): string {
  if (kbps == null || Number.isNaN(kbps)) return "—";
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)}`;
  return `${Math.round(kbps)}`;
}

export function fmtMbpsUnit(kbps: number | null | undefined): string {
  if (kbps == null) return "";
  return kbps >= 1000 ? "Mbps" : "kbps";
}

export function fmtLatency(ms: number | null | undefined): string {
  if (ms == null || Number.isNaN(ms)) return "—";
  return ms < 10 ? ms.toFixed(1) : String(Math.round(ms));
}

export function fmtFps(fps: number | null | undefined): string {
  return fps == null ? "—" : String(Math.round(fps));
}

export function fmtBytesMb(bytes: number | null | undefined): string {
  if (bytes == null) return "—";
  return (bytes / 1024 / 1024).toFixed(1);
}

export function fmtDuration(totalSec: number | null | undefined): string {
  if (totalSec == null || totalSec < 0 || Number.isNaN(totalSec)) return "—";
  const s = Math.floor(totalSec % 60);
  const m = Math.floor((totalSec / 60) % 60);
  const h = Math.floor(totalSec / 3600);
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

export function remainingSec(iso: string | null | undefined, now = Date.now()): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((t - now) / 1000));
}

export function elapsedSec(iso: string | null | undefined, now = Date.now()): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((now - t) / 1000));
}

export function fmtAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const sec = elapsedSec(iso);
  if (sec == null) return "—";
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  return `${Math.floor(sec / 3600)} 小时前`;
}

export function shortId(id: string | null | undefined): string {
  if (!id) return "—";
  return id.length > 12 ? `${id.slice(0, 10)}…` : id;
}

export function pathLabel(path: SessionPath): string {
  switch (path) {
    case "lan":
      return "局域网";
    case "p2p-direct":
      return "直连";
    case "relay":
      return "中继";
    default:
      return "—";
  }
}

export function levelLabel(level: Level): string {
  return level === "error" ? "错误" : level === "warn" ? "警告" : "信息";
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
