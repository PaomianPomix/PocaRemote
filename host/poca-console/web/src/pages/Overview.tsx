import { useState } from "react";
import {
  Activity,
  DataTransferBoth,
  Refresh,
  Timer,
  VideoCamera,
} from "iconoir-react";
import { useConsole, useTick } from "../lib/store";
import type { DisplayMode, Phase, SessionPath } from "../lib/types";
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
  phaseLabel,
  phaseTone,
  pathTone,
  Segmented,
  Stat,
  StatusDot,
  Tag,
  TONE,
} from "../components/ui";
import { EventFeed } from "../components/EventFeed";
import { ComponentsCard } from "../components/ComponentTable";
import { Fact } from "../components/PageParts";
import { TrendChart, type TrendMetric } from "../components/TrendChart";

const PHASE_STEPS: { id: Phase; label: string }[] = [
  { id: "idle", label: "离线" },
  { id: "starting", label: "启动" },
  { id: "online", label: "在线" },
  { id: "stopping", label: "停止" },
];

function PhaseRail({ phase }: { phase: Phase }) {
  const tone = phaseTone(phase);
  const activeIndex = PHASE_STEPS.findIndex((step) => step.id === phase);
  return (
    <div className="flex items-start gap-1.5">
      {PHASE_STEPS.map((step, index) => {
        const active = index === activeIndex;
        const passed = activeIndex >= 0 && index < activeIndex;
        return (
          <div key={step.id} className="flex-1">
            <div
              className={`h-[3px] rounded-[1px] transition-colors duration-200 ${
                active
                  ? TONE[tone].bar
                  : passed
                    ? "bg-water-1"
                    : "bg-sunken"
              }`}
            />
            <div
              className={`mt-1.5 text-[10px] leading-none ${
                active ? TONE[tone].text : "text-muted"
              }`}
            >
              {step.label}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function HeroCard() {
  const { state, source } = useConsole();
  const phase = state?.host.phase ?? "idle";
  const tone = phaseTone(phase);
  const busy = phase === "starting" || phase === "stopping";
  const service = state?.host.service;

  return (
    <Card className="col-span-12 xl:col-span-8">
      <CardHead
        title="被控端"
        meta={state?.host.enrolled?.name ?? state?.host.name}
        extra={
          <span className="flex items-center gap-1.5">
            <StatusDot tone={service?.reachable ? "ok" : "danger"} />
            <span className="font-mono text-[11px] text-dim">
              {service?.url?.replace(/^https?:\/\//, "") ?? "—"}
            </span>
            {service?.version ? (
              <span className="num text-[10px] text-muted">{service.version}</span>
            ) : null}
          </span>
        }
      />
      <div className="px-4 pb-4">
        <div className="flex items-end justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span
                className={`size-2.5 rounded-full ${TONE[tone].dot} ${
                  busy ? "pulse-dot" : ""
                }`}
              />
              <span
                className={`text-[26px] font-semibold leading-none tracking-tight ${
                  tone === "idle" ? "text-ink" : TONE[tone].text
                }`}
              >
                {phaseLabel(phase)}
              </span>
            </div>
            <div className="mt-2.5 flex min-w-0 items-center gap-2 text-[12px] text-dim">
              <span className="truncate font-mono text-[11px] text-body">
                {state?.host.name ?? "—"}
              </span>
              <span className="text-line2">/</span>
              <span className="num">端口 {state?.host.port ?? "—"}</span>
              {source === "offline" ? (
                <Tag tone="danger">未连接</Tag>
              ) : state?.session.active ? (
                <Tag tone={pathTone(state.session.path)}>
                  会话 {state.session.id}
                </Tag>
              ) : null}
            </div>
          </div>
          <div className="hidden text-right sm:block">
            <div className="text-[10px] leading-3 text-muted">服务延迟</div>
            <div className="mt-1 flex items-baseline justify-end gap-1">
              <span className="num text-[16px] font-semibold leading-none text-ink">
                {fmtLatency(service?.latencyMs)}
              </span>
              <span className="text-[10px] text-muted">ms</span>
            </div>
          </div>
        </div>

        <div className="mt-4">
          <PhaseRail phase={phase} />
        </div>

        <div className="mt-3 grid grid-cols-3 gap-3 border-t border-hairline/80 pt-2.5">
          <Fact
            label="设备 ID"
            value={shortId(state?.host.enrolled?.deviceId)}
            mono
          />
          <Fact
            label="服务端版本"
            value={service?.version ?? "—"}
          />
          <Fact
            label="刷新时间"
            value={state ? fmtClock(state.updatedAt) : "—"}
          />
        </div>
      </div>
    </Card>
  );
}

function DisplayCard() {
  const { state, act, pending } = useConsole();
  const display = state?.display;
  const guard = state?.components.find((c) => c.id === "guard");
  const online = state?.host.phase === "online";
  const [confirmMode, setConfirmMode] = useState<DisplayMode | null>(null);
  const [modeError, setModeError] = useState<string | null>(null);
  const primary = display?.monitors.find((m) => m.primary) ?? display?.monitors[0];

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
    <Card className="col-span-12 xl:col-span-4">
      <CardHead
        title="虚拟屏"
        extra={
          <Button
            size="sm"
            variant="ghost"
            loading={pending === "guard/probe"}
            icon={<Refresh className="size-3" />}
            onClick={() => void act("guard/probe")}
          >
            探测
          </Button>
        }
      />
      <div className="px-4 pb-4">
        <div className="flex items-center gap-2">
          <StatusDot tone={display?.guardReady ? "ok" : "warn"} />
          <span className="text-[13px] font-medium text-ink">
            {display?.guardReady ? "就绪" : "未就绪"}
          </span>
          <span className="flex items-center gap-1.5">
            {!online && (display?.mode ?? "physical") !== "physical" ? (
              <Tag tone="busy">待启动</Tag>
            ) : null}
            <span className="num text-[10px] text-muted">显示器 {display?.monitors.length ?? 0}</span>
          </span>
        </div>
        <div
          className="mt-1.5 line-clamp-2 font-mono text-[10px] leading-4 text-muted"
          title={guard?.detail ?? undefined}
        >
          {guard?.detail ?? "—"}
        </div>

        <div className="mt-3">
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
            <div className="mt-2 flex items-center gap-2 rounded-control bg-warn-bg px-2 py-1.5">
              <span className="flex-1 text-[11px] leading-4 text-warn">
                {confirmMode === "privacy" ? "物理屏停止输出" : "切换会短暂断流"}
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void onMode(confirmMode)}
              >
                确认
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setConfirmMode(null)}
              >
                取消
              </Button>
            </div>
          ) : null}
          {modeError ? (
            <div className="mt-1 text-[11px] text-danger">{modeError}</div>
          ) : null}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-control bg-subtle px-2.5 py-2">
            <div className="text-[10px] leading-3 text-muted">分辨率</div>
            <div className="num mt-1 text-[12px] leading-4 text-body">
              {primary?.width && primary?.height
                ? `${primary.width}×${primary.height}`
                : "—"}
            </div>
          </div>
          <div className="rounded-control bg-subtle px-2.5 py-2">
            <div className="text-[10px] leading-3 text-muted">刷新率</div>
            <div className="num mt-1 text-[12px] leading-4 text-body">
              {primary?.hz ? `${primary.hz} Hz` : "—"}
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}

function StatsRow() {
  const { state } = useConsole();
  useTick();
  const session = state?.session;
  const active = session?.active ?? false;
  const rtt = session?.metrics.rttMs ?? null;
  const rttTone = rtt == null ? "idle" : rtt < 60 ? "ok" : rtt < 120 ? "warn" : "danger";
  const elapsed = active ? elapsedSec(session?.since) : null;

  return (
    <div className="col-span-12 grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Stat
        label="会话"
        value={active ? `#${session?.id}` : "—"}
        tone={active ? "ok" : "idle"}
        caption={active ? (session?.client ?? "已连接") : "无会话"}
        hint={active ? fmtDuration(elapsed) : undefined}
        icon={<VideoCamera className="size-3.5" />}
      />
      <Stat
        label="传输路径"
        value={active ? pathLabel(session?.path as SessionPath) : "—"}
        tone={active ? pathTone(session?.path ?? null) : "idle"}
        caption={active ? "已建立" : "—"}
        hint={state?.network.nat?.class ?? undefined}
        icon={<DataTransferBoth className="size-3.5" />}
      />
      <Stat
        label="上行码率"
        value={active ? fmtMbps(session?.metrics.bitrateKbps) : "—"}
        unit={active ? fmtMbpsUnit(session?.metrics.bitrateKbps) : undefined}
        tone={active ? "busy" : "idle"}
        caption={active ? "编码输出" : "—"}
        hint={active ? `${fmtFps(session?.metrics.fps)} fps` : undefined}
        icon={<Activity className="size-3.5" />}
      />
      <Stat
        label="延迟"
        value={fmtLatency(rtt)}
        unit={rtt == null ? undefined : "ms"}
        tone={rttTone}
        caption={rtt == null ? "—" : rtt < 60 ? "正常" : rtt < 120 ? "偏高" : "异常"}
        icon={<Timer className="size-3.5" />}
      />
    </div>
  );
}

function LinkCard() {
  const { state } = useConsole();
  const [metric, setMetric] = useState<TrendMetric>("bitrate");
  const session = state?.session;
  const value = metric === "bitrate" ? session?.metrics.bitrateKbps : session?.metrics.rttMs;

  return (
    <Card className="col-span-12 flex flex-col xl:col-span-8">
      <CardHead
        title="链路"
        meta={session?.active ? `会话 ${session.id}` : undefined}
        extra={
          <>
            <span className="num text-[13px] font-semibold text-ink">
              {metric === "bitrate" ? fmtMbps(value) : fmtLatency(value)}
            </span>
            <span className="text-[10px] text-muted">
              {metric === "bitrate" ? fmtMbpsUnit(value) : "ms"}
            </span>
            <Segmented<TrendMetric>
              className="ml-1.5"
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
      <div className="min-h-0 flex-1 px-4 pb-3">
        <TrendChart points={session?.metricsHistory ?? []} metric={metric} height={120} />
      </div>
    </Card>
  );
}

function EventsCard() {
  const { state } = useConsole();
  return (
    <Card className="col-span-12 flex flex-col xl:col-span-4">
      <CardHead
        title="事件"
        meta={state ? `${state.events.length}` : undefined}
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <EventFeed events={state?.events ?? []} limit={7} />
      </div>
    </Card>
  );
}

export function OverviewPage() {
  return (
    <div className="grid grid-cols-12 gap-3">
      <HeroCard />
      <DisplayCard />
      <StatsRow />
      <LinkCard />
      <EventsCard />
      <ComponentsCard className="col-span-12" />
    </div>
  );
}
