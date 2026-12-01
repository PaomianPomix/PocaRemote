// 虚拟屏驱动（state.driver）的展示语义：状态短词/色、操作进度、下载源与镜像。
// 只做纯函数映射，不发起请求；网络动作由页面经 useConsole().act / PUT /api/settings 完成。
import type { Tone } from "../components/ui";
import { fmtBytesMb } from "./format";
import type {
  DriverInfo,
  DriverOperation,
  DriverOperationKind,
  DriverOperationPhase,
  DriverPackage,
  DriverSourceMode,
} from "./types";

export const DRIVER_SOURCE_OPTIONS: { value: DriverSourceMode; label: string }[] = [
  { value: "auto", label: "自动" },
  { value: "direct", label: "直连" },
  { value: "mirror", label: "镜像" },
];

/** 驱动状态短词：未安装 / 已下载 / 已安装未启用 / 已启用 / 需更新。 */
export function driverStatusLabel(driver: DriverInfo | null | undefined): string {
  if (!driver) return "—";
  if (driver.installed && driver.updateAvailable) return "需更新";
  switch (driver.state) {
    case "not-installed":
      return "未安装";
    case "staged":
      return "已下载";
    case "installed-enabled":
      return "已启用";
    case "installed-disabled":
      return "已安装未启用";
    default:
      return "—";
  }
}

export function driverStatusTone(driver: DriverInfo | null | undefined): Tone {
  if (!driver) return "idle";
  if (driver.operation?.phase === "failed") return "danger";
  if (driver.operation && driverOperationActive(driver.operation)) return "busy";
  if (driver.installed && driver.updateAvailable) return "warn";
  switch (driver.state) {
    case "not-installed":
      return "idle";
    case "staged":
      return "busy";
    case "installed-disabled":
      return "warn";
    case "installed-enabled":
      return driver.ready ? "ok" : "warn";
    default:
      return "idle";
  }
}

export function driverOperationActive(
  operation: DriverOperation | null | undefined,
): boolean {
  return (
    operation?.phase === "running" || operation?.phase === "waiting-elevation"
  );
}

export function driverOperationKindLabel(
  kind: DriverOperationKind | null | undefined,
): string {
  switch (kind) {
    case "download":
      return "下载";
    case "install":
      return "安装";
    case "enable":
      return "启用";
    case "disable":
      return "禁用";
    default:
      return "操作";
  }
}

export function driverOperationPhaseLabel(
  phase: DriverOperationPhase | null | undefined,
): string | null {
  switch (phase) {
    case "running":
      return "进行中";
    case "waiting-elevation":
      return "等待管理员授权";
    case "succeeded":
      return "已完成";
    case "failed":
      return "失败";
    case "cancelled":
      return "已取消";
    default:
      return null;
  }
}

/** operation.progress 按 0..100 消费；null/NaN 视为未知（不画确定进度）。 */
export function driverProgressPercent(
  operation: DriverOperation | null | undefined,
): number | null {
  const value = operation?.progress;
  if (value == null || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 下载源短词：自动 / 直连 / 镜像（镜像模式返回镜像名）。 */
export function driverSourceLabel(driver: DriverInfo | null | undefined): string {
  if (!driver?.source) return "—";
  if (driver.source.mode === "mirror") {
    return driverMirrorName(driver) ?? "镜像";
  }
  return driver.source.mode === "direct" ? "直连" : "自动";
}

/** 镜像模式下的镜像名：effectiveMirror 优先；自定义前缀显示其 host；否则默认镜像。 */
export function driverMirrorName(
  driver: DriverInfo | null | undefined,
): string | null {
  if (!driver || driver.source?.mode !== "mirror") return null;
  const effective = driver.source.effectiveMirror?.trim();
  if (effective) return effective;
  const custom = driver.source.customMirror?.trim();
  if (custom) {
    try {
      return new URL(custom).host || custom;
    } catch {
      return custom;
    }
  }
  return driver.mirrors?.[0]?.name ?? "镜像";
}

/** 已安装版本：pnputil 的 DriverVersion 形如 "12/24/2024 11.30.4.434"，数据格只显示版本部分。 */
export function driverInstalledVersionLabel(
  value: string | null | undefined,
): string {
  const text = String(value ?? "").trim();
  if (!text) return "—";
  const match = /^(?:.*?)[,\s]+(\d+(?:\.\d+)*)$/.exec(text);
  return match ? match[1] : text;
}

/** 下载包数据块的值：大小；未缓存显示「未下载」。 */
export function driverPackageLabel(
  pkg: DriverPackage | null | undefined,
): string {
  if (!pkg) return "未下载";
  if (pkg.sizeBytes == null) return "已缓存";
  if (pkg.sizeBytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(pkg.sizeBytes / 1024))} KB`;
  }
  return `${fmtBytesMb(pkg.sizeBytes)} MB`;
}

export function driverPackageTone(
  pkg: DriverPackage | null | undefined,
): Tone {
  if (!pkg) return "idle";
  return pkg.verified ? "ok" : "warn";
}

/** 设置页校验自定义镜像前缀：空 = 用默认镜像；非空必须 http/https。 */
export function driverMirrorError(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "http/https 前缀";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "http/https 前缀";
  }
  return null;
}

export function normalizeDriverMirror(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}
