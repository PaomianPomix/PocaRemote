import type { ConsoleEvent } from "../lib/types";
import { fmtClock } from "../lib/format";
import { levelTone, TONE } from "./ui";

export function EventFeed({
  events,
  limit = 8,
}: {
  events: ConsoleEvent[];
  limit?: number;
}) {
  if (events.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-4 pb-4">
        <div className="w-24 border-t border-dashed border-line2" />
      </div>
    );
  }

  return (
    <ul className="divide-y divide-hairline/70">
      {events.slice(0, limit).map((event, index) => (
        <li key={`${event.ts}-${index}`} className="flex items-center gap-2 px-4 py-[6px]">
          <span
            className={`size-1.5 shrink-0 rounded-full ${TONE[levelTone(event.level)].dot}`}
          />
          <span className="num w-[52px] shrink-0 font-mono text-[10px] text-muted">
            {fmtClock(event.ts)}
          </span>
          <span
            className="min-w-0 flex-1 truncate text-[12px] leading-[18px] text-body"
            title={event.message}
          >
            {event.message}
          </span>
        </li>
      ))}
    </ul>
  );
}
