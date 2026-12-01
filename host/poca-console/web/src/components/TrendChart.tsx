import { useState } from "react";
import type { HistoryPoint } from "../lib/types";
import { fmtClock, fmtLatency, fmtMbps } from "../lib/format";

export type TrendMetric = "bitrate" | "rtt";

export function TrendChart({
  points,
  metric,
  height = 132,
}: {
  points: HistoryPoint[];
  metric: TrendMetric;
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const values = points.map((p) => (metric === "bitrate" ? p.bitrateKbps : p.rttMs));
  const present = values.filter((v): v is number => v != null);
  const hasData = present.length > 0;
  const maxValue = Math.max(metric === "bitrate" ? 1000 : 10, ...present) * 1.12;
  const hovered = hover != null ? points[hover] : null;

  return (
    <div className="relative">
      {hasData ? (
        <div className="flex items-start justify-between pb-1.5">
          <span className="num text-[10px] text-muted">
            {metric === "bitrate"
              ? `${fmtMbps(Math.max(...present))} Mbps`
              : `${fmtLatency(Math.max(...present))} ms`}
          </span>
          <span className="num text-[10px] text-muted">0</span>
        </div>
      ) : null}

      <div className="relative flex items-end gap-[2px]" style={{ height }}>
        {!hasData ? (
          <div className="absolute inset-x-0 bottom-0 border-t border-dashed border-line2" />
        ) : null}
        {points.map((p, i) => {
          const value = metric === "bitrate" ? p.bitrateKbps : p.rttMs;
          const pct = value == null ? 0 : Math.max(2, (value / maxValue) * 100);
          const active = hover === i;
          return (
            <div
              key={`${p.t}-${i}`}
              className="group relative flex h-full flex-1 cursor-default items-end"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
            >
              <div
                className="w-full rounded-t-[2px] transition-colors duration-100"
                style={{
                  height: `${pct}%`,
                  background:
                    metric === "bitrate"
                      ? active
                        ? "var(--color-water-4)"
                        : "var(--color-water-2)"
                      : active
                        ? "var(--color-warn)"
                        : "color-mix(in oklab, var(--color-warn) 72%, white)",
                  opacity: value == null ? 0 : active ? 1 : 0.9,
                }}
              />
            </div>
          );
        })}
      </div>

      {hasData ? (
        <div className="mt-1.5 flex justify-between text-[10px] text-muted">
          <span className="num">{points.length >= 2 ? fmtClock(points[0].t) : "—"}</span>
          <span className="num">现在</span>
        </div>
      ) : null}

      {hovered ? (
        <div className="pointer-events-none absolute right-0 top-4 rounded-control border border-hairline bg-card px-2 py-1 shadow-overlay">
          <span className="num text-[11px] font-medium text-ink">
            {metric === "bitrate" ? `${fmtMbps(hovered.bitrateKbps)} Mbps` : `${fmtLatency(hovered.rttMs)} ms`}
          </span>
          <span className="num ml-1.5 text-[10px] text-muted">{fmtClock(hovered.t)}</span>
        </div>
      ) : null}
    </div>
  );
}
