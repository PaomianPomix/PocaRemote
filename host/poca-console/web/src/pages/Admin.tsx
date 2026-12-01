// 服务管理页：管理员登录卡 + 用户/设备/分组/能力权限/审计/活跃会话六个页签。
// 令牌由 daemon 保管，本页只通过 /api/admin/* 代理访问账号服务；密码只在登录请求里出现。
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { LogIn, LogOut, Refresh, Shield } from "iconoir-react";
import { useConsole } from "../lib/store";
import { useAdmin } from "../lib/admin";
import { Button, Card, Field, INPUT_CLASS, Segmented, Tag, Toggle } from "../components/ui";
import type { AdminSessionInfo } from "../lib/types";
import { UsersPanel } from "./admin/UsersPanel";
import { DevicesPanel } from "./admin/DevicesPanel";
import { GroupsPanel } from "./admin/GroupsPanel";
import { CapsPanel } from "./admin/CapsPanel";
import { AuditPanel } from "./admin/AuditPanel";
import { SessionsPanel } from "./admin/SessionsPanel";
import { InlineError } from "./admin/parts";

type TabId = "users" | "devices" | "groups" | "capabilities" | "audit" | "sessions";

const TABS: { value: TabId; label: string }[] = [
  { value: "users", label: "用户" },
  { value: "devices", label: "设备" },
  { value: "groups", label: "分组" },
  { value: "capabilities", label: "能力权限" },
  { value: "audit", label: "审计" },
  { value: "sessions", label: "活跃会话" },
];

function fmtSessionExpiry(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function LoginCard({
  prefillServer,
  session,
}: {
  prefillServer: string;
  session: AdminSessionInfo | null;
}) {
  const { login, busy, refreshSession, sessionError } = useAdmin();
  const [serverUrl, setServerUrl] = useState(prefillServer);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remembered = session?.remember === true && !session?.loggedIn;
  const rememberError = remembered ? session?.error : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const result = await login({ serverUrl, name, password, remember });
    // 密码只用于本次登录请求，成功后立即清空 DOM 中的值。
    setPassword("");
    if (!result.ok) setError(result.error ?? "登录失败");
  };

  return (
    <div className="mx-auto flex w-full max-w-[440px] flex-col gap-3 pt-6">
      <Card>
        <div className="flex items-center gap-2.5 border-b border-hairline px-4 py-3">
          <span className="flex size-7 items-center justify-center rounded-[7px] bg-info-bg text-water-3">
            <Shield className="size-4" strokeWidth={1.6} />
          </span>
          <h2 className="min-w-0 truncate text-[13px] font-semibold text-ink">管理员登录</h2>
        </div>
        <form className="space-y-3 px-4 py-4" onSubmit={(event) => void submit(event)}>
          <Field label="服务端地址" hint="https">
            <input
              className={INPUT_CLASS}
              value={serverUrl}
              placeholder="https://account.example.com"
              autoComplete="url"
              onChange={(event) => setServerUrl(event.target.value)}
            />
          </Field>
          <Field label="管理员账号">
            <input
              className={INPUT_CLASS}
              value={name}
              autoComplete="username"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="密码">
            <input
              className={INPUT_CLASS}
              type="password"
              value={password}
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <div className="flex items-center gap-2">
            <Toggle checked={remember} onChange={setRemember} label="记住登录" />
            <span className="text-[12px] text-dim">记住登录</span>
          </div>
          {rememberError ? (
            <div className="space-y-2 rounded-control border border-warn/35 bg-warn-bg px-3 py-2">
              <p className="text-[12px] text-warn">{rememberError}</p>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void refreshSession({ retry: true })}
              >
                重试恢复登录
              </Button>
            </div>
          ) : null}
          <InlineError message={error} />
          {!error ? <InlineError message={sessionError} /> : null}
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={!name.trim() || !password || !serverUrl.trim()}
            icon={<LogIn className="size-3.5" />}
            className="w-full"
          >
            登录
          </Button>
        </form>
      </Card>
    </div>
  );
}

export function AdminPage() {
  const { state } = useConsole();
  const { session, loading, loaded, busy, sessionError, logout, refreshSession } = useAdmin();
  const [tab, setTab] = useState<TabId>("users");

  // 打开服务管理页时才读管理员会话（daemon 可能在此时才做 DPAPI 懒恢复）。
  useEffect(() => {
    if (!loaded) void refreshSession();
  }, [loaded, refreshSession]);

  if (!loaded || loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-[12px] text-muted">
        <span className="size-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
        读取中
      </div>
    );
  }

  if (!session?.loggedIn) {
    return (
      <LoginCard prefillServer={state?.host.service.url ?? session?.service ?? ""} session={session} />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-hairline pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Shield className="size-4 text-water-3" strokeWidth={1.6} />
          <span className="text-[13px] font-semibold text-ink">{session.name ?? "管理员"}</span>
          <Tag tone="busy">管理员</Tag>
          {session.remember ? <Tag tone="idle">已记住登录</Tag> : null}
        </div>
        <span className="min-w-0 truncate font-mono text-[11px] text-muted">
          {session.service?.replace(/^https?:\/\//, "") ?? "—"}
        </span>
        <span className="num text-[11px] text-muted">令牌到期 {fmtSessionExpiry(session.expiresAt)}</span>
        <div className="ml-auto flex items-center gap-2">
          {busy ? <span className="text-[11px] text-muted">处理中…</span> : null}
          <Button
            size="sm"
            variant="secondary"
            icon={<Refresh className="size-3.5" />}
            onClick={() => void refreshSession()}
          >
            刷新会话
          </Button>
          <Button size="sm" variant="secondary" icon={<LogOut className="size-3.5" />} onClick={() => void logout()}>
            退出登录
          </Button>
        </div>
      </div>
      {sessionError ? <InlineError message={sessionError} /> : null}

      <div className="flex flex-wrap items-center gap-2">
        <Segmented<TabId> value={tab} onChange={setTab} options={TABS} />
      </div>

      {tab === "users" ? <UsersPanel /> : null}
      {tab === "devices" ? <DevicesPanel /> : null}
      {tab === "groups" ? <GroupsPanel /> : null}
      {tab === "capabilities" ? <CapsPanel /> : null}
      {tab === "audit" ? <AuditPanel /> : null}
      {tab === "sessions" ? <SessionsPanel /> : null}
    </div>
  );
}
