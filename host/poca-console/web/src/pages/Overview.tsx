import { useState } from "react";
import {
  Activity,
  DataTransferBoth,
  Refresh,
  Timer,
  VideoCamera,
} from "iconoir-react";
import { useConsole, useTick } from "../lib/store";
import type { DisplayMode, Phase } from "../lib/types";
import {
  elapsedSec,
  fmtClock,
  fmtDuration,
  fmtFps,
  fmtLatency,
  fmtMbps,
  fmtMbpsUnit,
  pathLabel,
  shortId,
} from "../lib/format";
import {
  Button,
  Card,
  CardHead,
  Metric,
  phaseLabel,
  phaseTone,
  pathTone,
  Segmented,
  StatusDot,
  Tag,
  TONE,
  type Tone,
} from "../components/ui";
import { EventFeed } from "../components/EventFeed";
import { ComponentsCard } from "../components/ComponentTable";
import { TrendChart, type TrendMetric } from "../components/TrendChart";
import { Fact } from "../components/PageParts";

/* 阶段轨：离线 / 启动 / 在线 / 停止，按 phase 映射 done / active。 */
const PHASE_STEPS: { id: Phase; label: string }[] = [
  { id: "idle", label: "离线" },
  { id: "starting", label: "启动" },
  { id: "online", label: "在线" },
  { id: "stopping", label: "停止" },
];

function phaseStates(phase: Phase): Array<"done" | "active" | undefined> {
  switch (phase) {
    case "online":
      return ["done", "done", "active", undefined];
    case "starting":
      return ["done", "active", undefined, undefined];
    case "stopping":
      return ["done", "done", "done", "active"];
    default:
      return ["active", undefined, undefined, undefined];
  }
}

function PhaseRail({ phase }: { phase: Phase }) {
  const states = phaseStates(phase);
  return (
    <div className="phases">
      {PHASE_STEPS.map((step, index) => (
        <div key={step.id} className="phase" data-state={states[index] ?? ""}>
          <div className="track" />
          <span className="name">{step.label}</span>
        </div>
      ))}
    </div>
  );
}

/* 主状态卡：唯一主状态载体（.card.inverse .c8 .r2；状态词 34px + 阶段轨 + 元信息）。 */
function HeroCard() {
  const { state, source } = useConsole();
  const phase = state?.host.phase ?? "idle";
  const busy = phase === "starting" || phase === "stopping";
  const service = state?.host.service;
  const session = state?.session;

  return (
    <Card variant="inverse" className="c8 r2 rise">
      <CardHead
        title="被控端"
        meta={
          <span className="mono">{state?.host.enrolled?.name ?? state?.host.name ?? "—"}</span>
        }
        extra={
          <>
            <StatusDot
              tone={phaseTone(phase)}
              pulse={phase === "online" || busy}
            />
            <span className="caption muted mono">
              {service?.url?.replace(/^https?:\/\//, "") ?? "—"}
              {service?.version ? ` ${service.version}` : ""}
            </span>
          </>
        }
      />

      <div className="status-main">
        <div className="state">
          <div className="display">{phaseLabel(phase)}</div>
          <div className="small muted" style={{ marginTop: 6 }}>
            <span className="mono">{state?.host.name ?? "—"}</span>
            <span> / 端口 </span>
            <span className="num">{state?.host.port ?? "—"}</span>
            {session?.active ? (
              <>
                <span> · </span>
                <span className={`mono ${TONE[pathTone(session.path)].text}`}>
                  会话 {session.id}
                </span>
              </>
            ) : null}
            {source === "offline" ? (
              <Tag tone="danger" className="ml-2">
                未连接
              </Tag>
            ) : null}
          </div>
        </div>

        <div className="latency">
          <div className="caption muted">服务端延迟</div>
          <div className="v num">
            {fmtLatency(service?.latencyMs)}
            {service?.latencyMs != null ? <span className="unit">ms</span> : null}
          </div>
        </div>
      </div>

      <PhaseRail phase={phase} />

      <div className="meta-strip">
        <Fact label="设备 ID" value={shortId(state?.host.enrolled?.deviceId)} mono />
        <Fact label="服务端版本" value={service?.version ?? "—"} mono />
        <Fact label="刷新时间" value={state ? fmtClock(state.updatedAt) : "—"} />
      </div>
    </Card>
  );
}

/* 虚拟屏：探测 + 显示模式分段 + 确认条 + 分辨率/刷新率。 */
function DisplayCard() {
  const { state, act, pending } = useConsole();
  const display = state?.display;
  const guard = state?.components.find((c) => c.id === "guard");
  const online = state?.host.phase === "online";
  const [confirmMode, setConfirmMode] = useState<DisplayMode | null>(null);
  const [modeError, setModeError] = useState<string | null>(null);
  const primary = display?.monitors.find((m) => m.primary) ?? display?.monitors[0];
  const ready = display?.guardReady === true;

  const onMode = async (mode: DisplayMode) => {
    const current = display?.mode ?? "physical";
    if (mode === current) return;
    if ((mode === "privacy" || online) && confirmMode !== mode) {
      setConfirmMode(mode);
      return;
    }
    setModeError(null);
    const result = await act("display/mode", { mode });
    if (result.error) {
      setModeError(
        result.error.code === "host_busy"
          ? "切换中"
          : result.error.code === "invalid_mode"
            ? "不支持"
            : "切换失败",
      );
    }
    setConfirmMode(null);
  };

  return (
    <Card className="c4 r2 rise d1" tone={ready ? "ok" : "warn"}>
      <CardHead
        title="虚拟屏"
        extra={
          <Button
            size="sm"
            variant="ghost"
            loading={pending === "guard/probe"}
            icon={<Refresh className="size-4" />}
            onClick={() => void act("guard/probe")}
          >
            探测
          </Button>
        }
      />

      <div className="flex items-center gap-2">
        <StatusDot tone={ready ? "ok" : "warn"} />
        <span className="heading">{ready ? "就绪" : "未就绪"}</span>
        <span className="caption muted">
          显示器 <span className="num">{display?.monitors.length ?? 0}</span>
        </span>
        {!online && (display?.mode ?? "physical") !== "physical" ? (
          <Tag tone="busy">待启动</Tag>
        ) : null}
      </div>

      <div className="probe" title={guard?.detail ?? undefined}>
        {guard?.detail ?? "—"}
      </div>

      <div className="mt-auto flex flex-col gap-2">
        <Segmented<DisplayMode>
          stretch
          value={display?.mode ?? "physical"}
          onChange={(mode) => void onMode(mode)}
          options={[
            { value: "physical", label: "物理" },
            { value: "virtual", label: "虚拟" },
            { value: "privacy", label: "隐私" },
          ]}
        />

        {confirmMode ? (
          <div className="confirm">
            <span className="msg">
              {confirmMode === "privacy" ? "物理屏停止输出" : "切换会短暂断流"}
            </span>
            <Button size="sm" onClick={() => void onMode(confirmMode)}>
              确认
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmMode(null)}>
              取消
            </Button>
          </div>
        ) : null}

        {modeError ? <div className="inline-err">{modeError}</div> : null}

        <div className="spec-grid">
          <div className="spec">
            <span className="k">分辨率</span>
            <span className="v num">
              {primary?.width && primary?.height
                ? `${primary.width}×${primary.height}`
                : "—"}
            </span>
          </div>
          <div className="spec">
            <span className="k">刷新率</span>
            <span className="v num">{primary?.hz ? `${primary.hz} Hz` : "—"}</span>
          </div>
        </div>
      </div>
    </Card>
  );
}

/* 四个数据块：会话 / 传输路径 / 上行码率 / 延迟。 */
function MetricsRow() {
  const { state } = useConsole();
  useTick();
  const session = state?.session;
  const active = session?.active ?? false;
  const rtt = session?.metrics.rttMs ?? null;
  const rttTone: Tone =
    rtt == null ? "idle" : rtt < 60 ? "ok" : rtt < 120 ? "warn" : "danger";
  const elapsed = active ? elapsedSec(session?.since) : null;

  return (
    <>
      <Metric
        label="会话"
        value={active && session?.id != null ? `#${session.id}` : "—"}
        tone={active ? "ok" : "idle"}
        caption={active ? (session?.client ?? "已连接") : "—"}
        hint={active && elapsed != null ? fmtDuration(elapsed) : undefined}
        icon={<VideoCamera className="size-4" />}
        className="c3 rise d1"
      />
      <Metric
        label="传输路径"
        value={active ? pathLabel(session?.path ?? null) : "—"}
        tone={active ? pathTone(session?.path ?? null) : "idle"}
        valueTone={active ? pathTone(session?.path ?? null) : undefined}
        valueSize={22}
        caption={active ? "已建立" : "—"}
        hint={active ? (state?.network.nat?.class ?? undefined) : undefined}
        icon={<DataTransferBoth className="size-4" />}
        className="c3 rise d2"
      />
      <Metric
        label="上行码率"
        value={active ? fmtMbps(session?.metrics.bitrateKbps) : "—"}
        unit={active ? fmtMbpsUnit(session?.metrics.bitrateKbps) : undefined}
        tone={active ? "busy" : "idle"}
        valueTone={active ? "busy" : undefined}
        caption={active ? "编码输出" : "—"}
        hint={active ? `${fmtFps(session?.metrics.fps)} fps` : undefined}
        icon={<Activity className="size-4" />}
        className="c3 rise d2"
      />
      <Metric
        label="延迟"
        value={fmtLatency(rtt)}
        unit={rtt == null ? undefined : "ms"}
        tone={rttTone}
        valueTone={rtt == null ? undefined : rttTone}
        caption={rtt == null ? "—" : rtt < 60 ? "正常" : rtt < 120 ? "偏高" : "异常"}
        icon={<Timer className="size-4" />}
        className="c3 rise d3"
      />
    </>
  );
}

/* 链路趋势：码率 / 延迟分段 + 当前值 + 图表。 */
function LinkCard() {
  const { state } = useConsole();
  const [metric, setMetric] = useState<TrendMetric>("bitrate");
  const session = state?.session;
  const value =
    metric === "bitrate" ? session?.metrics.bitrateKbps : session?.metrics.rttMs;

  return (
    <Card className="c8 r2 rise d2">
      <CardHead
        title="链路"
        meta={session?.active ? `会话 ${session.id}` : undefined}
        extra={
          <>
            <span className="mono small num text-ink">
              {metric === "bitrate" ? fmtMbps(value) : fmtLatency(value)}
              <span className="muted">
                {" "}
                {metric === "bitrate" ? fmtMbpsUnit(value) : "ms"}
              </span>
            </span>
            <Segmented<TrendMetric>
              value={metric}
              onChange={setMetric}
              options={[
                { value: "bitrate", label: "码率" },
                { value: "rtt", label: "延迟" },
              ]}
            />
          </>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col">
        <TrendChart
          points={session?.metricsHistory ?? []}
          metric={metric}
          height={88}
        />
      </div>
    </Card>
  );
}

/* 事件流。 */
function EventsCard() {
  const { state } = useConsole();
  return (
    <Card className="c4 r2 rise d3">
      <CardHead
        title="事件"
        meta={state ? <span className="num">{state.events.length}</span> : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto" style={{ maxHeight: 124 }}>
        <EventFeed events={state?.events ?? []} limit={8} />
      </div>
    </Card>
  );
}

export function OverviewPage() {
  return (
    <div className="bento">
      <HeroCard />
      <DisplayCard />
      <MetricsRow />
      <LinkCard />
      <EventsCard />
      <ComponentsCard className="c12 rise d3" />
    </div>
  );
}
