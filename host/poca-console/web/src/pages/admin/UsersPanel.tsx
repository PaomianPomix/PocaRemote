// 服务管理 · 用户：列表 / 新建 / 改角色 / 改分组 / 改密码 / 禁用 / 删除。
import { useCallback, useEffect, useState } from "react";
import { Plus } from "iconoir-react";
import type { AdminGroup, AdminRole, AdminUser } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import { Button, Card, CardHead, Field, INPUT_CLASS, Segmented, Tag } from "../../components/ui";
import {
  Dialog,
  InlineError,
  RoleTag,
  SmallSelect,
  TD_CLASS,
  TH_CLASS,
  TableEmptyRow,
  TwoStepButton,
} from "./parts";

export function UsersPanel() {
  const { api } = useAdmin();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [groups, setGroups] = useState<AdminGroup[]>([]);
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
      const [nextUsers, nextGroups] = await Promise.all([api.listUsers(), api.listGroups()]);
      setUsers(nextUsers);
      setGroups(nextGroups);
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
      <Card>
        <CardHead
          title="用户"
          meta={loading ? "加载中…" : `${users.length} 个账号`}
          extra={
            <>
              <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>
                新建用户
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
                刷新
              </Button>
            </>
          }
        />
        <div className="px-4 pb-3">
          <InlineError message={error} />
          <div className="mt-1 overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse">
              <thead>
                <tr>
                  <th className={TH_CLASS}>用户</th>
                  <th className={TH_CLASS}>角色</th>
                  <th className={TH_CLASS}>分组</th>
                  <th className={TH_CLASS}>状态</th>
                  <th className={TH_CLASS}>操作</th>
                </tr>
              </thead>
              <tbody>
                {users.length === 0 ? (
                  <TableEmptyRow colSpan={5} />
                ) : (
                  users.map((user) => (
                    <tr key={user.id} className="transition-colors hover:bg-subtle">
                      <td className={TD_CLASS}>
                        <div className="flex items-baseline gap-1.5">
                          <span className="font-medium text-ink">{user.name}</span>
                          <span className="num text-[10px] text-muted">#{user.id}</span>
                        </div>
                      </td>
                      <td className={TD_CLASS}>
                        <RoleTag role={user.role} />
                      </td>
                      <td className={TD_CLASS}>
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
                      <td className={TD_CLASS}>
                        {user.disabled ? <Tag tone="danger">已禁用</Tag> : <Tag tone="ok">正常</Tag>}
                      </td>
                      <td className={TD_CLASS}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="secondary"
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
                            variant="secondary"
                            disabled={busyId === user.id}
                            onClick={() => {
                              setResetTarget(user);
                              setResetPassword("");
                              setResetError(null);
                            }}
                          >
                            改密码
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
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      {creating ? (
        <Dialog
          title="新建用户"
          onClose={() => setCreating(false)}
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setCreating(false)}>
                取消
              </Button>
              <Button size="sm" loading={saving} onClick={() => void submitCreate()}>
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
              className="w-full"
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
