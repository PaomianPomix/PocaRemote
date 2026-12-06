// 服务管理页共用小组件：对话框、两段式确认按钮、行内错误、三态文案与时间格式化。
// 表格统一用 index.css 的 .tbl（行首 data-tone 状态条、末列右对齐）；空态是一条虚线。
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Xmark } from "iconoir-react";
import type { CapabilityKind, CapabilityState } from "../../lib/types";
import { Button, IconButton, Tag } from "../../components/ui";

/* ---------- 行内错误 ---------- */

export function InlineError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="inline-err" role="alert">
      <span className="dot danger" aria-hidden="true" />
      <span className="min-w-0">{message}</span>
    </div>
  );
}

/* ---------- 两段式确认按钮（行内操作；4s 未确认自动复位） ---------- */

export function TwoStepButton({
  label,
  confirmLabel,
  onConfirm,
  disabled = false,
  tone = "default",
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  tone?: "default" | "danger";
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef(0);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onClick = () => {
    if (!armed) {
      setArmed(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setArmed(false), 4000);
      return;
    }
    window.clearTimeout(timer.current);
    setArmed(false);
    onConfirm();
  };

  return (
    <Button
      size="sm"
      variant={armed ? (tone === "danger" ? "danger" : "primary") : "ghost"}
      className={!armed && tone === "danger" ? "text-danger" : ""}
      disabled={disabled}
      onClick={onClick}
    >
      {armed ? confirmLabel : label}
    </Button>
  );
}

/* ---------- 对话框 ---------- */

export function Dialog({
  title,
  children,
  footer,
  onClose,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/25 p-6 backdrop-blur-[1px]"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="rise-in flex w-full max-w-md flex-col overflow-hidden rounded-panel bg-card shadow-overlay ring-1 ring-hairline"
      >
        <div className="flex items-center justify-between border-b border-hairline px-5 py-3">
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          <IconButton label="关闭" icon={<Xmark className="size-4" />} onClick={onClose} />
        </div>
        <div className="flex flex-col gap-3 px-5 py-4">{children}</div>
        {footer ? (
          <div className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* ---------- 原生 select（保持轻量，不引入新依赖） ---------- */

export function SmallSelect({
  value,
  onChange,
  options,
  disabled = false,
  ariaLabel,
  className = "",
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      className={`h-7 rounded-control border border-hairline bg-subtle px-2 text-[12px] text-body transition-colors focus:border-water-4 focus:bg-card focus:outline-none disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/* ---------- 状态/分类/三态文案 ---------- */

export const CAP_KIND_LABEL: Record<CapabilityKind, string> = {
  user: "用户",
  group: "分组",
  device: "设备",
};

export const CAP_KIND_OPTIONS: { value: CapabilityKind; label: string }[] = [
  { value: "user", label: "用户" },
  { value: "group", label: "用户组" },
  { value: "device", label: "设备" },
];

export const CAP_CATEGORY_LABEL: Record<string, string> = {
  capture: "采集",
  input: "输入",
  data: "数据",
  power: "电源",
  resource: "资源",
};

export const CAP_CATEGORY_ORDER = ["capture", "input", "data", "power", "resource"] as const;

/** 三态覆盖的按钮短词；`default` 层即清除该层覆盖。 */
export const CAP_STATE_LABEL: Record<CapabilityState, string> = {
  default: "继承",
  allow: "允许",
  deny: "拒绝",
};

export function RoleTag({ role }: { role: "admin" | "member" }) {
  return role === "admin" ? <Tag tone="busy">管理员</Tag> : <span className="text-body">成员</span>;
}

/* ---------- 表格空态：只留一条虚线 ---------- */

export function TableEmptyRow({ colSpan }: { colSpan: number }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-0 py-4">
        <div className="empty" />
      </td>
    </tr>
  );
}

/* ---------- 时间 ---------- */

const DATE_TIME_MIN = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function fmtUnix(seconds: number | null | undefined, short = false): string {
  if (seconds == null || seconds <= 0) return "—";
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return "—";
  return short ? DATE_TIME_MIN.format(date) : date.toLocaleString("zh-CN", { hour12: false });
}

/** 登记/创建日期：YYYY-MM-DD（等宽数字用 .num 对齐）。 */
export function fmtDate(seconds: number | null | undefined): string {
  if (seconds == null || seconds <= 0) return "—";
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 审计时间：MM-DD HH:mm:ss。 */
export function fmtUnixClock(seconds: number | null | undefined): string {
  if (seconds == null || seconds <= 0) return "—";
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return "—";
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(
    date.getMinutes(),
  )}:${pad2(date.getSeconds())}`;
}

export function fmtUnixAgo(seconds: number | null | undefined): string {
  if (seconds == null || seconds <= 0) return "—";
  const diff = Math.max(0, Math.round(Date.now() / 1000 - seconds));
  if (diff < 60) return `${diff} 秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}
