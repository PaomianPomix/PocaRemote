import { Sidebar } from "./components/Sidebar";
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
import { LogoMark } from "./components/Sidebar";
import { Button, Tag } from "./components/ui";

function BootScreen() {
  const { source, refresh } = useConsole();
  return (
    <div className="flex h-full items-center justify-center">
      <div className="flex w-64 flex-col items-center gap-4">
        <div className="flex items-center gap-2.5">
          <LogoMark />
          <span className="text-[13px] font-semibold tracking-tight text-ink">
            PocaRemote
          </span>
        </div>
        <div className="w-full border-t border-dashed border-line2" />
        <div className="flex items-center gap-2">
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

  if (!state) return <BootScreen />;

  return (
    <AdminProvider>
      <div className="flex h-full">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar />
          <main className="flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[1120px] px-6 py-4">
              {route === "overview" ? <OverviewPage /> : null}
              {route === "session" ? <SessionPage /> : null}
              {route === "display" ? <DisplayPage /> : null}
              {route === "network" ? <NetworkPage /> : null}
              {route === "logs" ? <LogsPage /> : null}
              {route === "admin" ? <AdminPage /> : null}
              {route === "settings" ? <SettingsPage /> : null}
            </div>
          </main>
        </div>
      </div>
    </AdminProvider>
  );
}
