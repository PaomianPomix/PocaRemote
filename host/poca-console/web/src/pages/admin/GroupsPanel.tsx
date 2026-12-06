// 服务管理 · 分组：列表（成员 / 成员名下设备 / 能力覆盖数）/ 创建 / 编辑（名称与父组）/ 删除。
import { useCallback, useEffect, useState } from "react";
import { Plus, Refresh } from "iconoir-react";
import type { AdminDevice, AdminGroup, AdminUser } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import { Button, Card, CardHead, Field, IconButton, INPUT_CLASS } from "../../components/ui";
import {
  Dialog,
  InlineError,
  SmallSelect,
  TableEmptyRow,
  TwoStepButton,
} from "./parts";

export function GroupsPanel() {
  const { api } = useAdmin();
  const [groups, setGroups] = useState<AdminGroup[]>([]);
  const [members, setMembers] = useState<AdminUser[] | null>(null);
  const [devices, setDevices] = useState<AdminDevice[] | null>(null);
  const [overrides, setOverrides] = useState<Map<number, number | null>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [dialog, setDialog] = useState<{ mode: "create" } | { mode: "rename"; group: AdminGroup } | null>(null);
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const groupList = await api.listGroups();
      setGroups(groupList);
      const [memberResult, deviceResult, capResult] = await Promise.allSettled([
        api.listUsers(),
        api.listDevices(),
        Promise.all(
          groupList.map((group) =>
            api
              .capabilities("group", group.id)
              .then((matrix) => matrix.entries.filter((entry) => entry.state !== "default").length)
              .catch(() => null),
          ),
        ),
      ]);
      setMembers(memberResult.status === "fulfilled" ? memberResult.value : null);
      setDevices(deviceResult.status === "fulfilled" ? deviceResult.value : null);
      const counts = new Map<number, number | null>();
      groupList.forEach((group, index) => {
        counts.set(
          group.id,
          capResult.status === "fulfilled" ? (capResult.value[index] ?? null) : null,
        );
      });
      setOverrides(counts);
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

  const openCreate = () => {
    setDialog({ mode: "create" });
    setName("");
    setParentId("");
    setFormError(null);
  };

  const openRename = (group: AdminGroup) => {
    setDialog({ mode: "rename", group });
    setName(group.name);
    setParentId(group.parent_id == null ? "" : String(group.parent_id));
    setFormError(null);
  };

  const submit = async () => {
    setSaving(true);
    setFormError(null);
    try {
      const parent = parentId === "" ? null : Number(parentId);
      if (dialog?.mode === "rename") {
        await api.updateGroup(dialog.group.id, { name, parent_id: parent });
      } else {
        await api.createGroup({ name, parent_id: parent });
      }
      setDialog(null);
      await load();
    } catch (submitError) {
      setFormError(adminErrorMessage(submitError));
    } finally {
      setSaving(false);
    }
  };

  const parentOptions = [
    { value: "", label: "无父组" },
    ...groups
      .filter((group) => dialog?.mode !== "rename" || group.id !== dialog.group.id)
      .map((group) => ({ value: String(group.id), label: group.name })),
  ];

  /** 分组成员名下的设备数（设备归属到用户，分组经成员聚合）。 */
  const groupDeviceCount = (group: AdminGroup): number | null => {
    if (!members || !devices) return null;
    const memberIds = new Set(
      members.filter((member) => member.group_id === group.id).map((member) => member.id),
    );
    return devices.filter(
      (device) => device.owner_user_id != null && memberIds.has(device.owner_user_id),
    ).length;
  };

  const overrideCount = (group: AdminGroup): number | null => overrides.get(group.id) ?? null;

  return (
    <>
      <Card className="c12 rise d1">
        <CardHead
          title="分组"
          meta={loading ? "加载中…" : <span className="num">{groups.length}</span>}
          extra={
            <>
              <Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} onClick={openCreate}>
                创建分组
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
                <th>分组</th>
                <th>父组</th>
                <th>成员</th>
                <th>设备</th>
                <th>能力覆盖</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {groups.length === 0 ? (
                <TableEmptyRow colSpan={6} />
              ) : (
                groups.map((group) => {
                  const parent = groups.find((item) => item.id === group.parent_id);
                  const deviceCount = groupDeviceCount(group);
                  const caps = overrideCount(group);
                  return (
                    <tr key={group.id}>
                      <td>
                        <span className="rowdot">
                          <span className="lead">{group.name}</span>
                          <span className="num text-[10px] text-muted">#{group.id}</span>
                        </span>
                      </td>
                      <td className="text-dim">{parent?.name ?? "—"}</td>
                      <td>
                        <span className="num text-ink">{group.user_count}</span>
                        <span className="ml-1 text-[11px] text-muted">人</span>
                      </td>
                      <td>
                        <span className={`num ${deviceCount ? "text-ink" : "text-muted"}`}>
                          {deviceCount ?? "—"}
                        </span>
                      </td>
                      <td>
                        <span className={`num ${caps ? "text-ink" : "text-muted"}`}>
                          {caps ?? "—"}
                        </span>
                      </td>
                      <td>
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busyId === group.id}
                            onClick={() => openRename(group)}
                          >
                            编辑
                          </Button>
                          <TwoStepButton
                            label="删除"
                            confirmLabel="确认删除"
                            tone="danger"
                            disabled={busyId === group.id}
                            onConfirm={() => void run(group.id, () => api.deleteGroup(group.id))}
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

      {dialog ? (
        <Dialog
          title={dialog.mode === "rename" ? `编辑分组 ${dialog.group.name}` : "创建分组"}
          onClose={() => setDialog(null)}
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setDialog(null)}>
                取消
              </Button>
              <Button size="sm" variant="primary" loading={saving} onClick={() => void submit()}>
                {dialog.mode === "rename" ? "保存" : "创建"}
              </Button>
            </>
          }
        >
          <Field label="分组名" hint="1–64 字符">
            <input
              className={INPUT_CLASS}
              value={name}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="父组">
            <SmallSelect
              ariaLabel="父组"
              value={parentId}
              options={parentOptions}
              onChange={setParentId}
              className="w-full max-w-none"
            />
          </Field>
          <InlineError message={formError} />
        </Dialog>
      ) : null}
    </>
  );
}
