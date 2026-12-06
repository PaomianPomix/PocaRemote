// 服务管理 · 审计：最近 N 条 → 动作/操作者/目标筛选 → 客户端分页（服务端审计 API 只有 limit）。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Refresh } from "iconoir-react";
import type { AdminAuditRow } from "../../lib/types";
import { adminErrorMessage, useAdmin } from "../../lib/admin";
import {
  Button,
  Card,
  CardHead,
  IconButton,
  INPUT_CLASS,
  Segmented,
  Tag,
  type Tone,
} from "../../components/ui";
import { InlineError, TableEmptyRow, fmtUnixClock } from "./parts";

const LIMITS = [
  { value: "50", label: "50" },
  { value: "100", label: "100" },
  { value: "200", label: "200" },
  { value: "500", label: "500" },
] as const;

const PAGE_SIZE = 20;

/** 审计记录只落成功动作；动作名带 fail / error 的记为失败。 */
function auditResult(row: AdminAuditRow): { label: string; tone: Tone } {
  const action = (row.action ?? "").toLowerCase();
  if (action.includes("fail") || action.includes("error")) return { label: "失败", tone: "danger" };
  return { label: "成功", tone: "ok" };
}

function detailText(detail: unknown): string {
  if (detail == null) return "—";
  try {
    return JSON.stringify(detail);
  } catch {
    return "—";
  }
}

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
    <Card className="c12 rise d1">
      <CardHead
        title="审计"
        meta={
          loading ? (
            "加载中…"
          ) : (
            <>
              <span className="num">{filtered.length}</span>
              {filtered.length !== rows.length ? (
                <>
                  {" / "}
                  <span className="num">{rows.length}</span>
                </>
              ) : null}
            </>
          )
        }
        extra={
          <>
            <Segmented<string> value={limit} onChange={setLimit} options={LIMITS.map((item) => ({ ...item }))} />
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
      <div className="flex flex-wrap items-center gap-2">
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
          第 {currentPage + 1} / {pageCount} 页
        </span>
        <Button
          size="sm"
          disabled={currentPage <= 0}
          onClick={() => setPage((value) => Math.max(0, value - 1))}
        >
          上一页
        </Button>
        <Button
          size="sm"
          disabled={currentPage >= pageCount - 1}
          onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}
        >
          下一页
        </Button>
      </div>
      <div className="overflow-x-auto">
        <table className="tbl">
          <thead>
            <tr>
              <th>时间</th>
              <th>操作者</th>
              <th>动作</th>
              <th>目标</th>
              <th>结果</th>
              <th className="text-left">详情</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <TableEmptyRow colSpan={6} />
            ) : (
              visible.map((row) => {
                const result = auditResult(row);
                const detail = detailText(row.detail);
                return (
                  <tr key={row.id} data-tone={result.tone}>
                    <td>
                      <span className="mono num text-[12px] text-dim">{fmtUnixClock(row.ts)}</span>
                    </td>
                    <td>
                      {row.actor_name ? (
                        row.actor_name
                      ) : (
                        <span className="text-muted">系统</span>
                      )}
                    </td>
                    <td>
                      <span className="mono text-[12px] text-body">{row.action ?? "—"}</span>
                    </td>
                    <td>
                      <span className="block max-w-[180px] truncate" title={row.target ?? ""}>
                        {row.target ?? "—"}
                      </span>
                    </td>
                    <td>
                      <Tag tone={result.tone}>{result.label}</Tag>
                    </td>
                    <td className="text-left">
                      <span
                        className="block max-w-[220px] truncate font-mono text-[10px] text-muted"
                        title={detail}
                      >
                        {detail}
                      </span>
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
