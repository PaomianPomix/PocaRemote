// 服务管理 · 活跃会话：只读列表（服务端没有结束会话的管理端点）。
// 票据倒计时按 expires_at 每秒刷新；已持续按 created_at 计算。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Refresh } from "iconoir-react";
import type { AdminActiveSession, AdminDevice } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import { useTick } from "../../lib/store";
import { fmtDuration } from "../../lib/format";
import { Card, CardHead, IconButton, Tag, TONE, type Tone } from "../../components/ui";
import { InlineError, TableEmptyRow } from "./parts";

function scopeSummary(scope: Record<string, boolean> | null): { allowed: number; denied: string[] } {
  const entries = Object.entries(scope ?? {});
  const denied = entries.filter(([, allow]) => !allow).map(([key]) => key);
  return { allowed: entries.filter(([, allow]) => allow).length, denied };
}

function ticketTone(remainSec: number | null): Tone {
  if (remainSec == null) return "idle";
  if (remainSec < 60) return "danger";
  if (remainSec < 120) return "warn";
  return "ok";
}

export function SessionsPanel() {
  const { api } = useAdmin();
  const [sessions, setSessions] = useState<AdminActiveSession[]>([]);
  const [devices, setDevices] = useState<AdminDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useTick();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [sessionResult, deviceResult] = await Promise.allSettled([
        api.listSessions(),
        api.listDevices(),
      ]);
      if (sessionResult.status === "rejected") throw sessionResult.reason;
      setSessions(sessionResult.value);
      setDevices(deviceResult.status === "fulfilled" ? deviceResult.value : []);
      setError(null);
    } catch (loadError) {
      setError(adminErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const deviceNames = useMemo(() => {
    const map = new Map<number, string>();
    for (const device of devices) {
      if (device.name) map.set(device.id, device.name);
    }
    return map;
  }, [devices]);

  const nowSec = Math.floor(Date.now() / 1000);
  let soonest: number | null = null;
  for (const session of sessions) {
    if (session.expires_at == null) continue;
    const remain = session.expires_at - nowSec;
    if (soonest == null || remain < soonest) soonest = remain;
  }
  const soonestTone = ticketTone(soonest);
  const soonestLabel = soonest == null ? "—" : soonest <= 0 ? "已过期" : fmtDuration(soonest);

  const deviceName = (id: number | null): string => {
    if (id == null) return "—";
    return deviceNames.get(id) ?? `#${id}`;
  };

  return (
    <Card className="c12 rise d1">
      <CardHead
        title="活跃会话"
        meta={loading ? "加载中…" : <span className="num">{sessions.length}</span>}
        extra={
          <>
            <span className="caption muted">
              最近到期{" "}
              <span className={`mono num ${TONE[soonestTone].text}`}>{soonestLabel}</span>
            </span>
            <IconButton
              label="刷新"
              icon={<Refresh className="size-4" />}
              disabled={loading}
              onClick={() => void load()}
            />
          </>
        }
      />
      <InlineError message={error} />
      <div className="overflow-x-auto">
        <table className="tbl">
          <thead>
            <tr>
              <th>会话</th>
              <th>主控</th>
              <th>被控</th>
              <th>能力</th>
              <th>已持续</th>
              <th>票据</th>
            </tr>
          </thead>
          <tbody>
            {sessions.length === 0 ? (
              <TableEmptyRow colSpan={6} />
            ) : (
              sessions.map((session) => {
                const remain = session.expires_at == null ? null : session.expires_at - nowSec;
                const elapsed =
                  session.created_at == null ? null : Math.max(0, nowSec - session.created_at);
                const tone = ticketTone(remain);
                const summary = scopeSummary(session.scope);
                return (
                  <tr key={session.id} data-tone={tone}>
                    <td>
                      <div className="flex flex-col">
                        <span className="mono num font-medium leading-tight text-ink">
                          #{session.id}
                        </span>
                        <span className="text-[11px] leading-tight text-muted">
                          {session.user_name ?? "—"}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="lead">{deviceName(session.client_device_id)}</span>
                    </td>
                    <td>{deviceName(session.host_device_id)}</td>
                    <td>
                      {session.scope ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Tag tone="ok">
                            允许 <span className="num">{summary.allowed}</span>
                          </Tag>
                          {summary.denied.length ? (
                            <span title={summary.denied.join(", ")}>
                              <Tag tone="danger">
                                拒绝 <span className="num">{summary.denied.length}</span>
                              </Tag>
                            </span>
                          ) : null}
                        </span>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td>
                      <span className="mono num text-[12px] text-dim">
                        {elapsed == null ? "—" : fmtDuration(elapsed)}
                      </span>
                    </td>
                    <td>
                      {remain == null ? (
                        <span className="text-muted">—</span>
                      ) : remain <= 0 ? (
                        <span className="tone-danger">已过期</span>
                      ) : (
                        <span className={`mono num ${TONE[tone].text}`}>{fmtDuration(remain)}</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
