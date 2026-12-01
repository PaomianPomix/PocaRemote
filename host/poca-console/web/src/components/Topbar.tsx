import { useEffect, useRef, useState } from "react";
import { Pause, Play, Refresh } from "iconoir-react";
import { useConsole } from "../lib/store";
import { pathLabel } from "../lib/format";
import { navigate, ROUTE_TITLES, useRoute } from "../lib/router";
import {
  Button,
  IconButton,
  pathTone,
  phaseLabel,
  phaseTone,
  StatusDot,
  Tag,
} from "./ui";

export function Topbar() {
  const { state, source, pending, act, refresh } = useConsole();
  const { route } = useRoute();
  const phase = state?.host.phase ?? "idle";
  const session = state?.session;
  const [confirmStop, setConfirmStop] = useState(false);
  const confirmTimer = useRef(0);

  useEffect(() => {
    setConfirmStop(false);
    window.clearTimeout(confirmTimer.current);
  }, [phase]);

  useEffect(() => () => window.clearTimeout(confirmTimer.current), []);

  const busy = phase === "starting" || phase === "stopping";
  const starting = phase === "idle" || phase === "error";
  const actionPending = pending === "host/start" || pending === "host/stop";
  const disabled = source === "offline" || busy || actionPending;

  const onPrimary = () => {
    if (starting) {
      // 离线时在「显示」页选定的模式随上线一起生效。
      void act("host/start", { displayMode: state?.display.mode ?? "physical" });
      return;
    }
    if (phase === "online") {
      if (session?.active && !confirmStop) {
        setConfirmStop(true);
        window.clearTimeout(confirmTimer.current);
        confirmTimer.current = window.setTimeout(() => setConfirmStop(false), 4000);
        return;
      }
      void act("host/stop");
    }
  };

  const label = starting
    ? "上线"
    : phase === "starting"
      ? "启动中"
      : phase === "stopping"
        ? "停止中"
        : confirmStop
          ? "确认下线"
          : "下线";

  return (
    <header className="flex h-14 shrink-0 items-center gap-4 border-b border-hairline bg-canvas/85 px-6 backdrop-blur">
      <div className="flex min-w-0 items-center gap-2.5">
        <h1 className="text-[15px] font-semibold tracking-tight text-ink">
          {ROUTE_TITLES[route]}
        </h1>
        <span className="flex items-center gap-1.5 border-l border-hairline pl-2.5">
          <StatusDot tone={phaseTone(phase)} pulse={busy} />
          <span className="text-[12px] text-dim">{phaseLabel(phase)}</span>
        </span>
      </div>

      <div className="ml-auto flex items-center gap-2">
        {source === "demo" ? <Tag tone="idle">演示</Tag> : null}

        {source === "offline" ? (
          <span className="flex items-center gap-1.5">
            <Tag tone="danger">未连接</Tag>
            <IconButton
              label="重试"
              icon={<Refresh className="size-3.5" />}
              onClick={refresh}
            />
          </span>
        ) : null}

        {state?.host.service.reachable ? (
          <div
            className="hidden h-7 items-center gap-1.5 rounded-control border border-hairline bg-card px-2 shadow-card lg:flex"
            title={state?.host.service.url}
          >
            <StatusDot tone="ok" />
            <span className="num text-[12px] font-medium text-body">
              {state?.host.service.latencyMs ?? "—"}
            </span>
            <span className="text-[11px] text-muted">ms</span>
          </div>
        ) : null}

        {session?.active ? (
          <button
            type="button"
            onClick={() => navigate("session")}
            className="flex h-7 items-center gap-1.5 rounded-control border border-hairline bg-card px-2 shadow-card transition-colors hover:border-line2"
          >
            <StatusDot tone={pathTone(session.path)} />
            <span className="num text-[12px] font-medium text-body">会话 {session.id}</span>
            <span className="text-[11px] text-dim">{pathLabel(session.path)}</span>
          </button>
        ) : null}

        <Button
          variant={phase === "online" ? "danger" : "primary"}
          onClick={onPrimary}
          disabled={disabled}
          loading={busy || actionPending}
          icon={
            !busy && !actionPending ? (
              phase === "online" ? (
                <Pause className="size-3.5" />
              ) : (
                <Play className="size-3.5" />
              )
            ) : undefined
          }
        >
          {label}
        </Button>
      </div>
    </header>
  );
}
