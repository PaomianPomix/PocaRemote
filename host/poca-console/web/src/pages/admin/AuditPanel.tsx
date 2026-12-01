// 服务管理 · 审计：读取最近 N 条，前端筛选 + 分页（服务端审计 API 只有 limit，没有 offset）。
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AdminAuditRow } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import { Button, Card, CardHead, Segmented, INPUT_CLASS } from "../../components/ui";
import { InlineError, TD_CLASS, TH_CLASS, TableEmptyRow, fmtUnix } from "./parts";

const LIMITS = [
  { value: "50", label: "50" },
  { value: "100", label: "100" },
  { value: "200", label: "200" },
  { value: "500", label: "500" },
] as const;

const PAGE_SIZE = 20;

export function AuditPanel() {
  const { api } = useAdmin();
  const [limit, setLimit] = useState<string>("100");
  const [rows, setRows] = useState<AdminAuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState("");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await api.listAudit(Number(limit)));
      setError(null);
      setPage(0);
    } catch (loadError) {
      setError(adminErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, [api, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const action = actionFilter.trim().toLowerCase();
    const word = keyword.trim().toLowerCase();
    return rows.filter((row) => {
      if (action && !(row.action ?? "").toLowerCase().includes(action)) return false;
      if (!word) return true;
      return (
        (row.actor_name ?? "").toLowerCase().includes(word) ||
        (row.target ?? "").toLowerCase().includes(word) ||
        (row.action ?? "").toLowerCase().includes(word)
      );
    });
  }, [rows, actionFilter, keyword]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE);

  return (
    <Card>
      <CardHead
        title="审计"
        meta={loading ? "加载中…" : `${filtered.length} 条${filtered.length !== rows.length ? ` / 共 ${rows.length}` : ""}`}
        extra={
          <>
            <Segmented<string>
              value={limit}
              onChange={setLimit}
              options={LIMITS.map((item) => ({ value: item.value, label: item.label }))}
            />
            <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
              刷新
            </Button>
          </>
        }
      />
      <div className="px-4 pb-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <input
            className={`${INPUT_CLASS} h-7 w-40 text-[12px]`}
            placeholder="筛选动作（如 user.）"
            value={actionFilter}
            onChange={(event) => {
              setActionFilter(event.target.value);
              setPage(0);
            }}
          />
          <input
            className={`${INPUT_CLASS} h-7 w-48 text-[12px]`}
            placeholder="搜索操作者 / 目标"
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              setPage(0);
            }}
          />
          <span className="num ml-auto text-[11px] text-muted">
            第 {currentPage + 1} / {pageCount} 页 · 每页 {PAGE_SIZE}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={currentPage <= 0}
            onClick={() => setPage((value) => Math.max(0, value - 1))}
          >
            上一页
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={currentPage >= pageCount - 1}
            onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}
          >
            下一页
          </Button>
        </div>
        <InlineError message={error} />
        <div className="mt-1 overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse">
            <thead>
              <tr>
                <th className={TH_CLASS}>时间</th>
                <th className={TH_CLASS}>操作者</th>
                <th className={TH_CLASS}>动作</th>
                <th className={TH_CLASS}>目标</th>
                <th className={TH_CLASS}>详情</th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <TableEmptyRow colSpan={5} />
              ) : (
                visible.map((row) => (
                  <tr key={row.id} className="transition-colors hover:bg-subtle">
                    <td className={`${TD_CLASS} num whitespace-nowrap`}>{fmtUnix(row.ts)}</td>
                    <td className={TD_CLASS}>
                      {row.actor_name ? row.actor_name : <span className="text-muted">系统</span>}
                    </td>
                    <td className={`${TD_CLASS} font-mono text-[11px]`}>{row.action ?? "—"}</td>
                    <td className={`${TD_CLASS} max-w-[220px] truncate`} title={row.target ?? ""}>
                      {row.target ?? "—"}
                    </td>
                    <td
                      className={`${TD_CLASS} max-w-[240px] truncate font-mono text-[10px] text-muted`}
                      title={row.detail == null ? "" : JSON.stringify(row.detail)}
                    >
                      {row.detail == null ? "—" : JSON.stringify(row.detail)}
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
