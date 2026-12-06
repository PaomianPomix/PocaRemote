// 服务管理 · 能力权限：选对象类型与对象 → Registry 按 category 分组 → 继承/允许/拒绝三态。
// 覆盖优先级只体现在「来源 / 生效」两列；界面不写规则说明。
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Refresh } from "iconoir-react";
import type {
  AdminCapEntry,
  AdminCapMatrix,
  CapabilityKind,
  CapabilityState,
} from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import {
  Button,
  Card,
  CardHead,
  IconButton,
  Segmented,
  Tag,
} from "../../components/ui";
import {
  CAP_CATEGORY_LABEL,
  CAP_CATEGORY_ORDER,
  CAP_KIND_LABEL,
  CAP_KIND_OPTIONS,
  CAP_STATE_LABEL,
  InlineError,
  SmallSelect,
  TableEmptyRow,
} from "./parts";

/** 三态按钮顺序与设计稿一致：拒绝 / 继承 / 允许。 */
const TRI_STATES: CapabilityState[] = ["deny", "default", "allow"];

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
        setError(null);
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
      const state = await api.setCapability(
        kind,
        subjectId,
        entry.key,
        next === "default" ? null : next === "allow",
      );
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
  const subjectName = subjects.find((subject) => subject.id === subjectId)?.name ?? "";

  const sourceLabel = (entry: AdminCapEntry): string => {
    if (!entry.source) return "默认";
    const label = CAP_KIND_LABEL[entry.source as CapabilityKind] ?? entry.source;
    if (entry.source === kind && subjectName) return `${label} · ${subjectName}`;
    return label;
  };

  return (
    <Card className="c12 rise d1">
      <CardHead
        title="能力权限"
        meta={
          loading ? (
            "加载中…"
          ) : matrix ? (
            <>
              <span className="num">{matrix.entries.length}</span> 项 · 覆盖{" "}
              <span className="num">{overrideCount}</span> 项
            </>
          ) : (
            "—"
          )
        }
        extra={
          <>
            <Segmented<CapabilityKind> value={kind} onChange={setKind} options={CAP_KIND_OPTIONS} />
            <SmallSelect
              ariaLabel="管理对象"
              value={subjectId == null ? "" : String(subjectId)}
              options={subjects.map((subject) => ({
                value: String(subject.id),
                label: subject.name,
              }))}
              onChange={(value) => setSubjectId(value === "" ? null : Number(value))}
              disabled={loading || subjects.length === 0}
              className="max-w-[180px]"
            />
            <IconButton
              label="刷新"
              icon={<Refresh className="size-4" />}
              disabled={subjectId == null || loading}
              onClick={() => {
                if (subjectId != null) void loadMatrix(kind, subjectId);
              }}
            />
          </>
        }
      />
      <InlineError message={error} />
      <div className="overflow-x-auto">
        <table className="tbl">
          <thead>
            <tr>
              <th>能力</th>
              <th>分类</th>
              <th>覆盖</th>
              <th>来源</th>
              <th>生效</th>
              <th>操作</th>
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
                      className="h-7 border-t border-hairline bg-subtle px-3 py-1.5 text-left text-[10px] font-medium tracking-[0.08em] text-muted"
                    >
                      {group.label} · {group.category}
                    </td>
                  </tr>
                  {group.entries.map((entry) => {
                    const busy = busyKey === entry.key;
                    return (
                      <tr key={entry.key}>
                        <td>
                          <div className="flex max-w-[240px] flex-col">
                            <span className="mono text-[12px] font-medium leading-tight text-ink">
                              {entry.key}
                            </span>
                            <span
                              className="truncate text-[11px] leading-tight text-muted"
                              title={entry.desc}
                            >
                              {entry.desc}
                            </span>
                          </div>
                        </td>
                        <td className="text-dim">
                          {CAP_CATEGORY_LABEL[entry.category] ?? entry.category}
                        </td>
                        <td>
                          <div
                            className="inline-flex items-center gap-0.5 rounded-[8px] bg-sunken p-0.5"
                            role="group"
                            aria-label={`${entry.key} 覆盖`}
                          >
                            {TRI_STATES.map((state) => {
                              const active = entry.state === state;
                              const activeColor =
                                state === "allow"
                                  ? "text-ok"
                                  : state === "deny"
                                    ? "text-danger"
                                    : "text-water-6";
                              return (
                                <button
                                  key={state}
                                  type="button"
                                  aria-pressed={active}
                                  disabled={busy}
                                  onClick={() => void applyState(entry, state)}
                                  className={`h-6 rounded-[6px] px-2 text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                                    active
                                      ? `bg-card font-medium shadow-[0_1px_2px_rgba(32,49,55,0.07)] ${activeColor}`
                                      : "text-muted hover:text-ink"
                                  }`}
                                >
                                  {CAP_STATE_LABEL[state]}
                                </button>
                              );
                            })}
                          </div>
                        </td>
                        <td>
                          <span className={entry.source ? "text-body" : "text-muted"}>
                            {sourceLabel(entry)}
                          </span>
                        </td>
                        <td>
                          <Tag tone={entry.effective ? "ok" : "danger"}>
                            {entry.effective ? "允许" : "拒绝"}
                          </Tag>
                        </td>
                        <td>
                          {entry.state === "default" ? (
                            <span className="text-muted">—</span>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void applyState(entry, "default")}
                            >
                              清除覆盖
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
