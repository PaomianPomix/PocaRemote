import { useState } from "react";
import type { HistoryPoint } from "../lib/types";
import { fmtClock, fmtLatency, fmtMbps, fmtMbpsUnit } from "../lib/format";

export type TrendMetric = "bitrate" | "rtt";

/** 柱宽 ≤ 8px、圆角 2、基线 1px grid；空态一条 1px 虚线，不写字。 */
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
  const peak = hasData ? Math.max(...present) : 0;
  const maxValue = Math.max(metric === "bitrate" ? 1000 : 10, peak) * 1.12;
  const hoveredIndex =
    hover != null && hover >= 0 && hover < points.length ? hover : null;
  const hovered = hoveredIndex != null ? points[hoveredIndex] : null;
  const peakText = hasData
    ? metric === "bitrate"
      ? `${fmtMbps(peak)} ${fmtMbpsUnit(peak)}`
      : `${fmtLatency(peak)} ms`
    : "";

  return (
    <div className="chart-wrap" style={{ minHeight: height }}>
      {hasData ? (
        <>
          <div className="chart" style={{ minHeight: height }}>
            {points.map((point, index) => {
              const value = metric === "bitrate" ? point.bitrateKbps : point.rttMs;
              const pct = value == null ? 0 : Math.max(2, (value / maxValue) * 100);
              return (
                <div
                  key={`${point.t}-${index}`}
                  className="chart-col"
                  onMouseEnter={() => setHover(index)}
                  onMouseLeave={() => setHover(null)}
                >
                  <div
                    className={`col ${metric === "rtt" ? "lat" : ""} ${
                      hoveredIndex === index ? "hover" : ""
                    }`}
                    style={{
                      height: value == null ? 0 : `${pct}%`,
                      opacity: value == null ? 0 : 1,
                    }}
                  />
                </div>
              );
            })}
          </div>

          <div className="chart-base" />

          <div className="axis">
            <span className="mono">{points.length >= 2 ? fmtClock(points[0].t) : "—"}</span>
            <span className="mono">{peakText}</span>
            <span className="mono">现在</span>
          </div>
        </>
      ) : (
        <div className="mt-auto w-full border-t border-dashed border-line2" />
      )}

      {hovered ? (
        <div className="pointer-events-none absolute right-0 top-0 rounded-control bg-card px-2 py-1 shadow-overlay">
          <span className="num text-[11px] font-medium text-ink">
            {metric === "bitrate"
              ? `${fmtMbps(hovered.bitrateKbps)} ${fmtMbpsUnit(hovered.bitrateKbps)}`
              : `${fmtLatency(hovered.rttMs)} ms`}
          </span>
          <span className="num ml-1.5 text-[11px] text-muted">{fmtClock(hovered.t)}</span>
        </div>
      ) : null}
    </div>
  );
}
