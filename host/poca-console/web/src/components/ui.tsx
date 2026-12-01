import type { ReactNode } from "react";
import type {
  ComponentState,
  Level,
  Phase,
  SessionPath,
} from "../lib/types";

/* ---------- 状态语义 ---------- */

export type Tone = "ok" | "warn" | "danger" | "busy" | "idle";

export const TONE: Record<
  Tone,
  { dot: string; text: string; bg: string; bar: string; border: string }
> = {
  ok: { dot: "bg-ok", text: "text-ok", bg: "bg-ok-bg", bar: "bg-ok", border: "border-ok/35" },
  warn: { dot: "bg-warn", text: "text-warn", bg: "bg-warn-bg", bar: "bg-warn", border: "border-warn/35" },
  danger: { dot: "bg-danger", text: "text-danger", bg: "bg-danger-bg", bar: "bg-danger", border: "border-danger/35" },
  busy: { dot: "bg-water-2", text: "text-water-3", bg: "bg-info-bg", bar: "bg-water-2", border: "border-water-2/45" },
  idle: { dot: "bg-idle", text: "text-dim", bg: "bg-idle-bg", bar: "bg-idle", border: "border-hairline" },
};

export function componentTone(state: ComponentState): Tone {
  switch (state) {
    case "running":
    case "ready":
      return "ok";
    case "starting":
    case "stopping":
      return "busy";
    case "error":
      return "danger";
    case "not-ready":
      return "warn";
    default:
      return "idle";
  }
}

export function componentStateLabel(state: ComponentState): string {
  switch (state) {
    case "running":
      return "运行中";
    case "ready":
      return "就绪";
    case "starting":
      return "启动中";
    case "stopping":
      return "停止中";
    case "error":
      return "错误";
    case "not-ready":
      return "未就绪";
    case "stopped":
      return "已停止";
    default:
      return "—";
  }
}

export function phaseTone(phase: Phase): Tone {
  switch (phase) {
    case "online":
      return "ok";
    case "starting":
    case "stopping":
      return "busy";
    case "error":
      return "danger";
    default:
      return "idle";
  }
}

export function phaseLabel(phase: Phase): string {
  switch (phase) {
    case "online":
      return "在线";
    case "starting":
      return "启动中";
    case "stopping":
      return "停止中";
    case "error":
      return "错误";
    default:
      return "离线";
  }
}

export function pathTone(path: SessionPath): Tone {
  switch (path) {
    case "p2p-direct":
      return "ok";
    case "relay":
      return "warn";
    case "lan":
      return "busy";
    default:
      return "idle";
  }
}

export function levelTone(level: Level): Tone {
  return level === "error" ? "danger" : level === "warn" ? "warn" : "busy";
}

/* ---------- 基础控件 ---------- */

export function StatusDot({
  tone,
  pulse = false,
  className = "",
}: {
  tone: Tone;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`inline-block size-1.5 shrink-0 rounded-full ${TONE[tone].dot} ${
        pulse ? "pulse-dot" : ""
      } ${className}`}
    />
  );
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-water-3 text-white shadow-card hover:bg-water-4 focus-visible:outline-water-2",
  secondary:
    "bg-card text-body border border-hairline shadow-card hover:border-line2 hover:text-ink focus-visible:outline-water-2",
  ghost:
    "text-dim hover:bg-sunken hover:text-ink focus-visible:outline-water-2",
  danger:
    "bg-card text-danger border border-danger/35 shadow-card hover:bg-danger hover:text-white hover:border-danger focus-visible:outline-danger",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: "h-7 px-2.5 text-[12px]",
  md: "h-8 px-3.5 text-[13px]",
};

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  loading = false,
  className = "",
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
  loading?: boolean;
}) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || loading}
      className={`inline-flex shrink-0 select-none items-center justify-center gap-1.5 rounded-control font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`}
    >
      {loading ? (
        <span className="size-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
      ) : (
        icon
      )}
      {children}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  className = "",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: ReactNode; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={`inline-flex size-7 items-center justify-center rounded-control text-dim transition-colors duration-150 hover:bg-sunken hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-water-2 ${className}`}
    >
      {icon}
    </button>
  );
}

export function Tag({
  tone = "idle",
  children,
  className = "",
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex h-[18px] items-center rounded-chip px-1.5 text-[11px] font-medium leading-none ${TONE[tone].bg} ${TONE[tone].text} ${className}`}
    >
      {children}
    </span>
  );
}

export function Card({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-card border border-hairline bg-card shadow-card ${className}`}
    >
      {children}
    </section>
  );
}

export function CardHead({
  title,
  meta,
  extra,
}: {
  title: ReactNode;
  meta?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 pb-2 pt-3.5">
      <div className="flex min-w-0 items-baseline gap-2">
        <h2 className="truncate text-[13px] font-semibold text-ink">{title}</h2>
        {meta ? (
          <span className="num truncate text-[11px] text-muted">{meta}</span>
        ) : null}
      </div>
      {extra ? <div className="flex shrink-0 items-center gap-1.5">{extra}</div> : null}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled = false,
  stretch = false,
  className = "",
}: {
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  stretch?: boolean;
  className?: string;
}) {
  return (
    <div
      className={`inline-flex items-center gap-0.5 rounded-control bg-sunken p-0.5 ${
        stretch ? "flex w-full" : ""
      } ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            disabled={disabled || opt.disabled}
            onClick={() => onChange(opt.value)}
            className={`h-6 rounded-[4px] px-2.5 text-[12px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${
              stretch ? "flex-1" : ""
            } ${active ? "bg-card text-water-4 shadow-card" : "text-dim hover:text-body"}`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-[18px] w-8 shrink-0 rounded-full transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-water-2 ${
        checked ? "bg-water-2" : "bg-[#d6e4ea]"
      }`}
    >
      <span
        className={`absolute top-[2px] size-[14px] rounded-full bg-white shadow-sm transition-all duration-150 ${
          checked ? "left-4" : "left-0.5"
        }`}
      />
    </button>
  );
}

export function Stat({
  label,
  value,
  unit,
  tone = "idle",
  caption,
  hint,
  icon,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  tone?: Tone;
  caption?: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
}) {
  const isBlank = value === "—" || value === null || value === undefined;
  return (
    <div className="rounded-card border border-hairline bg-card px-4 pb-2.5 pt-3 shadow-card">
      <div className="flex items-center justify-between">
        <span className="text-[12px] text-dim">{label}</span>
        {icon ? <span className="text-muted">{icon}</span> : null}
      </div>
      <div className="mt-2 flex items-baseline gap-1">
        <span
          className={`num text-[24px] font-semibold leading-none tracking-tight ${
            isBlank ? "text-line2" : tone === "idle" ? "text-ink" : TONE[tone].text
          }`}
        >
          {value}
        </span>
        {unit ? <span className="text-[11px] text-dim">{unit}</span> : null}
      </div>
      <div className="mt-2.5 flex min-h-[16px] items-center gap-1.5">
        {isBlank ? null : <StatusDot tone={tone} />}
        {caption && caption !== "—" ? (
          <span className={`text-[11px] ${tone === "idle" ? "text-dim" : TONE[tone].text}`}>
            {caption}
          </span>
        ) : null}
        {hint && hint !== "—" ? (
          <span className="num ml-auto text-[11px] text-muted">{hint}</span>
        ) : null}
      </div>
    </div>
  );
}

export function EmptyRail({ action }: { action?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 py-6">
      <div className="w-40 border-t border-dashed border-line2" />
      {action}
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-baseline justify-between gap-3">
        <span className="text-[12px] font-medium text-body">{label}</span>
        {hint ? <span className="num text-[11px] text-muted">{hint}</span> : null}
      </span>
      {children}
      {error ? <span className="mt-1 block text-[11px] text-danger">{error}</span> : null}
    </label>
  );
}

export const INPUT_CLASS =
  "h-9 w-full rounded-control border border-hairline bg-subtle px-3 text-[13px] text-ink placeholder:text-muted transition-colors focus:border-water-2 focus:bg-card focus:outline-none focus:ring-2 focus:ring-water-2/20";
