import { Network, Refresh } from "iconoir-react";
import { useConsole } from "../lib/store";
import type { SessionPath } from "../lib/types";
import { fmtAgo, fmtClock, fmtLatency, pathLabel } from "../lib/format";
import {
  Button,
  Card,
  CardHead,
  pathTone,
  StatusDot,
  Tag,
  TONE,
  type Tone,
} from "../components/ui";
import { DetailRow, EmptyRow, MiniFact, rowBar } from "../components/PageParts";

const ICON = { strokeWidth: 1.6 } as const;

const PORT_PURPOSE: Record<number, string> = {
  47984: "HTTPS",
  47989: "HTTP",
  47990: "Web UI",
  47998: "视频",
  47999: "音频",
  48000: "输入",
  41200: "打洞",
};

function pathWireState(path: SessionPath): "direct" | "relay" | "idle" {
  if (path === "relay") return "relay";
  if (path === null) return "idle";
  return "direct";
}

/* ---------------- 服务端：可达性 / 延迟 / 版本 / 重新探测 ---------------- */

function ServiceCard() {
  const { state, act, pending } = useConsole();
  const service = state?.host.service;
  const reachable = service?.reachable ?? false;
  const tone: Tone = reachable ? "ok" : "danger";

  return (
    <Card className="c4 rise" tone={tone}>
      <CardHead
        title="服务端"
        meta={service?.version ?? undefined}
        extra={
          <Button
            size="sm"
            variant="ghost"
            loading={pending === "service/check"}
            icon={<Refresh className="size-3.5" {...ICON} />}
            onClick={() => void act("service/check")}
          >
            重新探测
          </Button>
        }
      />

      <div className="flex items-center gap-2">
        <StatusDot tone={tone} />
        <span className={`heading ${reachable ? "tone-ok" : "tone-danger"}`}>
          {reachable ? "可达" : "不可达"}
        </span>
        <span className="num caption muted ml-auto">{fmtAgo(service?.checkedAt)}</span>
      </div>

      <div
        className="mono truncate text-[11px] leading-4 text-muted"
        title={service?.url ?? undefined}
      >
        {service?.url?.replace(/^https?:\/\//, "") ?? "—"}
      </div>

      <div className="metric mt-auto">
        <span className={`value num ${reachable ? "text-ink" : "text-muted"}`}>
          {fmtLatency(service?.latencyMs)}
          {service?.latencyMs != null ? <span className="unit">ms</span> : null}
        </span>
        <span className="foot">
          <StatusDot tone={tone} />
          版本
          <span className="mono num">{service?.version ?? "—"}</span>
          <span className="num ml-auto">{fmtClock(service?.checkedAt)}</span>
        </span>
      </div>
    </Card>
  );
}

/* ---------------- 地址：局域网列表 + 公网 ---------------- */

function AddressCard() {
  const { state } = useConsole();
  const lan = state?.network.lan ?? [];
  const publicIp = state?.network.publicIp ?? null;

  return (
    <Card className="c4 rise d1" tone={lan.length > 0 ? "ok" : "idle"}>
      <CardHead
        title="局域网"
        meta={state ? <span className="num">{lan.length}</span> : undefined}
        extra={<Network className="size-4 text-muted" />}
      />

      <div className="flex min-h-0 flex-1 flex-col gap-1.5">
        {lan.length === 0 ? (
          <div className="empty" style={{ minHeight: 56 }} />
        ) : (
          lan.map((address) => (
            <div
              key={`${address.iface}-${address.ip}`}
              className="flex items-center justify-between gap-2 rounded-control bg-subtle px-2.5 py-1.5"
            >
              <span className="min-w-0 truncate text-[12px] text-dim" title={address.iface}>
                {address.iface}
              </span>
              <span className="num mono shrink-0 text-[12px] text-ink">
                {address.ip}
                {address.prefix != null ? `/${address.prefix}` : ""}
              </span>
            </div>
          ))
        )}
      </div>

      <div className="flex flex-col">
        <DetailRow label="公网">
          <span className="mono">{publicIp ?? "—"}</span>
        </DetailRow>
      </div>
    </Card>
  );
}

/* ---------------- NAT：类别 / 检测时间 / 来源 ---------------- */

function NatCard() {
  const { state } = useConsole();
  const nat = state?.network.nat;
  const session = state?.session;
  const active = session?.active ?? false;

  return (
    <Card className="c4 rise d2" tone={nat?.class ? "busy" : "idle"}>
      <CardHead
        title="NAT"
        meta={nat?.checkedAt ? fmtAgo(nat.checkedAt) : undefined}
        extra={
          active ? (
            <Tag tone={pathTone(session?.path ?? null)}>{pathLabel(session?.path ?? null)}</Tag>
          ) : undefined
        }
      />

      <div className="flex items-center gap-2">
        <StatusDot tone={nat?.class ? "busy" : "idle"} />
        <span
          className={`min-w-0 truncate font-mono text-[18px] font-semibold leading-none ${
            nat?.class ? "text-ink" : "text-muted"
          }`}
        >
          {nat?.class ?? "—"}
        </span>
      </div>

      <div className="mt-auto flex flex-col">
        <DetailRow label="检测时间">{fmtClock(nat?.checkedAt)}</DetailRow>
        <DetailRow label="来源">
          <span className="mono">{nat?.source ?? "—"}</span>
        </DetailRow>
      </div>
    </Card>
  );
}

/* ---------------- 传输路径：主控 / 打洞端口 / 本机端口 + 事实 ---------------- */

function TransportCard() {
  const { state } = useConsole();
  const session = state?.session;
  const active = session?.active ?? false;
  const path = session?.path ?? null;
  const punched = (state?.network.listening.udp ?? []).includes(41200);
  const hostPort = state?.host.port;
  const wireState = pathWireState(path);
  const latency =
    active && session?.metrics.rttMs != null ? `${fmtLatency(session.metrics.rttMs)} ms` : "—";

  return (
    <Card className="c8 r2 rise d2">
      <CardHead
        title="传输路径"
        meta={active ? <span className="mono">会话 {session?.id ?? "—"}</span> : undefined}
        extra={
          <span className="num caption muted">{state ? fmtClock(state.updatedAt) : "—"}</span>
        }
      />

      <div className="flex min-h-0 flex-1 flex-col justify-center gap-4">
        <div className="topo">
          <div className={`node ${active ? "on" : ""}`}>
            <span className="n">{active ? (session?.client ?? "—") : "—"}</span>
            <span className="s">
              主控
              {active ? (
                <>
                  {" · "}
                  <span className={`mono ${TONE[pathTone(path)].text}`}>{pathLabel(path)}</span>
                </>
              ) : null}
            </span>
          </div>

          <div className="link" data-state={wireState}>
            <span className="wire" />
            <span>{active ? pathLabel(path) : "—"}</span>
          </div>

          <div className={`node ${punched ? "on" : ""}`}>
            <span className="n num mono">41200</span>
            <span className="s">
              打洞端口 · <span className="num">{punched ? "监听" : "关闭"}</span>
            </span>
          </div>

          <div className="link" data-state={punched ? "direct" : "idle"}>
            <span className="wire" />
            <span>{punched ? "UDP" : "—"}</span>
          </div>

          <div className="node on">
            <span className="n num mono">{hostPort ?? "—"}</span>
            <span className="s truncate">本机端口 · {state?.host.name ?? "—"}</span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 border-t border-hairline/80 pt-3 sm:grid-cols-4">
          <MiniFact
            label="路径"
            value={active ? pathLabel(path) : "—"}
            tone={active ? pathTone(path) : "idle"}
          />
          <MiniFact label="延迟" value={latency} />
          <MiniFact label="NAT" value={state?.network.nat?.class ?? "—"} mono />
          <MiniFact
            label="打洞端口"
            value={punched ? "监听" : "关闭"}
            tone={punched ? "busy" : "idle"}
          />
        </div>
      </div>
    </Card>
  );
}

/* ---------------- TCP / UDP 端口表 ---------------- */

function PortTable() {
  const { state } = useConsole();
  const network = state?.network;
  const listening = network?.listening ?? { tcp: [], udp: [] };
  const rows = [
    ...(network?.ports.tcp ?? []).map((port) => ({
      port,
      proto: "TCP",
      listening: (listening.tcp ?? []).includes(port),
    })),
    ...(network?.ports.udp ?? []).map((port) => ({
      port,
      proto: "UDP",
      listening: (listening.udp ?? []).includes(port),
    })),
  ].sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto));
  const listeningCount = rows.filter((row) => row.listening).length;
  const other = network?.otherListening;

  return (
    <Card className="c4 r2 rise d3">
      <CardHead
        title="端口"
        meta={state ? <span className="num">{listeningCount}/{rows.length}</span> : undefined}
        extra={
          <span className="num caption muted">{state ? fmtClock(state.updatedAt) : "—"}</span>
        }
      />

      <div className="min-h-0 flex-1 overflow-x-auto">
        <table className="tbl">
          <thead>
            <tr>
              <th>端口</th>
              <th>协议</th>
              <th>状态</th>
              <th>用途</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <EmptyRow colSpan={4} />
            ) : (
              rows.map((row) => (
                <tr
                  key={`${row.proto}-${row.port}`}
                  className={rowBar(row.listening ? "ok" : null)}
                >
                  <td className={`num mono ${row.listening ? "text-ink" : "text-muted"}`}>
                    {row.port}
                  </td>
                  <td className={`mono text-[11px] ${row.listening ? "text-dim" : "text-muted"}`}>
                    {row.proto}
                  </td>
                  <td>
                    <span className="flex items-center gap-1.5">
                      <StatusDot tone={row.listening ? "ok" : "idle"} />
                      <span className={row.listening ? "tone-ok" : "muted"}>
                        {row.listening ? "监听中" : "未监听"}
                      </span>
                    </span>
                  </td>
                  <td className={row.listening ? "text-body" : "text-muted"}>
                    {PORT_PURPOSE[row.port] ?? "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {other && (other.tcp > 0 || other.udp > 0) ? (
        <div className="caption muted">
          其他监听 · TCP <span className="num">{other.tcp}</span> · UDP{" "}
          <span className="num">{other.udp}</span>
        </div>
      ) : null}
    </Card>
  );
}

export function NetworkPage() {
  return (
    <div className="bento">
      <ServiceCard />
      <AddressCard />
      <NatCard />
      <TransportCard />
      <PortTable />
    </div>
  );
}
