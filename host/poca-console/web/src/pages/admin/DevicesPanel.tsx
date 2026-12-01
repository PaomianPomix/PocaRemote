// 服务管理 · 设备：列表（含待审批）/ 审批 / 撤销 / 删除。
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AdminDevice } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import { Button, Card, CardHead, Segmented, Tag } from "../../components/ui";
import {
  InlineError,
  TD_CLASS,
  TH_CLASS,
  TableEmptyRow,
  TwoStepButton,
  fmtUnixAgo,
} from "./parts";

type DeviceFilter = "all" | "pending" | "approved";

const FILTERS: { value: DeviceFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "pending", label: "待审批" },
  { value: "approved", label: "已授权" },
];

export function DevicesPanel() {
  const { api } = useAdmin();
  const [devices, setDevices] = useState<AdminDevice[]>([]);
  const [filter, setFilter] = useState<DeviceFilter>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDevices(await api.listDevices());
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

  const visible = useMemo(() => {
    if (filter === "pending") return devices.filter((device) => !device.approved);
    if (filter === "approved") return devices.filter((device) => device.approved);
    return devices;
  }, [devices, filter]);

  const pendingCount = devices.filter((device) => !device.approved).length;

  const run = async (id: number, action: () => Promise<void>) => {
    setBusyId(id);
    setError(null);
    try {
      await action();
      await load();
    } catch (actionError) {
      setError(adminErrorMessage(actionError));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card>
      <CardHead
        title="被控设备"
        meta={loading ? "加载中…" : `${devices.length} 台 · 待审批 ${pendingCount}`}
        extra={
          <>
            <Segmented<DeviceFilter> value={filter} onChange={setFilter} options={FILTERS} />
            <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
              刷新
            </Button>
          </>
        }
      />
      <div className="px-4 pb-3">
        <InlineError message={error} />
        <div className="mt-1 overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse">
            <thead>
              <tr>
                <th className={TH_CLASS}>设备</th>
                <th className={TH_CLASS}>所有者</th>
                <th className={TH_CLASS}>平台</th>
                <th className={TH_CLASS}>在线</th>
                <th className={TH_CLASS}>授权</th>
                <th className={TH_CLASS}>最近在线</th>
                <th className={TH_CLASS}>操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <TableEmptyRow colSpan={7} />
              ) : (
                visible.map((device) => (
                  <tr key={device.id} className="transition-colors hover:bg-subtle">
                    <td className={TD_CLASS}>
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-medium text-ink">{device.name ?? "—"}</span>
                        <span className="num text-[10px] text-muted">#{device.id}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-muted">
                        {device.agent_version ?? "—"}
                      </div>
                    </td>
                    <td className={TD_CLASS}>{device.owner_name ?? "—"}</td>
                    <td className={TD_CLASS}>{device.platform ?? "—"}</td>
                    <td className={TD_CLASS}>
                      {device.online ? <Tag tone="ok">在线</Tag> : <Tag tone="idle">离线</Tag>}
                    </td>
                    <td className={TD_CLASS}>
                      {device.approved ? <Tag tone="ok">已授权</Tag> : <Tag tone="warn">待审批 / 已撤销</Tag>}
                    </td>
                    <td className={TD_CLASS}>{fmtUnixAgo(device.last_seen_at)}</td>
                    <td className={TD_CLASS}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {device.approved ? (
                          <TwoStepButton
                            label="撤销"
                            confirmLabel="确认撤销"
                            disabled={busyId === device.id}
                            onConfirm={() => void run(device.id, () => api.revokeDevice(device.id))}
                          />
                        ) : (
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={busyId === device.id}
                            onClick={() => void run(device.id, () => api.approveDevice(device.id))}
                          >
                            审批通过
                          </Button>
                        )}
                        <TwoStepButton
                          label="删除"
                          confirmLabel="确认删除"
                          tone="danger"
                          disabled={busyId === device.id}
                          onConfirm={() => void run(device.id, () => api.deleteDevice(device.id))}
                        />
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}
