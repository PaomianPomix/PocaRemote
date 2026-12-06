// 服务管理 · 用户：列表（含设备/在线计数）/ 创建 / 改角色 / 改分组 / 改密 / 禁用 / 删除。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Refresh } from "iconoir-react";
import type { AdminDevice, AdminGroup, AdminRole, AdminUser } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import {
  Button,
  Card,
  CardHead,
  Field,
  IconButton,
  INPUT_CLASS,
  Segmented,
  StatusDot,
  TONE,
  type Tone,
} from "../../components/ui";
import {
  Dialog,
  InlineError,
  RoleTag,
  SmallSelect,
  TableEmptyRow,
  TwoStepButton,
  fmtDate,
} from "./parts";

interface UserStats {
  devices: number;
  online: number;
}

export function UsersPanel() {
  const { api } = useAdmin();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [groups, setGroups] = useState<AdminGroup[]>([]);
  const [devices, setDevices] = useState<AdminDevice[]>([]);
  const [deviceStats, setDeviceStats] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: "", password: "", role: "member" as AdminRole, group_id: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetError, setResetError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [userResult, groupResult, deviceResult] = await Promise.allSettled([
        api.listUsers(),
        api.listGroups(),
        api.listDevices(),
      ]);
      if (userResult.status === "rejected") throw userResult.reason;
      if (groupResult.status === "rejected") throw groupResult.reason;
      setUsers(userResult.value);
      setGroups(groupResult.value);
      if (deviceResult.status === "fulfilled") {
        setDevices(deviceResult.value);
        setDeviceStats(true);
      } else {
        setDevices([]);
        setDeviceStats(false);
      }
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

  const stats = useMemo(() => {
    const map = new Map<number, UserStats>();
    for (const device of devices) {
      if (device.owner_user_id == null) continue;
      const item = map.get(device.owner_user_id) ?? { devices: 0, online: 0 };
      item.devices += 1;
      if (device.online) item.online += 1;
      map.set(device.owner_user_id, item);
    }
    return map;
  }, [devices]);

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

  const groupOptions = [
    { value: "", label: "无分组" },
    ...groups.map((group) => ({ value: String(group.id), label: group.name })),
  ];

  const submitCreate = async () => {
    setSaving(true);
    setFormError(null);
    try {
      await api.createUser({
        name: form.name,
        password: form.password,
        role: form.role,
        group_id: form.group_id === "" ? null : Number(form.group_id),
      });
      setCreating(false);
      setForm({ name: "", password: "", role: "member", group_id: "" });
      await load();
    } catch (createError) {
      setFormError(adminErrorMessage(createError));
    } finally {
      setSaving(false);
    }
  };

  const submitReset = async () => {
    if (!resetTarget) return;
    setSaving(true);
    setResetError(null);
    try {
      await api.updateUser(resetTarget.id, { password: resetPassword });
      setResetTarget(null);
      setResetPassword("");
      await load();
    } catch (resetFailure) {
      setResetError(adminErrorMessage(resetFailure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Card className="c12 rise d1">
        <CardHead
          title="用户"
          meta={loading ? "加载中…" : <span className="num">{users.length}</span>}
          extra={
            <>
              <Button
                size="sm"
                variant="primary"
                icon={<Plus className="size-3.5" />}
                onClick={() => setCreating(true)}
              >
                创建用户
              </Button>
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
                <th>账号</th>
                <th>角色</th>
                <th>分组</th>
                <th>设备</th>
                <th>在线</th>
                <th>创建</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 ? (
                <TableEmptyRow colSpan={7} />
              ) : (
                users.map((user) => {
                  const item = stats.get(user.id);
                  const online = item?.online ?? 0;
                  const tone: Tone = user.disabled ? "danger" : online > 0 ? "ok" : "idle";
                  return (
                    <tr key={user.id} data-tone={tone}>
                      <td>
                        <span className="rowdot">
                          <StatusDot tone={tone} pulse={online > 0} />
                          <span className="lead">{user.name}</span>
                          <span className="num text-[10px] text-muted">#{user.id}</span>
                        </span>
                      </td>
                      <td>
                        <RoleTag role={user.role} />
                      </td>
                      <td>
                        <SmallSelect
                          ariaLabel={`${user.name} 的分组`}
                          value={user.group_id == null ? "" : String(user.group_id)}
                          options={groupOptions}
                          disabled={busyId === user.id}
                          onChange={(value) =>
                            void run(user.id, () =>
                              api.updateUser(user.id, {
                                group_id: value === "" ? null : Number(value),
                              }),
                            )
                          }
                        />
                      </td>
                      <td>
                        <span className={`num ${item && item.devices > 0 ? "text-ink" : "text-muted"}`}>
                          {deviceStats ? (item?.devices ?? 0) : "—"}
                        </span>
                      </td>
                      <td>
                        <span className={`num ${online > 0 ? TONE.ok.text : "text-muted"}`}>
                          {deviceStats ? online : "—"}
                        </span>
                      </td>
                      <td>
                        <span className="mono num text-[12px] text-dim">{fmtDate(user.created_at)}</span>
                      </td>
                      <td>
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busyId === user.id}
                            onClick={() =>
                              void run(user.id, () =>
                                api.updateUser(user.id, {
                                  role: user.role === "admin" ? "member" : "admin",
                                }),
                              )
                            }
                          >
                            {user.role === "admin" ? "设为成员" : "设为管理员"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busyId === user.id}
                            onClick={() => {
                              setResetTarget(user);
                              setResetPassword("");
                              setResetError(null);
                            }}
                          >
                            改密
                          </Button>
                          <TwoStepButton
                            label={user.disabled ? "启用" : "禁用"}
                            confirmLabel={user.disabled ? "确认启用" : "确认禁用"}
                            disabled={busyId === user.id}
                            onConfirm={() =>
                              void run(user.id, () =>
                                api.updateUser(user.id, { disabled: !user.disabled }),
                              )
                            }
                          />
                          <TwoStepButton
                            label="删除"
                            confirmLabel="确认删除"
                            tone="danger"
                            disabled={busyId === user.id}
                            onConfirm={() => void run(user.id, () => api.deleteUser(user.id))}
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

      {creating ? (
        <Dialog
          title="创建用户"
          onClose={() => setCreating(false)}
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setCreating(false)}>
                取消
              </Button>
              <Button size="sm" variant="primary" loading={saving} onClick={() => void submitCreate()}>
                创建
              </Button>
            </>
          }
        >
          <Field label="用户名" hint="1–64 字符">
            <input
              className={INPUT_CLASS}
              value={form.name}
              autoComplete="off"
              onChange={(event) => setForm({ ...form, name: event.target.value })}
            />
          </Field>
          <Field label="初始密码">
            <input
              className={INPUT_CLASS}
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={(event) => setForm({ ...form, password: event.target.value })}
            />
          </Field>
          <Field label="角色">
            <Segmented<AdminRole>
              value={form.role}
              onChange={(role) => setForm({ ...form, role })}
              options={[
                { value: "member", label: "普通成员" },
                { value: "admin", label: "管理员" },
              ]}
            />
          </Field>
          <Field label="分组">
            <SmallSelect
              ariaLabel="新用户分组"
              value={form.group_id}
              options={groupOptions}
              onChange={(group_id) => setForm({ ...form, group_id })}
              className="w-full max-w-none"
            />
          </Field>
          <InlineError message={formError} />
        </Dialog>
      ) : null}

      {resetTarget ? (
        <Dialog
          title={`重置 ${resetTarget.name} 的密码`}
          onClose={() => setResetTarget(null)}
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setResetTarget(null)}>
                取消
              </Button>
              <Button
                size="sm"
                variant="primary"
                loading={saving}
                disabled={resetPassword.length === 0}
                onClick={() => void submitReset()}
              >
                重置
              </Button>
            </>
          }
        >
          <Field label="新密码">
            <input
              className={INPUT_CLASS}
              type="password"
              autoComplete="new-password"
              value={resetPassword}
              onChange={(event) => setResetPassword(event.target.value)}
            />
          </Field>
          <InlineError message={resetError} />
        </Dialog>
      ) : null}
    </>
  );
}
