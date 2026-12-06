// 基础控件层：Bento 2.0（design/bento/tokens.css + UI-SPEC.md）。
// 契约：导出名与 props 兼容旧调用（T2/T3 直接消费）。可新增组件与可选 props，
// 不得删除导出或改动既有 props 语义。
// 状态只由结构 / 颜色 / 形状表达；圆角 chip 6 / control 10 / card 14 / panel 18，
// 不使用胶囊按钮与胶囊标签；所有数值使用 .num（tabular-nums）。
//
// 当前导出（T2/T3 速查）：
//   状态语义：Tone / TONE / componentTone / componentStateLabel / phaseTone /
//             phaseLabel / pathTone / levelTone
//   控件：StatusDot / Button / IconButton / Tag / Segmented / Toggle /
//         Field / INPUT_CLASS / EmptyRail
//   卡片：Card（variant: plain | inverse | sunken；tone -> 左侧状态条）/
//         CardHead（title + meta + extra）/ CardFoot / Metric / Stat
//   布局跨度用 className 传 .c3 .c4 .c8 .c12 .r2 .r3（见 index.css 的 .bento）。
import type { ReactNode } from "react";
import type {
  ComponentState,
  Level,
  Phase,
  SessionPath,
} from "../lib/types";

/* ---------- 状态语义 ---------- */

export type Tone = "ok" | "warn" | "danger" | "busy" | "idle";

/** 语义类名表：dot / text / bg / bar / border 五个槽位与原实现保持一致。 */
export const TONE: Record<
  Tone,
  { dot: string; text: string; bg: string; bar: string; border: string }
> = {
  ok: { dot: "dot ok", text: "tone-ok", bg: "bg-ok-bg", bar: "bg-ok", border: "border-ok/35" },
  warn: { dot: "dot warn", text: "tone-warn", bg: "bg-warn-bg", bar: "bg-warn", border: "border-warn/35" },
  danger: { dot: "dot danger", text: "tone-danger", bg: "bg-danger-bg", bar: "bg-danger", border: "border-danger/35" },
  busy: { dot: "dot busy", text: "tone-busy", bg: "bg-info-bg", bar: "bg-water-4", border: "border-water-4/45" },
  idle: { dot: "dot idle", text: "text-dim", bg: "bg-idle-bg", bar: "bg-idle", border: "border-hairline" },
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

/** 6px 状态点。pulse = 呼吸（在线 / 进行中）。 */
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
      aria-hidden="true"
      className={`dot ${tone} ${pulse ? "live" : ""} ${className}`}
    />
  );
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md" | "lg";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "primary",
  secondary: "",
  ghost: "ghost",
  danger: "danger",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: "sm",
  md: "",
  lg: "lg",
};

/** 主动作之外一律次要按钮或行内操作；一屏只允许一个 primary / danger 主动作。 */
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
      className={`btn ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`}
    >
      {loading ? (
        <span className="size-3 shrink-0 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
      ) : (
        icon
      )}
      {children}
    </button>
  );
}

/** 纯图标按钮（28×28）。label 同时写入 aria-label 与 title。 */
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
      className={`btn icon ghost ${className}`}
    >
      {icon}
    </button>
  );
}

/** 短词标签（20px 高、chip 圆角）。只放状态短词，不放句子。 */
export function Tag({
  tone = "idle",
  children,
  className = "",
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}) {
  return <span className={`tag ${tone} ${className}`}>{children}</span>;
}

/**
 * 卡片容器。variant: inverse = 唯一主卡（主题色渐变）；sunken = 次级信息。
 * tone 渲染左侧 3px 内嵌状态条；span/行跨度用 className 传 .c8 .r2 等。
 */
export function Card({
  children,
  className = "",
  variant = "plain",
  tone,
}: {
  children: ReactNode;
  className?: string;
  variant?: "plain" | "inverse" | "sunken";
  tone?: Tone;
}) {
  return (
    <section
      data-tone={tone}
      className={["card", variant === "plain" ? "" : variant, className]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </section>
  );
}

/** 卡片头：标题（12px dim）+ 计数/元信息（.count）+ 右侧动作。 */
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
    <div className="card-head">
      <h2 className="card-title">
        {title}
        {meta ? <span className="count">{meta}</span> : null}
      </h2>
      <span className="spacer" />
      {extra ? <div className="flex shrink-0 items-center gap-2">{extra}</div> : null}
    </div>
  );
}

/** 卡片脚：贴底的动作 / 行内操作区（margin-top: auto）。 */
export function CardFoot({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`card-foot ${className}`}>{children}</div>;
}

/** 分段控件（非胶囊）：槽 --sunken，选中项白底 + water-6。 */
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
    <div className={`seg ${stretch ? "full" : ""} ${className}`} role="group">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            disabled={disabled || opt.disabled}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** 开关（36×20 轨道 / 14px 滑块）。role=switch + aria-checked。 */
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
      className="switch"
    />
  );
}

/**
 * 数据块卡片：标签 → 数值 → 脚注（Bento .metric）。
 * tone 作用于脚注状态点；valueTone 单独控制数值颜色（不给则用 ink）。
 * valueSize 可覆盖数值字号（默认 26px；状态短词常用 22px）。
 */
export function Metric({
  label,
  value,
  unit,
  tone = "idle",
  valueTone,
  valueSize,
  caption,
  hint,
  icon,
  className = "",
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: string;
  tone?: Tone;
  valueTone?: Tone;
  valueSize?: number;
  caption?: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  const blank = value === "—" || value === null || value === undefined;
  const valueClass = blank ? "text-muted" : valueTone ? TONE[valueTone].text : "";
  return (
    <Card className={`metric-card ${className}`}>
      <div className="card-head">
        <span className="card-title">{label}</span>
        <span className="spacer" />
        {icon ? (
          <span className="flex size-4 shrink-0 items-center justify-center text-muted">
            {icon}
          </span>
        ) : null}
      </div>
      <div className="metric">
        <span
          className={`value num ${valueClass}`}
          style={valueSize ? { fontSize: valueSize } : undefined}
        >
          {value}
          {unit ? <span className="unit">{unit}</span> : null}
        </span>
        <span className="foot">
          {blank ? null : <StatusDot tone={tone} />}
          {caption && caption !== "—" ? <span>{caption}</span> : null}
          {hint && hint !== "—" ? <span className="num ml-auto">{hint}</span> : null}
        </span>
      </div>
    </Card>
  );
}

/** 旧数据块卡片（兼容旧调用）：行为同 Metric，数值色随 tone（idle 除外）。 */
export function Stat({
  label,
  value,
  unit,
  tone = "idle",
  caption,
  hint,
  icon,
  className = "",
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  tone?: Tone;
  caption?: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  const blank = value === "—" || value === null || value === undefined;
  return (
    <Metric
      label={label}
      value={value}
      unit={unit}
      tone={tone}
      valueTone={blank || tone === "idle" ? undefined : tone}
      caption={caption}
      hint={hint}
      icon={icon}
      className={className}
    />
  );
}

/** 空态：一条虚线，不写字；可选一个动作。 */
export function EmptyRail({ action }: { action?: ReactNode }) {
  return <div className="empty">{action}</div>;
}

/** 表单字段：标签 + 控件 + 行内错误。 */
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
    <label className="field">
      <span className="field-label">
        <span>{label}</span>
        {hint ? <span className="num text-muted">{hint}</span> : null}
      </span>
      {children}
      {error ? <span className="text-[11px] text-danger">{error}</span> : null}
    </label>
  );
}

/** 输入框样式（36px 高、subtle 底、inset 1px 描边）。 */
export const INPUT_CLASS = "input";
