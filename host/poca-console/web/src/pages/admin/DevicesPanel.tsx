// 服务管理 · 设备：列表（含待审批筛选）/ 批准 / 撤销 / 移除。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Refresh } from "iconoir-react";
import type { AdminDevice } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import {
  Button,
  Card,
  CardHead,
  IconButton,
  Segmented,
  StatusDot,
  Tag,
  type Tone,
} from "../../components/ui";
import { InlineError, TableEmptyRow, TwoStepButton, fmtUnix, fmtUnixAgo } from "./parts";

type DeviceFilter = "all" | "pending" | "approved";

const FILTERS: { value: DeviceFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "pending", label: "待审批" },
  { value: "approved", label: "已授权" },
];

function deviceTone(device: AdminDevice): Tone {
  if (!device.approved) return "warn";
  return device.online ? "ok" : "idle";
}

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
    <Card className="c12 rise d1">
      <CardHead
        title="设备"
        meta={
          loading ? (
            "加载中…"
          ) : (
            <>
              <span className="num">{devices.length}</span> 台 · 待审批{" "}
              <span className="num">{pendingCount}</span>
            </>
          )
        }
        extra={
          <>
            <Segmented<DeviceFilter> value={filter} onChange={setFilter} options={FILTERS} />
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
              <th>设备</th>
              <th>平台</th>
              <th>归属</th>
              <th>状态</th>
              <th>登记</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <TableEmptyRow colSpan={6} />
            ) : (
              visible.map((device) => {
                const tone = deviceTone(device);
                return (
                  <tr key={device.id} data-tone={tone}>
                    <td>
                      <div className="flex flex-col gap-0.5">
                        <span className="rowdot">
                          <StatusDot tone={tone} pulse={device.online} />
                          <span className="lead" title={`最近在线 ${fmtUnixAgo(device.last_seen_at)}`}>
                            {device.name ?? "—"}
                          </span>
                        </span>
                        <span className="mono pl-[14px] text-[10px] text-muted">
                          {device.agent_version ?? "—"}
                        </span>
                      </div>
                    </td>
                    <td className="text-dim">{device.platform ?? "—"}</td>
                    <td>{device.owner_name ?? "—"}</td>
                    <td>
                      {device.approved ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Tag tone={device.online ? "ok" : "idle"}>
                            {device.online ? "在线" : "离线"}
                          </Tag>
                          <Tag tone="ok">已授权</Tag>
                        </span>
                      ) : (
                        <Tag tone="warn">待审批</Tag>
                      )}
                    </td>
                    <td>
                      <span className="mono num text-[12px] text-dim">
                        {fmtUnix(device.created_at, true)}
                      </span>
                    </td>
                    <td>
                      <div className="flex items-center justify-end gap-1.5">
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
                            批准
                          </Button>
                        )}
                        <TwoStepButton
                          label="移除"
                          confirmLabel="确认移除"
                          tone="danger"
                          disabled={busyId === device.id}
                          onConfirm={() => void run(device.id, () => api.deleteDevice(device.id))}
                        />
                      </div>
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
