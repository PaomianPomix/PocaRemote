// 服务管理 · 能力权限：按对象类型选择对象 → Registry 分组表格 → 默认/允许/拒绝三态。
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import type { AdminCapEntry, AdminCapMatrix, CapabilityKind, CapabilityState } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import { Button, Card, CardHead, Segmented, Tag } from "../../components/ui";
import {
  CAP_CATEGORY_LABEL,
  CAP_CATEGORY_ORDER,
  CAP_KIND_LABEL,
  CapStateTag,
  InlineError,
  SmallSelect,
  TD_CLASS,
  TH_CLASS,
  TableEmptyRow,
} from "./parts";

const KINDS: { value: CapabilityKind; label: string }[] = [
  { value: "user", label: "用户" },
  { value: "group", label: "分组" },
  { value: "device", label: "设备" },
];

const STATES: { value: CapabilityState; label: string }[] = [
  { value: "default", label: "默认" },
  { value: "allow", label: "允许" },
  { value: "deny", label: "拒绝" },
];

interface Subject {
  id: number;
  name: string;
}

export function CapsPanel() {
  const { api } = useAdmin();
  const [kind, setKind] = useState<CapabilityKind>("user");
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [subjectId, setSubjectId] = useState<number | null>(null);
  const [matrix, setMatrix] = useState<AdminCapMatrix | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setMatrix(null);
    setSubjectId(null);
    setSubjects([]);
    (async () => {
      try {
        let next: Subject[] = [];
        if (kind === "user") {
          next = (await api.listUsers()).map((user) => ({ id: user.id, name: user.name }));
        } else if (kind === "group") {
          next = (await api.listGroups()).map((group) => ({ id: group.id, name: group.name }));
        } else {
          next = (await api.listDevices()).map((device) => ({
            id: device.id,
            name: device.name ?? `设备 #${device.id}`,
          }));
        }
        if (cancelled) return;
        setSubjects(next);
        setSubjectId(next[0]?.id ?? null);
        setError(next.length === 0 ? `当前没有可管理的${CAP_KIND_LABEL[kind]}` : null);
      } catch (loadError) {
        if (!cancelled) setError(adminErrorMessage(loadError));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, kind]);

  const loadMatrix = useCallback(
    async (nextKind: CapabilityKind, nextId: number) => {
      setLoading(true);
      try {
        setMatrix(await api.capabilities(nextKind, nextId));
        setError(null);
      } catch (loadError) {
        setMatrix(null);
        setError(adminErrorMessage(loadError));
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (subjectId == null) {
      setMatrix(null);
      return;
    }
    void loadMatrix(kind, subjectId);
  }, [kind, subjectId, loadMatrix]);

  const applyState = async (entry: AdminCapEntry, next: CapabilityState) => {
    if (subjectId == null) return;
    setBusyKey(entry.key);
    setError(null);
    try {
      const state = await api.setCapability(kind, subjectId, entry.key, next === "default" ? null : next === "allow");
      setMatrix((prev) =>
        prev
          ? {
              ...prev,
              entries: prev.entries.map((item) =>
                item.key === entry.key
                  ? {
                      ...item,
                      state,
                      source: state === "default" ? "" : kind,
                      effective: state !== "deny",
                    }
                  : item,
              ),
            }
          : prev,
      );
    } catch (failure) {
      setError(adminErrorMessage(failure));
    } finally {
      setBusyKey(null);
    }
  };

  const grouped = useMemo(() => {
    const entries = matrix?.entries ?? [];
    const order = [...CAP_CATEGORY_ORDER];
    const byCategory = new Map<string, AdminCapEntry[]>();
    for (const entry of entries) {
      const list = byCategory.get(entry.category) ?? [];
      list.push(entry);
      byCategory.set(entry.category, list);
    }
    const unknown = [...byCategory.keys()].filter(
      (category) => !order.includes(category as (typeof CAP_CATEGORY_ORDER)[number]),
    );
    return [...order, ...unknown]
      .filter((category) => byCategory.has(category))
      .map((category) => ({
        category,
        label: CAP_CATEGORY_LABEL[category] ?? category,
        entries: byCategory.get(category) ?? [],
      }));
  }, [matrix]);

  const overrideCount = (matrix?.entries ?? []).filter((entry) => entry.state !== "default").length;

  return (
    <Card>
      <CardHead
        title="能力权限"
        meta={
          loading
            ? "加载中…"
            : matrix
              ? `${matrix.entries.length} 项 · 覆盖 ${overrideCount} 项`
              : "—"
        }
        extra={
          <>
            <Segmented<CapabilityKind> value={kind} onChange={setKind} options={KINDS} />
            <SmallSelect
              ariaLabel="管理对象"
              value={subjectId == null ? "" : String(subjectId)}
              options={subjects.map((subject) => ({ value: String(subject.id), label: subject.name }))}
              onChange={(value) => setSubjectId(value === "" ? null : Number(value))}
              disabled={loading || subjects.length === 0}
              className="max-w-[180px]"
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={subjectId == null || loading}
              onClick={() => {
                if (subjectId != null) void loadMatrix(kind, subjectId);
              }}
            >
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
                <th className={TH_CLASS}>能力</th>
                <th className={TH_CLASS}>键</th>
                <th className={TH_CLASS}>状态</th>
                <th className={TH_CLASS}>来源</th>
                <th className={TH_CLASS}>生效</th>
                <th className={TH_CLASS}>设置</th>
              </tr>
            </thead>
            <tbody>
              {grouped.length === 0 ? (
                <TableEmptyRow colSpan={6} />
              ) : (
                grouped.map((group) => (
                  <Fragment key={group.category}>
                    <tr>
                      <td
                        colSpan={6}
                        className="border-b border-hairline bg-subtle px-3 py-1.5 text-[10px] font-medium tracking-[0.08em] text-muted"
                      >
                        {group.label} · {group.category}
                      </td>
                    </tr>
                    {group.entries.map((entry) => (
                      <tr key={entry.key} className="transition-colors hover:bg-subtle">
                        <td className={TD_CLASS}>{entry.desc ?? entry.key}</td>
                        <td className={`${TD_CLASS} font-mono text-[11px] text-dim`}>{entry.key}</td>
                        <td className={TD_CLASS}>
                          <CapStateTag state={entry.state} />
                        </td>
                        <td className={TD_CLASS}>
                          {entry.source
                            ? CAP_KIND_LABEL[entry.source as CapabilityKind] ?? entry.source
                            : "—"}
                        </td>
                        <td className={TD_CLASS}>
                          {entry.effective ? (
                            <Tag tone="ok">生效</Tag>
                          ) : (
                            <Tag tone="danger">拒绝</Tag>
                          )}
                        </td>
                        <td className={TD_CLASS}>
                          <div className="flex items-center gap-1.5">
                            <Segmented<CapabilityState>
                              value={entry.state}
                              options={STATES}
                              disabled={busyKey === entry.key}
                              onChange={(next) => void applyState(entry, next)}
                            />
                            {entry.state !== "default" ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busyKey === entry.key}
                                onClick={() => void applyState(entry, "default")}
                              >
                                清除覆盖
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}
