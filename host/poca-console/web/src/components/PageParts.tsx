// 二级页面共用小组件：只在 src/pages/* 中消费，不进全局共享层（ui.tsx）。
// Bento 2.0：数据格用 .kv / .spec；表格空态是一条虚线；行首状态用 2px 内嵌状态条。
import type { ReactNode } from "react";
import { TONE, type Tone } from "./ui";

/** 键值数据格：标签 12px muted + 值 13px ink（mono 可切换等宽）。 */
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
    <div className="kv">
      <span className="k">{label}</span>
      <span
        className={`v ${mono ? "mono" : "num"} ${
          tone && tone !== "idle" ? TONE[tone].text : ""
        }`}
      >
        {value}
      </span>
    </div>
  );
}

/** 凹陷数据格（正方形小块，label + 值），用于卡片内的 2/3/4 等分数据行。 */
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
    <div className="spec">
      <span className="k">{label}</span>
      <span
        className={`v ${mono ? "mono" : "num"} ${
          tone && tone !== "idle" ? TONE[tone].text : ""
        }`}
        title={typeof value === "string" ? value : undefined}
      >
        {value}
      </span>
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
    <div className="flex min-h-[28px] items-baseline justify-between gap-3 border-t border-hairline py-[6px] first:border-t-0">
      <span className="shrink-0 text-[12px] text-muted">{label}</span>
      <span
        className={`min-w-0 truncate text-right text-[12px] text-body ${
          mono ? "mono" : "num"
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
      <td colSpan={colSpan} className="px-0 py-4">
        <div className="empty" />
      </td>
    </tr>
  );
}

/** 非 .tbl 表格的行首 2px 状态条（配合 index.css 的 .row-tone-* 规则）。 */
export function rowBar(tone: Tone | null): string {
  return tone ? `row-tone-${tone}` : "";
}
