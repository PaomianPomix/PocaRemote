import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play } from "iconoir-react";
import { useConsole } from "../lib/store";
import { useRoute } from "../lib/router";
import { fmtClock } from "../lib/format";
import { groupRepeatingLogs } from "../lib/logs";
import type { Level, LogEntry } from "../lib/types";
import { Button, Segmented, Toggle } from "../components/ui";

type SourceId = "sunshine" | "agent" | "guard" | "console";
type LevelFilter = "all" | Level;

const SOURCES: { value: SourceId; label: string }[] = [
  { value: "sunshine", label: "Sunshine" },
  { value: "agent", label: "账号代理" },
  { value: "guard", label: "虚拟屏守护" },
  { value: "console", label: "控制台" },
];

const LEVELS: { value: LevelFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "info", label: "信息" },
  { value: "warn", label: "警告" },
  { value: "error", label: "错误" },
];

// 深色日志面板专用色：面板不参与亮色令牌体系（设计规范 §5 反白面板）。
const LEVEL_TEXT: Record<Level, string> = {
  info: "#CFE3EA",
  warn: "#E6C079",
  error: "#E89A93",
};

const LEVEL_TAG: Record<Level, string> = {
  info: "bg-[#cfe3ea]/10 text-[#cfe3ea]",
  warn: "bg-[#e6c079]/12 text-[#e6c079]",
  error: "bg-[#e89a93]/12 text-[#e89a93]",
};

const LEVEL_CODE: Record<Level, string> = {
  info: "INFO",
  warn: "WARN",
  error: "ERROR",
};

const REFRESH_MS = 2000;
const TAIL_LINES = 300;
const FOLLOW_PX = 40;

function isSourceId(value: string | null): value is SourceId {
  return (
    value === "sunshine" ||
    value === "agent" ||
    value === "guard" ||
    value === "console"
  );
}

function LogRow({ entry, count = 1 }: { entry: LogEntry; count?: number }) {
  return (
    <div
      data-log-row
      className="flex h-5 items-center gap-2 px-3 transition-colors duration-150 hover:bg-[#123945]"
    >
      <span className="num w-[58px] shrink-0 text-[#6f8c97]">
        {fmtClock(entry.ts)}
      </span>
      <span
        className={`inline-flex h-3.5 w-9 shrink-0 items-center justify-center rounded-chip text-[11px] font-medium leading-none ${LEVEL_TAG[entry.level]}`}
      >
        {LEVEL_CODE[entry.level]}
      </span>
      <span
        className="min-w-0 flex-1 truncate"
        style={{ color: LEVEL_TEXT[entry.level] }}
        title={entry.text}
      >
        {entry.text}
      </span>
      {count > 1 ? (
        <span
          data-log-repeat={count}
          title={`连续重复 ${count} 次`}
          className="num shrink-0 rounded-chip bg-white/10 px-1.5 text-[10px] leading-4 text-[#9db4bd]"
        >
          ×{count}
        </span>
      ) : null}
    </div>
  );
}

export function LogsPage() {
  const { loadLogs } = useConsole();
  const { query } = useRoute();
  const querySource = query.get("source");

  // 组件表跳转带 ?source= 时只决定首次进入的来源，之后由工具条接管。
  const [source, setSource] = useState<SourceId>(() =>
    isSourceId(querySource) ? querySource : "sunshine",
  );
  const [level, setLevel] = useState<LevelFilter>("all");
  const [auto, setAuto] = useState(true);
  const [paused, setPaused] = useState(false);
  const [fold, setFold] = useState(true);
  const [lines, setLines] = useState<LogEntry[]>([]);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestRef.current;
    const next = await loadLogs(source, TAIL_LINES);
    if (seq === requestRef.current) setLines(next);
  }, [loadLogs, source]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (paused || !auto) return;
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [auto, paused, load]);

  const filtered = useMemo(
    () => (level === "all" ? lines : lines.filter((line) => line.level === level)),
    [lines, level],
  );

  // 连续重复的行折叠成一条并显示 ×N，避免一次刷屏把有效日志挤出 tail。
  const visible = useMemo(
    () =>
      fold
        ? groupRepeatingLogs(filtered)
        : filtered.map((entry) => ({ entry, count: 1 })),
    [filtered, fold],
  );

  // 新日志到达：贴底时跟随；用户上滚后不强制跟随。
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const nearBottom =
      panel.scrollHeight - panel.scrollTop - panel.clientHeight < FOLLOW_PX;
    if (followRef.current || nearBottom) {
      panel.scrollTop = panel.scrollHeight;
      followRef.current = true;
    }
  }, [lines, visible.length]);

  const onScroll = () => {
    const panel = panelRef.current;
    if (!panel) return;
    followRef.current =
      panel.scrollHeight - panel.scrollTop - panel.clientHeight < FOLLOW_PX;
  };

  const changeSource = (next: SourceId) => {
    if (next === source) return;
    followRef.current = true;
    setSource(next);
  };

  const changeLevel = (next: LevelFilter) => {
    if (next === level) return;
    setLevel(next);
    if (!paused && !auto) void load();
  };

  const changeAuto = (next: boolean) => {
    setAuto(next);
    if (next && !paused) void load();
  };

  const togglePaused = () => {
    if (paused) {
      setPaused(false);
      void load();
    } else {
      setPaused(true);
    }
  };

  return (
    <div
      className="flex min-h-[380px] flex-col gap-3"
      style={{ height: "calc(100dvh - 88px)" }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline pb-2.5">
        <Segmented<SourceId>
          value={source}
          onChange={changeSource}
          options={SOURCES}
        />
        <Segmented<LevelFilter>
          value={level}
          onChange={changeLevel}
          options={LEVELS}
        />
        <div className="ml-auto flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Toggle checked={fold} onChange={setFold} label="折叠重复" />
            <span className="text-[12px] text-dim">折叠重复</span>
          </div>
          <div className="flex items-center gap-2">
            <Toggle checked={auto} onChange={changeAuto} label="自动刷新" />
            <span className="text-[12px] text-dim">自动刷新</span>
          </div>
          <Button
            size="sm"
            variant="secondary"
            icon={
              paused ? (
                <Play className="size-3.5" strokeWidth={1.6} />
              ) : (
                <Pause className="size-3.5" strokeWidth={1.6} />
              )
            }
            onClick={togglePaused}
          >
            {paused ? "继续" : "暂停"}
          </Button>
        </div>
      </div>

      <div
        ref={panelRef}
        onScroll={onScroll}
        data-log-panel
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-card bg-[#0E2F39] font-mono text-[11.5px] leading-5"
      >
        {filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <div className="w-40 border-t border-dashed border-white/20" />
          </div>
        ) : (
          visible.map((group, index) => (
            <LogRow
              key={`${group.entry.ts}-${index}`}
              entry={group.entry}
              count={group.count}
            />
          ))
        )}
      </div>
    </div>
  );
}
