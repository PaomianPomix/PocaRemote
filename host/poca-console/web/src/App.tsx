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
import { Button, Tag } from "./components/ui";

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
