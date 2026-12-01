// 服务管理页共用小组件：对话框、两段式确认按钮、表格样式、状态标签。
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Xmark } from "iconoir-react";
import type { CapabilityKind, CapabilityState } from "../../lib/types";
import { Button, IconButton, Tag, TONE, type Tone } from "../../components/ui";

/* ---------- 表格 ---------- */

export const TH_CLASS =
  "whitespace-nowrap border-b border-hairline px-3 py-2 text-left text-[11px] font-medium text-muted";
export const TD_CLASS = "border-b border-hairline/70 px-3 py-2 text-[12px] text-body align-middle";

export function TableEmptyRow({ colSpan }: { colSpan: number }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-3 py-6">
        <div className="w-40 border-t border-dashed border-line2" />
      </td>
    </tr>
  );
}

export function InlineError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="flex items-center gap-2 rounded-control border border-danger/30 bg-danger-bg px-3 py-2 text-[12px] text-danger">
      <span className="size-1.5 shrink-0 rounded-full bg-danger" />
      <span className="min-w-0">{message}</span>
    </div>
  );
}

/* ---------- 两段式确认按钮（避免弹窗太碎；4s 未确认自动复位） ---------- */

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
      variant={armed || tone === "danger" ? (armed ? "danger" : "secondary") : "secondary"}
      disabled={disabled}
      onClick={onClick}
      className={armed ? "" : tone === "danger" ? "text-danger" : ""}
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
        className="rise-in w-full max-w-md rounded-panel border border-hairline bg-card shadow-overlay"
      >
        <div className="flex items-center justify-between border-b border-hairline px-4 py-3">
          <h2 className="text-[13px] font-semibold text-ink">{title}</h2>
          <IconButton label="关闭" icon={<Xmark className="size-4" />} onClick={onClose} />
        </div>
        <div className="space-y-3 px-4 py-4">{children}</div>
        {footer ? (
          <div className="flex items-center justify-end gap-2 border-t border-hairline px-4 py-3">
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
      className={`h-7 rounded-control border border-hairline bg-subtle px-1.5 text-[12px] text-body transition-colors focus:border-water-2 focus:bg-card focus:outline-none disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/* ---------- 状态/分类文案 ---------- */

export const CAP_KIND_LABEL: Record<CapabilityKind, string> = {
  user: "用户",
  group: "分组",
  device: "设备",
};

export const CAP_CATEGORY_LABEL: Record<string, string> = {
  capture: "采集",
  input: "输入",
  data: "数据",
  power: "电源",
  resource: "资源",
};

export const CAP_CATEGORY_ORDER = ["capture", "input", "data", "power", "resource"] as const;

export const CAP_STATE_LABEL: Record<CapabilityState, string> = {
  default: "默认",
  allow: "允许",
  deny: "拒绝",
};

export function capStateTone(state: CapabilityState): Tone {
  if (state === "allow") return "ok";
  if (state === "deny") return "danger";
  return "idle";
}

export function CapStateTag({ state }: { state: CapabilityState }) {
  const tone = capStateTone(state);
  return (
    <span
      className={`inline-flex h-[18px] items-center rounded-chip px-1.5 text-[11px] font-medium leading-none ${TONE[tone].bg} ${TONE[tone].text}`}
    >
      {CAP_STATE_LABEL[state]}
    </span>
  );
}

export function RoleTag({ role }: { role: "admin" | "member" }) {
  return role === "admin" ? <Tag tone="busy">管理员</Tag> : <Tag tone="idle">成员</Tag>;
}

/* ---------- 时间 ---------- */

const DATE_TIME = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const DATE_TIME_MIN = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function fmtUnix(seconds: number | null | undefined, short = false): string {
  if (seconds == null || seconds <= 0) return "—";
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return "—";
  return (short ? DATE_TIME_MIN : DATE_TIME).format(date);
}

export function fmtUnixAgo(seconds: number | null | undefined): string {
  if (seconds == null || seconds <= 0) return "—";
  const diff = Math.max(0, Math.round(Date.now() / 1000 - seconds));
  if (diff < 60) return `${diff} 秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}
