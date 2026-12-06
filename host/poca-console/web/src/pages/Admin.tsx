// 服务管理页：未登录只有一张登录卡；已登录是页头卡（管理员/服务/令牌到期/退出）+ 六个页签。
// 令牌由 daemon 保管，本页只通过 /api/admin/* 代理访问账号服务；密码只在登录请求里出现。
import { useEffect, useState } from "react";
import type { ComponentType, FormEvent } from "react";
import {
  Computer,
  Group,
  Key,
  List,
  LogOut,
  Refresh,
  User,
  VideoCamera,
} from "iconoir-react";
import { useConsole } from "../lib/store";
import { useAdmin } from "../lib/admin";
import {
  Button,
  Card,
  CardHead,
  Field,
  IconButton,
  INPUT_CLASS,
  Toggle,
} from "../components/ui";
import type { AdminSessionInfo } from "../lib/types";
import { UsersPanel } from "./admin/UsersPanel";
import { DevicesPanel } from "./admin/DevicesPanel";
import { GroupsPanel } from "./admin/GroupsPanel";
import { CapsPanel } from "./admin/CapsPanel";
import { SessionsPanel } from "./admin/SessionsPanel";
import { AuditPanel } from "./admin/AuditPanel";
import { InlineError } from "./admin/parts";

type TabId = "users" | "devices" | "groups" | "capabilities" | "sessions" | "audit";

interface TabDef {
  id: TabId;
  label: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
}

const TABS: TabDef[] = [
  { id: "users", label: "用户", icon: User },
  { id: "devices", label: "设备", icon: Computer },
  { id: "groups", label: "分组", icon: Group },
  { id: "capabilities", label: "能力权限", icon: Key },
  { id: "sessions", label: "活跃会话", icon: VideoCamera },
  { id: "audit", label: "审计", icon: List },
];

const EXPIRY_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function fmtSessionExpiry(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return EXPIRY_FORMAT.format(date);
}

/* ---------- 未登录：单卡（max-width 400、居中） ---------- */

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

  // 设置里的服务地址可能在会话读取完成后才有值；仅在输入框为空时补上。
  useEffect(() => {
    setServerUrl((current) => (current || prefillServer));
  }, [prefillServer]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const result = await login({ serverUrl, name, password, remember });
    // 密码只用于本次登录请求，成功后立即清空 DOM 中的值。
    setPassword("");
    if (!result.ok) setError(result.error ?? "登录失败");
  };

  return (
    <div className="mx-auto mt-10 w-full max-w-[400px]">
      <Card className="rise">
        <CardHead title="管理员登录" />
        <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
          <Field label="服务端地址">
            <input
              className={INPUT_CLASS}
              value={serverUrl}
              placeholder="https://account.example.com"
              autoComplete="url"
              spellCheck={false}
              onChange={(event) => setServerUrl(event.target.value)}
            />
          </Field>
          <Field label="管理员账号">
            <input
              className={INPUT_CLASS}
              value={name}
              autoComplete="username"
              spellCheck={false}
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
          <div className="switch-row">
            <span className="name">记住登录</span>
            <Toggle checked={remember} onChange={setRemember} label="记住登录" />
          </div>
          {rememberError ? (
            <div className="flex flex-col items-start gap-2 rounded-control bg-warn-bg px-3 py-2 text-[12px] text-warn">
              <span>{rememberError}</span>
              <Button size="sm" onClick={() => void refreshSession({ retry: true })}>
                重试恢复登录
              </Button>
            </div>
          ) : null}
          <InlineError message={error ?? sessionError} />
          <Button
            type="submit"
            variant="primary"
            size="lg"
            loading={busy}
            disabled={!name.trim() || !password || !serverUrl.trim()}
            className="w-full"
          >
            登录
          </Button>
        </form>
      </Card>
    </div>
  );
}

/* ---------- 页面 ---------- */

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
      <div className="mx-auto mt-10 w-full max-w-[400px]">
        <Card className="rise">
          <CardHead title="管理员登录" />
          <div className="flex items-center gap-2 text-[12px] text-muted">
            <span className="size-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
            读取中
          </div>
        </Card>
      </div>
    );
  }

  if (!session?.loggedIn) {
    return (
      <LoginCard
        prefillServer={state?.host.service.url ?? session?.service ?? ""}
        session={session}
      />
    );
  }

  const serviceHost = session.service?.replace(/^https?:\/\//, "") ?? "—";

  return (
    <div className="bento">
      <Card className="c12 rise">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="grid size-[30px] shrink-0 place-items-center rounded-[9px] bg-info-bg text-accent">
              <User className="size-4" />
            </span>
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold leading-tight text-ink">
                {session.name ?? "—"}
              </div>
              <div className="text-[12px] leading-tight text-muted">
                {session.role === "member" ? "成员" : "管理员"}
              </div>
            </div>
          </div>

          <span className="kv min-w-0">
            <span className="k">服务</span>
            <span className="v mono">{serviceHost}</span>
          </span>
          <span className="kv">
            <span className="k">令牌到期</span>
            <span className="v mono num">{fmtSessionExpiry(session.expiresAt)}</span>
          </span>

          <span className="flex-1" />

          {busy ? <span className="text-[11px] text-muted">处理中…</span> : null}
          <IconButton
            label="刷新会话"
            icon={<Refresh className="size-4" />}
            disabled={busy}
            onClick={() => void refreshSession()}
          />
          <Button
            size="sm"
            icon={<LogOut className="size-3.5" />}
            loading={busy}
            onClick={() => void logout()}
          >
            退出登录
          </Button>
        </div>

        {sessionError ? <InlineError message={sessionError} /> : null}

        <div
          className="flex flex-wrap items-center gap-[2px] self-start rounded-control bg-sunken p-[3px]"
          role="group"
          aria-label="服务管理页签"
        >
          {TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setTab(item.id)}
                className={`inline-flex h-[30px] items-center gap-1.5 rounded-[7px] px-3.5 text-[13px] transition-colors ${
                  active
                    ? "bg-card font-medium text-water-6 shadow-[0_1px_2px_rgba(32,49,55,0.07)]"
                    : "text-dim hover:text-ink"
                }`}
              >
                <Icon className="size-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </Card>

      {tab === "users" ? <UsersPanel /> : null}
      {tab === "devices" ? <DevicesPanel /> : null}
      {tab === "groups" ? <GroupsPanel /> : null}
      {tab === "capabilities" ? <CapsPanel /> : null}
      {tab === "sessions" ? <SessionsPanel /> : null}
      {tab === "audit" ? <AuditPanel /> : null}
    </div>
  );
}
