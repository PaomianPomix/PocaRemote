// 服务管理 · 分组：列表 / 新建 / 改名 / 改父组 / 删除。
import { useCallback, useEffect, useState } from "react";
import { Plus } from "iconoir-react";
import type { AdminGroup } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import { Button, Card, CardHead, Field, INPUT_CLASS } from "../../components/ui";
import {
  Dialog,
  InlineError,
  SmallSelect,
  TD_CLASS,
  TH_CLASS,
  TableEmptyRow,
  TwoStepButton,
} from "./parts";

export function GroupsPanel() {
  const { api } = useAdmin();
  const [groups, setGroups] = useState<AdminGroup[]>([]);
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
      setGroups(await api.listGroups());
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

  return (
    <>
      <Card>
        <CardHead
          title="分组"
          meta={loading ? "加载中…" : `${groups.length} 个分组`}
          extra={
            <>
              <Button size="sm" icon={<Plus className="size-3.5" />} onClick={openCreate}>
                新建分组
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
            <table className="w-full min-w-[560px] border-collapse">
              <thead>
                <tr>
                  <th className={TH_CLASS}>分组</th>
                  <th className={TH_CLASS}>父组</th>
                  <th className={TH_CLASS}>成员</th>
                  <th className={TH_CLASS}>操作</th>
                </tr>
              </thead>
              <tbody>
                {groups.length === 0 ? (
                  <TableEmptyRow colSpan={4} />
                ) : (
                  groups.map((group) => {
                    const parent = groups.find((item) => item.id === group.parent_id);
                    return (
                      <tr key={group.id} className="transition-colors hover:bg-subtle">
                        <td className={TD_CLASS}>
                          <div className="flex items-baseline gap-1.5">
                            <span className="font-medium text-ink">{group.name}</span>
                            <span className="num text-[10px] text-muted">#{group.id}</span>
                          </div>
                        </td>
                        <td className={TD_CLASS}>{parent?.name ?? "—"}</td>
                        <td className={TD_CLASS}>
                          <span className="num">{group.user_count}</span>
                          <span className="ml-1 text-[11px] text-muted">人</span>
                        </td>
                        <td className={TD_CLASS}>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={busyId === group.id}
                              onClick={() => openRename(group)}
                            >
                              改名 / 父组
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
        </div>
      </Card>

      {dialog ? (
        <Dialog
          title={dialog.mode === "rename" ? `编辑分组 ${dialog.group.name}` : "新建分组"}
          onClose={() => setDialog(null)}
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setDialog(null)}>
                取消
              </Button>
              <Button size="sm" loading={saving} onClick={() => void submit()}>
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
              className="w-full"
            />
          </Field>
          <InlineError message={formError} />
        </Dialog>
      ) : null}
    </>
  );
}
