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

/** 顶栏 52px：路由标题 + 状态点/短词；右侧状态标签与唯一主动作（上线 / 下线）。 */
export function Topbar() {
  const { state, source, pending, act, refresh } = useConsole();
  const { route } = useRoute();
  const phase = state?.host.phase ?? "idle";
  const session = state?.session;
  const service = state?.host.service;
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
    <header className="top">
      <div className="crumb">
        <h1>{ROUTE_TITLES[route]}</h1>
        <StatusDot tone={phaseTone(phase)} pulse={busy || phase === "online"} />
        <span className="small muted">{phaseLabel(phase)}</span>
      </div>

      <span className="spacer" />

      {service?.reachable ? (
        <Tag tone="ok" className="hide-narrow">
          <StatusDot tone="ok" />
          <span className="num">{service.latencyMs ?? "—"}</span>
          <span>ms</span>
        </Tag>
      ) : null}

      {source === "demo" ? <Tag tone="idle">演示</Tag> : null}

      {source === "offline" ? (
        <>
          <Tag tone="danger">未连接</Tag>
          <IconButton
            label="重试"
            icon={<Refresh className="size-4" />}
            onClick={refresh}
          />
        </>
      ) : null}

      {session?.active ? (
        <button
          type="button"
          onClick={() => navigate("session")}
          className={`tag ${pathTone(session.path)} interactive hide-narrow`}
          title={`会话 ${session.id} · ${pathLabel(session.path)}`}
        >
          <StatusDot tone={pathTone(session.path)} />
          <span className="num">会话 {session.id}</span>
          <span>{pathLabel(session.path)}</span>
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
              <Pause className="size-4" />
            ) : (
              <Play className="size-4" />
            )
          ) : undefined
        }
      >
        {label}
      </Button>
    </header>
  );
}
