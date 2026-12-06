import { useEffect, useRef, useState } from "react";
import {
  Activity,
  Antenna,
  Copy,
  Frame,
  LogOut,
  SmartphoneDevice,
  Timer,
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
  CardFoot,
  CardHead,
  EmptyRail,
  Metric,
  pathTone,
  Segmented,
  StatusDot,
  Tag,
  TONE,
} from "../components/ui";
import { DetailRow, Fact } from "../components/PageParts";
import { TrendChart, type TrendMetric } from "../components/TrendChart";

const ICON = { strokeWidth: 1.6 } as const;

/** 票据倒计时：<120s warn，<60s danger（UI-SPEC §5.15）。 */
function ticketTone(remainSec: number | null): Tone {
  if (remainSec == null) return "idle";
  if (remainSec < 60) return "danger";
  if (remainSec < 120) return "warn";
  return "busy";
}

function ticketBarClass(tone: Tone): string {
  if (tone === "danger") return "bar danger";
  if (tone === "warn") return "bar warn";
  if (tone === "ok" || tone === "busy") return "bar ok";
  return "bar";
}

/* ---------------- 会话主卡：唯一主状态载体（c8 r2） ---------------- */

function SessionHero() {
  const { state, act, pending } = useConsole();
  useTick();
  const session = state?.session;
  const active = session?.active ?? false;
  const path = session?.path ?? null;
  const display = state?.display;
  const primary = display?.monitors.find((m) => m.primary) ?? display?.monitors[0];
  const elapsed = active ? elapsedSec(session?.since) : null;
  const remain = active ? remainingSec(session?.expiresAt) : null;
  const total = elapsed != null && remain != null ? elapsed + remain : null;
  const pct = total && remain != null ? clamp((remain / total) * 100, 0, 100) : 0;
  const tone = ticketTone(remain);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmTimer = useRef(0);

  useEffect(() => () => window.clearTimeout(confirmTimer.current), []);
  useEffect(() => {
    if (!active) setConfirm(false);
  }, [active]);

  const askDisconnect = () => {
    setError(null);
    setConfirm(true);
    window.clearTimeout(confirmTimer.current);
    confirmTimer.current = window.setTimeout(() => setConfirm(false), 5000);
  };

  const onDisconnect = async () => {
    setConfirm(false);
    const result = await act("session/disconnect");
    if (result.error) setError(result.error.message || "断开失败");
  };

  const fps = active ? session?.metrics.fps : null;
  const rawClient = session?.client ?? "";
  const [clientName, ...clientRest] = rawClient.split(" · ");
  const clientDetail = clientRest.join(" · ");

  return (
    <Card variant="inverse" className="c8 r2 rise" tone={active ? pathTone(path) : "idle"}>
      <CardHead
        title="会话"
        meta={active ? <span className="mono">#{session?.id ?? "—"}</span> : undefined}
        extra={
          active ? (
            <>
              <Tag tone={pathTone(path)}>
                <StatusDot tone={pathTone(path)} />
                {pathLabel(path)}
              </Tag>
              <Button
                size="sm"
                variant="danger"
                loading={pending === "session/disconnect"}
                icon={<LogOut className="size-3.5" {...ICON} />}
                onClick={askDisconnect}
              >
                断开
              </Button>
            </>
          ) : (
            <StatusDot tone="idle" />
          )
        }
      />

      <div className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
        <div className="metric">
          <span className="label">主控</span>
          <span className="value" style={{ fontSize: 18 }}>
            {active ? (clientName || "—") : "—"}
          </span>
          <span className="foot">{active ? (clientDetail || "—") : "—"}</span>
        </div>
        <div className="metric">
          <span className="label">路径</span>
          <span
            className={`value ${active ? TONE[pathTone(path)].text : ""}`}
            style={{ fontSize: 18 }}
          >
            {active ? pathLabel(path) : "—"}
          </span>
          <span className="foot">{active ? (state?.network.nat?.class ?? "—") : "—"}</span>
        </div>
        <div className="metric">
          <span className="label">已持续</span>
          <span className="value num" style={{ fontSize: 18 }}>
            {fmtDuration(elapsed)}
          </span>
          <span className="foot">{active ? `${fmtClockMin(session?.since)} 起` : "—"}</span>
        </div>
        <div className="metric">
          <span className="label">分辨率</span>
          <span className="value num" style={{ fontSize: 18 }}>
            {primary?.width && primary?.height ? `${primary.width}×${primary.height}` : "—"}
          </span>
          <span className="foot">
            {primary
              ? `${primary.hz ?? "—"} Hz · ${fmtFps(fps)} fps`
              : "—"}
          </span>
        </div>
      </div>

      {active ? (
        <div className="mt-auto flex flex-col gap-1.5">
          <div className="flex items-baseline gap-2.5">
            <span className="caption muted">票据</span>
            <span className={`mono num text-[20px] font-semibold ${TONE[tone].text}`}>
              {fmtDuration(remain)}
            </span>
            <span className="spacer flex-1" />
            <span className="caption muted num">
              {remain != null && total ? `剩余 ${Math.round(pct)}%` : "—"}
            </span>
          </div>
          {remain != null ? (
            <div
              className={ticketBarClass(tone)}
              role="progressbar"
              aria-label="票据倒计时"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(pct)}
            >
              <i style={{ width: `${pct}%` }} />
            </div>
          ) : (
            <div className="empty" style={{ minHeight: 8 }} />
          )}

          {confirm ? (
            <div className="confirm danger">
              <span className="msg">将断开当前会话</span>
              <Button
                size="sm"
                variant="danger"
                loading={pending === "session/disconnect"}
                onClick={() => void onDisconnect()}
              >
                确认断开
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
                取消
              </Button>
            </div>
          ) : null}

          {error ? <div className="inline-err">{error}</div> : null}

          <div className="meta-strip pt-1">
            <Fact label="建立" value={fmtClockMin(session?.since)} />
            <Fact label="到期" value={fmtClockMin(session?.expiresAt)} />
            <Fact label="路径" value={pathLabel(path)} tone={pathTone(path)} />
          </div>
        </div>
      ) : (
        <div className="mt-auto flex min-h-[92px] items-center">
          <EmptyRail />
        </div>
      )}
    </Card>
  );
}

/* ---------------- 路径与 NAT（c4 r2） ---------------- */

function PathCard() {
  const { state } = useConsole();
  const session = state?.session;
  const active = session?.active ?? false;
  const path = session?.path ?? null;
  const nat = state?.network.nat;
  const hostName = state?.host.name ?? "—";
  const linkState =
    path === "relay" ? "relay" : path === null ? "idle" : "direct";

  return (
    <Card className="c4 r2 rise d1">
      <CardHead
        title="路径"
        meta={active ? `#${session?.id ?? "—"}` : undefined}
        extra={
          <Tag tone={nat?.class ? "busy" : "idle"}>{nat?.class ?? "—"}</Tag>
        }
      />

      <div
        className="topo"
        style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}
      >
        <div className={`node ${active ? "on" : ""}`}>
          <span className="n">{active ? (session?.client ?? "—") : "—"}</span>
          <span className="s">主控</span>
        </div>
        <div
          className="link"
          data-state={linkState}
          style={{ flexDirection: "row", justifyContent: "center", gap: 8 }}
        >
          <span className="wire" style={{ width: 2, height: 16 }} />
          <span>{active ? pathLabel(path) : "—"}</span>
        </div>
        <div className="node on">
          <span className="n">{hostName}</span>
          <span className="s">
            被控端 · <span className="num">{state?.host.port ?? "—"}</span>
          </span>
        </div>
      </div>

      <div className="mt-auto flex flex-col">
        <DetailRow label="路径">
          {active ? (
            <span className={`inline-flex items-center gap-1.5 ${TONE[pathTone(path)].text}`}>
              <StatusDot tone={pathTone(path)} />
              {pathLabel(path)}
            </span>
          ) : (
            "—"
          )}
        </DetailRow>
        <DetailRow label="NAT">
          <span className="mono">{nat?.class ?? "—"}</span>
        </DetailRow>
        <DetailRow label="检测时间">{fmtClock(nat?.checkedAt)}</DetailRow>
        <DetailRow label="来源">
          <span className="mono">{nat?.source ?? "—"}</span>
        </DetailRow>
      </div>
    </Card>
  );
}

/* ---------------- 四个数据块：码率 / 延迟 / 帧率 / 丢包 ---------------- */

function SessionStats() {
  const { state } = useConsole();
  useTick();
  const session = state?.session;
  const active = session?.active ?? false;
  const rtt = session?.metrics.rttMs ?? null;
  const rttTone: Tone =
    rtt == null ? "idle" : rtt < 60 ? "ok" : rtt < 120 ? "warn" : "danger";
  const bitrate = session?.metrics.bitrateKbps ?? null;

  return (
    <>
      <Metric
        label="码率"
        value={active ? fmtMbps(bitrate) : "—"}
        unit={active ? fmtMbpsUnit(bitrate) : undefined}
        tone={active ? "busy" : "idle"}
        valueTone={active ? "busy" : undefined}
        caption={active ? "上行" : "—"}
        icon={<Activity className="size-4" />}
        className="c3 rise d1"
      />
      <Metric
        label="延迟"
        value={fmtLatency(rtt)}
        unit={rtt == null ? undefined : "ms"}
        tone={rttTone}
        valueTone={rtt == null ? undefined : rttTone}
        caption={rtt == null ? "—" : rtt < 60 ? "正常" : rtt < 120 ? "偏高" : "异常"}
        icon={<Timer className="size-4" />}
        className="c3 rise d2"
      />
      <Metric
        label="帧率"
        value={active ? fmtFps(session?.metrics.fps) : "—"}
        unit={active ? "fps" : undefined}
        tone={active ? "busy" : "idle"}
        valueTone={active ? "busy" : undefined}
        caption={active ? "编码" : "—"}
        icon={<Frame className="size-4" />}
        className="c3 rise d2"
      />
      <Metric
        label="丢包"
        value="—"
        caption="—"
        icon={<Antenna className="size-4" />}
        className="c3 rise d3"
      />
    </>
  );
}

/* ---------------- 链路趋势（c8 r2） ---------------- */

function LinkCard() {
  const { state } = useConsole();
  const [metric, setMetric] = useState<TrendMetric>("bitrate");
  const session = state?.session;
  const value = metric === "bitrate" ? session?.metrics.bitrateKbps : session?.metrics.rttMs;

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
        <TrendChart points={session?.metricsHistory ?? []} metric={metric} height={120} />
      </div>
    </Card>
  );
}

/* ---------------- 路径证据（c4 r2，带复制） ---------------- */

function EvidenceCard() {
  const { state } = useConsole();
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);
  const agentEvents = (state?.events ?? [])
    .filter((event) => event.source === "agent")
    .slice(0, 6);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const onCopy = async () => {
    const text = agentEvents
      .slice()
      .reverse()
      .map((event) => `${fmtClock(event.ts)} [${event.level}] ${event.message}`)
      .join("\n");
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Card className="c4 r2 rise d3">
      <CardHead
        title="路径证据"
        meta={state ? <span className="num">{agentEvents.length}</span> : undefined}
        extra={<span className="num caption muted">{state ? fmtClock(state.updatedAt) : "—"}</span>}
      />
      {agentEvents.length === 0 ? (
        <EmptyRail />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
          {agentEvents.map((event, index) => (
            <div key={`${event.ts}-${index}`} className="flex min-w-0 items-baseline gap-2">
              <span className="time num tiny muted shrink-0">{fmtClock(event.ts)}</span>
              <span
                className="mono truncate text-[11.5px] leading-[1.5] text-body"
                title={event.message}
              >
                {event.message}
              </span>
            </div>
          ))}
        </div>
      )}
      <CardFoot>
        <Button
          size="sm"
          variant="ghost"
          icon={<Copy className="size-3.5" {...ICON} />}
          disabled={agentEvents.length === 0}
          onClick={() => void onCopy()}
        >
          {copied ? "已复制" : "复制"}
        </Button>
        <span className="spacer flex-1" />
        <Tag tone="idle">
          <SmartphoneDevice className="size-3" {...ICON} />
          agent
        </Tag>
      </CardFoot>
    </Card>
  );
}

export function SessionPage() {
  return (
    <div className="bento">
      <SessionHero />
      <PathCard />
      <SessionStats />
      <LinkCard />
      <EvidenceCard />
    </div>
  );
}
