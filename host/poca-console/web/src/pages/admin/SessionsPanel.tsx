// 服务管理 · 活跃会话：只读列表（服务端 /api/sessions/active）。
import { useCallback, useEffect, useState } from "react";
import type { AdminActiveSession } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import { Button, Card, CardHead, Tag } from "../../components/ui";
import { InlineError, TD_CLASS, TH_CLASS, TableEmptyRow, fmtUnix } from "./parts";

function scopeSummary(scope: Record<string, boolean> | null): { allowed: number; denied: string[] } {
  const entries = Object.entries(scope ?? {});
  const denied = entries.filter(([, allow]) => !allow).map(([key]) => key);
  return { allowed: entries.filter(([, allow]) => allow).length, denied };
}

export function SessionsPanel() {
  const { api } = useAdmin();
  const [sessions, setSessions] = useState<AdminActiveSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSessions(await api.listSessions());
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

  return (
    <Card>
      <CardHead
        title="活跃会话"
        meta={loading ? "加载中…" : `${sessions.length} 个`}
        extra={
          <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            刷新
          </Button>
        }
      />
      <div className="px-4 pb-3">
        <InlineError message={error} />
        <div className="mt-1 overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse">
            <thead>
              <tr>
                <th className={TH_CLASS}>会话</th>
                <th className={TH_CLASS}>用户</th>
                <th className={TH_CLASS}>主机设备</th>
                <th className={TH_CLASS}>客户端设备</th>
                <th className={TH_CLASS}>能力范围</th>
                <th className={TH_CLASS}>创建</th>
                <th className={TH_CLASS}>到期</th>
              </tr>
            </thead>
            <tbody>
              {sessions.length === 0 ? (
                <TableEmptyRow colSpan={7} />
              ) : (
                sessions.map((session) => {
                  const summary = scopeSummary(session.scope);
                  return (
                    <tr key={session.id} className="transition-colors hover:bg-subtle">
                      <td className={`${TD_CLASS} num`}>#{session.id}</td>
                      <td className={TD_CLASS}>{session.user_name ?? `#${session.user_id ?? "—"}`}</td>
                      <td className={`${TD_CLASS} num`}>#{session.host_device_id ?? "—"}</td>
                      <td className={`${TD_CLASS} num`}>
                        {session.client_device_id == null ? "—" : `#${session.client_device_id}`}
                      </td>
                      <td className={TD_CLASS}>
                        <div className="flex flex-wrap items-center gap-1">
                          <Tag tone="ok">允许 {summary.allowed}</Tag>
                          {summary.denied.length ? (
                            <Tag tone="danger" className="max-w-[200px] truncate" >
                              拒绝 {summary.denied.length}
                            </Tag>
                          ) : null}
                          {summary.denied.length ? (
                            <span
                              className="max-w-[200px] truncate font-mono text-[10px] text-muted"
                              title={summary.denied.join(", ")}
                            >
                              {summary.denied.join(", ")}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className={`${TD_CLASS} num whitespace-nowrap`}>{fmtUnix(session.created_at, true)}</td>
                      <td className={`${TD_CLASS} num whitespace-nowrap`}>{fmtUnix(session.expires_at, true)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}
