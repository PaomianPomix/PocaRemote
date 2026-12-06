import type { ConsoleEvent } from "../lib/types";
import { fmtClock } from "../lib/format";
import { levelTone, StatusDot } from "./ui";

/** 事件流：.rows 列表。时间 11px muted + 状态点 + 单行省略正文。空态一条虚线。 */
export function EventFeed({
  events,
  limit = 8,
}: {
  events: ConsoleEvent[];
  limit?: number;
}) {
  if (events.length === 0) {
    return <div className="empty" />;
  }

  return (
    <div className="rows">
      {events.slice(0, limit).map((event, index) => (
        <div className="row" key={`${event.ts}-${index}`}>
          <span className="time">{fmtClock(event.ts)}</span>
          <StatusDot tone={levelTone(event.level)} />
          <span className="txt" title={event.message}>
            {event.message}
          </span>
        </div>
      ))}
    </div>
  );
}
