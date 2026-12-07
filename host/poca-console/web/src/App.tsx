import { useEffect, useRef } from "react";
import { Sidebar, LogoMark } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { useConsole } from "./lib/store";
import { useRoute } from "./lib/router";
import { AdminProvider } from "./lib/admin";
import { OverviewPage } from "./pages/Overview";
import { SessionPage } from "./pages/Session";
import { DisplayPage } from "./pages/Display";
import { NetworkPage } from "./pages/Network";
import { LogsPage } from "./pages/Logs";
import { AdminPage } from "./pages/Admin";
import { SettingsPage } from "./pages/Settings";
import { Button, StatusDot, Tag } from "./components/ui";

function BootScreen() {
  const { source, refresh } = useConsole();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 px-6">
      <div className="flex items-center gap-3">
        <LogoMark className="size-9" />
        <div>
          <div className="text-[15px] font-semibold text-ink">PocaRemote</div>
          <div className="text-[11px] text-muted">被控端控制台</div>
        </div>
      </div>
      <div className="w-full max-w-[320px]">
        <div className="empty">
          <Tag tone={source === "offline" ? "danger" : "idle"}>
            {source === "offline" ? "未连接" : "连接中"}
          </Tag>
          <Button size="sm" variant="secondary" onClick={refresh}>
            重试
          </Button>
        </div>
      </div>
    </div>
  );
}

const SECURE_DESKTOP_HINT =
  "主机正在等待安全桌面确认（UAC/锁屏）。串流画面可能停住、输入可能无效；请在本机完成确认后重连。";

/**
 * 全局、非阻塞的安全桌面提示条（UAC/锁屏）。
 * 只在 state.secureDesktop.active 时出现；本机控制台提示，Android 客户端通知/暂停需协议改动（未实现）。
 */
function SecureDesktopBanner() {
  const { state } = useConsole();
  if (!state?.secureDesktop?.active) return null;
  return (
    <div className="confirm secure-banner" role="status" aria-live="polite">
      <StatusDot tone="warn" pulse />
      <span className="msg">{SECURE_DESKTOP_HINT}</span>
    </div>
  );
}

export default function App() {
  const { state } = useConsole();
  const { route } = useRoute();
  const contentRef = useRef<HTMLElement>(null);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [route]);

  if (!state) return <BootScreen />;

  return (
    <AdminProvider>
      <div className="shell">
        <Sidebar />
        <div className="main">
          <Topbar />
          <SecureDesktopBanner />
          <main ref={contentRef} className="content">
            {route === "overview" ? <OverviewPage /> : null}
            {route === "session" ? <SessionPage /> : null}
            {route === "display" ? <DisplayPage /> : null}
            {route === "network" ? <NetworkPage /> : null}
            {route === "logs" ? <LogsPage /> : null}
            {route === "admin" ? <AdminPage /> : null}
            {route === "settings" ? <SettingsPage /> : null}
          </main>
        </div>
      </div>
    </AdminProvider>
  );
}
