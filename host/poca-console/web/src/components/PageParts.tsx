// 二级页面专用小组件：只在 src/pages/* 中消费，不进入全局共享层（ui.tsx）。
// 规则与 ui.tsx 一致：轻度圆角、数据 tabular-nums、状态用颜色表达、无解释型文案。
import type { ReactNode } from "react";
import { TONE, type Tone } from "./ui";

/** 标签 10px / 值 12px 的数据格，适合卡片底部的横向数据行。 */
export function Fact({
  label,
  value,
  mono = false,
  tone,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  tone?: Tone;
}) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] leading-3 text-muted">{label}</div>
      <div
        className={`mt-1 truncate text-[12px] leading-4 ${
          mono ? "font-mono text-[11px]" : "num"
        } ${tone && tone !== "idle" ? TONE[tone].text : "text-body"}`}
      >
        {value}
      </div>
    </div>
  );
}

/** 凹陷数据格（label + 值，带浅底），用于卡片内的 2/3/4 等分数据行。 */
export function MiniFact({
  label,
  value,
  mono = false,
  tone,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  tone?: Tone;
}) {
  return (
    <div className="min-w-0 rounded-control bg-subtle px-2.5 py-2">
      <div className="text-[10px] leading-3 text-muted">{label}</div>
      <div
        className={`mt-1 truncate text-[12px] leading-4 ${
          mono ? "font-mono text-[11px]" : "num"
        } ${tone && tone !== "idle" ? TONE[tone].text : "text-body"}`}
      >
        {value}
      </div>
    </div>
  );
}

/** 左标签 / 右值的详情行，用于卡片的属性列表。 */
export function DetailRow({
  label,
  children,
  mono = false,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[7px]">
      <span className="shrink-0 text-[12px] text-dim">{label}</span>
      <span
        className={`min-w-0 truncate text-right text-[12px] text-body ${
          mono ? "font-mono text-[11px]" : "num"
        }`}
      >
        {children}
      </span>
    </div>
  );
}

/** 表格空态：仅一条虚线。 */
export function EmptyRow({ colSpan }: { colSpan: number }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-6">
        <div className="w-40 border-t border-dashed border-line2" />
      </td>
    </tr>
  );
}

const ROW_BAR: Record<Tone, string> = {
  ok: "border-l-2 border-ok",
  warn: "border-l-2 border-warn",
  danger: "border-l-2 border-danger",
  busy: "border-l-2 border-water-2",
  idle: "border-l-2 border-idle",
};

/** 表格行首 2px 状态条（design.md §5：列表行用状态条，不用胶囊徽章）。 */
export function rowBar(tone: Tone | null): string {
  return tone ? ROW_BAR[tone] : "border-l-2 border-transparent";
}
