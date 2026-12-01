import { useEffect, useRef, useState } from "react";
import {
  Activity,
  DataTransferBoth,
  LogOut,
  SmartphoneDevice,
  Timer,
  VideoCamera,
} from "iconoir-react";
import { useConsole, useTick } from "../lib/store";
import {
  clamp,
  elapsedSec,
  fmtClock,
  fmtClockMin,
  fmtDuration,
  fmtFps,
  fmtLatency,
  fmtMbps,
  fmtMbpsUnit,
  pathLabel,
  remainingSec,
} from "../lib/format";
import type { Tone } from "../components/ui";
import {
  Button,
  Card,
  CardHead,
  EmptyRail,
  pathTone,
  Segmented,
  Stat,
  StatusDot,
  Tag,
  TONE,
} from "../components/ui";
import { DetailRow, Fact } from "../components/PageParts";
import { EventFeed } from "../components/EventFeed";
import { TrendChart, type TrendMetric } from "../components/TrendChart";

const ICON = { strokeWidth: 1.6 } as const;

function ticketTone(remainSec: number | null): Tone {
  if (remainSec == null) return "idle";
  if (remainSec <= 0) return "danger";
  if (remainSec < 60) return "warn";
  return "busy";
}

function SessionHero() {
  const { state } = useConsole();
  useTick();
  const session = state?.session;
  const active = session?.active ?? false;
  const path = session?.path ?? null;
  const elapsed = active ? elapsedSec(session?.since) : null;
  const remain = active ? remainingSec(session?.expiresAt) : null;
  const total = elapsed != null && remain != null ? elapsed + remain : null;
  const pct = total && remain != null ? clamp((remain / total) * 100, 0, 100) : 0;
  const tone = ticketTone(remain);

  return (
    <Card className="col-span-12 flex flex-col xl:col-span-8">
      <CardHead
        title="会话"
        meta={active ? `#${session?.id ?? "—"}` : undefined}
        extra={
          active ? (
            <Tag tone={pathTone(path)}>{pathLabel(path)}</Tag>
          ) : (
            <StatusDot tone="idle" />
          )
        }
      />
      {active ? (
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <div className="num font-mono text-[26px] font-semibold leading-none tracking-tight text-ink">
                #{session?.id ?? "—"}
              </div>
              <div className="mt-2.5 flex min-w-0 items-center gap-1.5 text-[12px] text-body">
                <SmartphoneDevice className="size-3.5 shrink-0 text-dim" {...ICON} />
                <span className="truncate">{session?.client ?? "—"}</span>
              </div>
            </div>

            <div className="flex items-end gap-6">
              <div className="text-right">
                <div className="text-[10px] leading-3 text-muted">已持续</div>
                <div className="num mt-1.5 font-mono text-[20px] font-semibold leading-none tracking-tight text-ink">
                  {fmtDuration(elapsed)}
                </div>
              </div>
              <div className="w-[104px]">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[10px] leading-3 text-muted">票据</span>
                  <span className={`num font-mono text-[13px] font-medium ${TONE[tone].text}`}>
                    {fmtDuration(remain)}
                  </span>
                </div>
                <div className="mt-1.5 h-[2px] w-full overflow-hidden rounded-[1px] bg-sunken">
                  <div
                    className={`h-full ${TONE[tone].bar} transition-[width] duration-500`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="mt-auto grid grid-cols-3 gap-3 border-t border-hairline/80 pt-2.5">
            <Fact label="建立" value={fmtClockMin(session?.since)} />
            <Fact label="到期" value={fmtClockMin(session?.expiresAt)} />
            <Fact label="路径" value={pathLabel(path)} tone={pathTone(path)} />
          </div>
        </div>
      ) : (
        <div className="flex min-h-[112px] items-center px-4 pb-4">
          <EmptyRail />
        </div>
      )}
    </Card>
  );
}

function PathCard() {
  const { state, act, pending } = useConsole();
  const session = state?.session;
  const active = session?.active ?? false;
  const path = session?.path ?? null;
  const nat = state?.network.nat;
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmTimer = useRef(0);

  useEffect(() => () => window.clearTimeout(confirmTimer.current), []);
  useEffect(() => {
    if (!active) setConfirm(false);
  }, [active]);

  const onDisconnect = async () => {
    setError(null);
    const result = await act("session/disconnect");
    setConfirm(false);
    if (result.error) setError(result.error.message || "断开失败");
  };

  return (
    <Card className="col-span-12 xl:col-span-4">
      <CardHead
        title="路径"
        extra={
          active ? (
            <span className="num font-mono text-[11px] text-muted">#{session?.id ?? "—"}</span>
          ) : null
        }
      />
      <div className="px-4 pb-4">
        <div className="mt-0.5 divide-y divide-hairline/70 border-y border-hairline/80">
          <DetailRow label="路径">
            {active ? (
              <span
                className={`inline-flex items-center gap-1.5 ${TONE[pathTone(path)].text}`}
              >
                <StatusDot tone={pathTone(path)} />
                {pathLabel(path)}
              </span>
            ) : (
              "—"
            )}
          </DetailRow>
          <DetailRow label="NAT" mono>
            {nat?.class ?? "—"}
          </DetailRow>
          <DetailRow label="检测源" mono>
            {nat?.source ?? "—"}
          </DetailRow>
        </div>

        <div className="mt-3 flex h-8 items-center justify-end gap-2">
          {error ? <span className="mr-auto text-[11px] text-danger">{error}</span> : null}
          <Button
            size="sm"
            variant="danger"
            disabled={!active}
            loading={pending === "session/disconnect"}
            icon={!confirm ? <LogOut className="size-3.5" {...ICON} /> : undefined}
            onClick={() => {
              if (!active) return;
              if (!confirm) {
                setError(null);
                setConfirm(true);
                window.clearTimeout(confirmTimer.current);
                confirmTimer.current = window.setTimeout(() => setConfirm(false), 4000);
                return;
              }
              void onDisconnect();
            }}
          >
            {confirm ? "确认断开" : "断开会话"}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function SessionStats() {
  const { state } = useConsole();
  useTick();
  const session = state?.session;
  const active = session?.active ?? false;
  const rtt = session?.metrics.rttMs ?? null;
  const rttTone = rtt == null ? "idle" : rtt < 60 ? "ok" : rtt < 120 ? "warn" : "danger";
  const bitrate = session?.metrics.bitrateKbps ?? null;

  return (
    <div className="col-span-12 grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Stat
        label="码率"
        value={active ? fmtMbps(bitrate) : "—"}
        unit={active ? fmtMbpsUnit(bitrate) : undefined}
        tone={active ? "busy" : "idle"}
        caption={active ? "上行" : "—"}
        icon={<Activity className="size-3.5" {...ICON} />}
      />
      <Stat
        label="延迟"
        value={fmtLatency(rtt)}
        unit={rtt == null ? undefined : "ms"}
        tone={rttTone}
        caption={rtt == null ? "—" : rtt < 60 ? "正常" : rtt < 120 ? "偏高" : "异常"}
        icon={<Timer className="size-3.5" {...ICON} />}
      />
      <Stat
        label="帧率"
        value={active ? fmtFps(session?.metrics.fps) : "—"}
        unit={active ? "fps" : undefined}
        tone={active ? "busy" : "idle"}
        caption={active ? "编码" : "—"}
        icon={<VideoCamera className="size-3.5" {...ICON} />}
      />
      <Stat
        label="路径"
        value={active ? pathLabel(session?.path ?? null) : "—"}
        tone={active ? pathTone(session?.path ?? null) : "idle"}
        caption={active ? (session?.client ?? "—") : "—"}
        hint={state?.network.nat?.class ?? undefined}
        icon={<DataTransferBoth className="size-3.5" {...ICON} />}
      />
    </div>
  );
}

function TrendCard() {
  const { state } = useConsole();
  const [metric, setMetric] = useState<TrendMetric>("bitrate");
  const session = state?.session;
  const value = metric === "bitrate" ? session?.metrics.bitrateKbps : session?.metrics.rttMs;

  return (
    <Card className="col-span-12 flex flex-col">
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

function EvidenceCard() {
  const { state } = useConsole();
  const agentEvents = (state?.events ?? []).filter((event) => event.source === "agent");
  return (
    <Card className="col-span-12">
      <CardHead
        title="路径证据"
        meta={state ? `${agentEvents.length}` : undefined}
        extra={
          <span className="num text-[10px] text-muted">
            {state ? fmtClock(state.updatedAt) : "—"}
          </span>
        }
      />
      <div className="max-h-[210px] min-h-[92px] overflow-y-auto">
        <EventFeed events={agentEvents} limit={6} />
      </div>
    </Card>
  );
}

export function SessionPage() {
  return (
    <div className="grid grid-cols-12 gap-3">
      <SessionHero />
      <PathCard />
      <SessionStats />
      <TrendCard />
      <EvidenceCard />
    </div>
  );
}
