import { Refresh } from "iconoir-react";
import { useConsole } from "../lib/store";
import type { SessionPath } from "../lib/types";
import { fmtAgo, fmtClock, fmtLatency, pathLabel } from "../lib/format";
import {
  Button,
  Card,
  CardHead,
  StatusDot,
  Tag,
  TONE,
  pathTone,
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

const PATH_SOLID: Record<Tone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  danger: "bg-danger",
  busy: "bg-water-3",
  idle: "bg-line2",
};

const PATH_DASHED: Record<Tone, string> = {
  ok: "border-ok",
  warn: "border-warn",
  danger: "border-danger",
  busy: "border-water-3",
  idle: "border-line2",
};

function ServiceCard() {
  const { state, act, pending } = useConsole();
  const service = state?.host.service;
  const reachable = service?.reachable ?? false;

  return (
    <Card className="col-span-12 xl:col-span-4">
      <CardHead
        title="服务端"
        meta={service?.version ?? undefined}
        extra={
          <Button
            size="sm"
            variant="ghost"
            loading={pending === "service/check"}
            icon={<Refresh className="size-3" {...ICON} />}
            onClick={() => void act("service/check")}
          >
            重新探测
          </Button>
        }
      />
      <div className="px-4 pb-4">
        <div className="flex items-center gap-2">
          <StatusDot tone={reachable ? "ok" : "danger"} />
          <span
            className={`text-[16px] font-semibold leading-none ${
              reachable ? "text-ok" : "text-danger"
            }`}
          >
            {reachable ? "可达" : "不可达"}
          </span>
          <span className="num ml-auto text-[10px] text-muted">{fmtAgo(service?.checkedAt)}</span>
        </div>

        <div
          className="mt-2 truncate font-mono text-[11px] leading-4 text-body"
          title={service?.url ?? undefined}
        >
          {service?.url?.replace(/^https?:\/\//, "") ?? "—"}
        </div>

        <div className="mt-3 flex items-end justify-between gap-3">
          <div>
            <div className="text-[10px] leading-3 text-muted">延迟</div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="num text-[22px] font-semibold leading-none text-ink">
                {fmtLatency(service?.latencyMs)}
              </span>
              <span className="text-[10px] text-muted">ms</span>
            </div>
          </div>
          <div className="text-right">
            <div className="text-[10px] leading-3 text-muted">版本</div>
            <div className="num mt-1 font-mono text-[11px] leading-4 text-body">
              {service?.version ?? "—"}
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}

function AddressCard() {
  const { state } = useConsole();
  const lan = state?.network.lan ?? [];
  const publicIp = state?.network.publicIp ?? null;

  return (
    <Card className="col-span-12 xl:col-span-4">
      <CardHead title="地址" meta={state ? `${lan.length}` : undefined} />
      <div className="px-4 pb-4">
        <div className="space-y-1.5">
          {lan.length === 0 ? <div className="w-40 border-t border-dashed border-line2" /> : null}
          {lan.map((address) => (
            <div
              key={`${address.iface}-${address.ip}`}
              className="flex items-center justify-between gap-2 rounded-control bg-subtle px-2.5 py-1.5"
            >
              <span className="truncate text-[12px] text-dim">{address.iface}</span>
              <span className="num shrink-0 font-mono text-[12px] text-ink">
                {address.ip}
                {address.prefix != null ? `/${address.prefix}` : ""}
              </span>
            </div>
          ))}
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 border-t border-hairline pt-2">
          <span className="text-[12px] text-dim">公网</span>
          <span
            className={`num truncate font-mono text-[12px] ${
              publicIp ? "text-ink" : "text-muted"
            }`}
          >
            {publicIp ?? "—"}
          </span>
        </div>
      </div>
    </Card>
  );
}

function NatCard() {
  const { state } = useConsole();
  const nat = state?.network.nat;
  const session = state?.session;
  const active = session?.active ?? false;

  return (
    <Card className="col-span-12 xl:col-span-4">
      <CardHead
        title="NAT"
        meta={nat?.checkedAt ? fmtAgo(nat.checkedAt) : undefined}
        extra={
          active ? <Tag tone={pathTone(session?.path ?? null)}>{pathLabel(session?.path ?? null)}</Tag> : null
        }
      />
      <div className="px-4 pb-4">
        <div className="flex items-center gap-2">
          <StatusDot tone={nat?.class ? "busy" : "idle"} />
          <span
            className={`min-w-0 truncate font-mono text-[16px] font-semibold leading-none ${
              nat?.class ? "text-ink" : "text-muted"
            }`}
          >
            {nat?.class ?? "—"}
          </span>
        </div>

        <div className="mt-2.5 divide-y divide-hairline/70 border-y border-hairline/80">
          <DetailRow label="检测时间">{fmtClock(nat?.checkedAt)}</DetailRow>
          <DetailRow label="来源" mono>
            {nat?.source ?? "—"}
          </DetailRow>
        </div>
      </div>
    </Card>
  );
}

function PathLine({ path }: { path: SessionPath }) {
  const tone = pathTone(path);
  const dashed = path === "relay" || path === null;
  return dashed ? (
    <span
      className={`block h-0 w-full border-t-2 border-dashed ${PATH_DASHED[tone]}`}
      aria-hidden
    />
  ) : (
    <span className={`block h-[2px] w-full ${PATH_SOLID[tone]}`} aria-hidden />
  );
}

function PathNode({
  title,
  mono,
  className = "border-hairline",
}: {
  title: string;
  mono: string;
  className?: string;
}) {
  return (
    <div
      className={`flex h-[72px] w-[168px] shrink-0 flex-col justify-center gap-1 rounded-control border bg-card px-3 ${className}`}
    >
      <span className="text-[12px] font-medium text-ink">{title}</span>
      <span className="num truncate font-mono text-[11px] text-muted">{mono}</span>
    </div>
  );
}

function TransportCard() {
  const { state } = useConsole();
  const session = state?.session;
  const active = session?.active ?? false;
  const path = session?.path ?? null;
  const punched = (state?.network.listening.udp ?? []).includes(41200);
  const tone = pathTone(path);

  return (
    <Card className="col-span-12 flex flex-col xl:col-span-8">
      <CardHead
        title="传输路径"
        meta={active ? `会话 ${session?.id ?? "—"}` : undefined}
        extra={
          <span className="num text-[10px] text-muted">
            {state ? fmtClock(state.updatedAt) : "—"}
          </span>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col justify-between px-4 pb-6">
        <div className="relative pt-6">
          <span
            className={`absolute left-1/2 top-0 -translate-x-1/2 text-[11px] font-medium ${
              active ? TONE[tone].text : "text-dim"
            }`}
          >
            {active ? pathLabel(path) : "—"}
          </span>

          <div className="relative">
            <div className="absolute inset-x-16 top-1/2 -translate-y-1/2">
              <PathLine path={path} />
            </div>
            <div className="relative flex flex-wrap items-center justify-between gap-3">
              <PathNode
                title="主控"
                mono={active ? (session?.client ?? "—") : "—"}
              />
              <PathNode
                title="打洞"
                mono="41200"
                className={punched ? "border-water-2" : "border-dashed border-line2"}
              />
              <PathNode
                title="本机"
                mono={state?.host.port != null ? String(state.host.port) : "—"}
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 border-t border-hairline/80 pt-3 sm:grid-cols-4">
          <MiniFact
            label="路径"
            value={active ? pathLabel(path) : "—"}
            tone={active ? tone : "idle"}
          />
          <MiniFact
            label="延迟"
            value={
              session?.active && session.metrics.rttMs != null
                ? `${fmtLatency(session.metrics.rttMs)} ms`
                : "—"
            }
          />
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

  return (
    <Card className="col-span-12 flex flex-col xl:col-span-4">
      <CardHead
        title="端口"
        meta={state ? `${listeningCount}/${rows.length}` : undefined}
        extra={
          <span className="num text-[10px] text-muted">
            {state ? fmtClock(state.updatedAt) : "—"}
          </span>
        }
      />
      <div className="min-h-0 flex-1 overflow-x-auto">
        <table className="w-full table-fixed">
          <colgroup>
            <col className="w-[26%]" />
            <col className="w-[15%]" />
            <col className="w-[33%]" />
            <col className="w-[26%]" />
          </colgroup>
          <thead>
            <tr className="border-y border-hairline/70 text-left text-[11px] text-muted">
              <th className="py-1.5 pl-4 font-normal">端口</th>
              <th className="py-1.5 font-normal">协议</th>
              <th className="py-1.5 font-normal">状态</th>
              <th className="py-1.5 pr-4 font-normal">用途</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline/60">
            {rows.length === 0 ? (
              <EmptyRow colSpan={4} />
            ) : (
              rows.map((row) => (
                <tr
                  key={`${row.proto}-${row.port}`}
                  className="transition-colors hover:bg-subtle"
                >
                  <td
                    className={`${rowBar(row.listening ? "ok" : null)} num py-2 pl-3.5 font-mono text-[12px] ${
                      row.listening ? "text-ink" : "text-muted"
                    }`}
                  >
                    {row.port}
                  </td>
                  <td
                    className={`py-2 font-mono text-[11px] ${
                      row.listening ? "text-dim" : "text-muted"
                    }`}
                  >
                    {row.proto}
                  </td>
                  <td className="py-2">
                    <span className="flex items-center gap-1.5">
                      <StatusDot tone={row.listening ? "ok" : "idle"} />
                      <span
                        className={`text-[11px] ${
                          row.listening ? "text-ok" : "text-muted"
                        }`}
                      >
                        {row.listening ? "监听中" : "未监听"}
                      </span>
                    </span>
                  </td>
                  <td
                    className={`py-2 pr-4 text-[12px] ${
                      row.listening ? "text-body" : "text-muted"
                    }`}
                  >
                    {PORT_PURPOSE[row.port] ?? "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function NetworkPage() {
  return (
    <div className="grid grid-cols-12 gap-3">
      <ServiceCard />
      <AddressCard />
      <NatCard />
      <TransportCard />
      <PortTable />
    </div>
  );
}
