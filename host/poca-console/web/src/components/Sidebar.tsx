import type { ComponentType } from "react";
import {
  Dashboard,
  Display4k,
  Journal,
  Network,
  Settings,
  Shield,
  VideoCamera,
} from "iconoir-react";
import { useConsole } from "../lib/store";
import { phaseLabel, phaseTone, StatusDot } from "./ui";
import { href, type RouteId, useRoute } from "../lib/router";

type IconComponent = ComponentType<{ className?: string; strokeWidth?: number }>;

interface NavItem {
  id: RouteId;
  label: string;
  icon: IconComponent;
}

const NAV: NavItem[] = [
  { id: "overview", label: "概览", icon: Dashboard },
  { id: "session", label: "会话", icon: VideoCamera },
  { id: "display", label: "显示", icon: Display4k },
  { id: "network", label: "网络", icon: Network },
  { id: "logs", label: "日志", icon: Journal },
];

const SERVICE_NAV: NavItem[] = [{ id: "admin", label: "服务管理", icon: Shield }];

export function LogoMark() {
  return (
    <span className="flex size-7 items-center justify-center rounded-[7px] bg-water-4">
      <svg viewBox="0 0 24 24" className="size-4" aria-hidden>
        <rect x="4" y="12" width="3.4" height="7.4" rx="1.2" fill="#357f91" />
        <rect x="10.3" y="8" width="3.4" height="11.4" rx="1.2" fill="#6fc0d1" />
        <rect x="16.6" y="4.6" width="3.4" height="14.8" rx="1.2" fill="#b9e4ec" />
      </svg>
    </span>
  );
}

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <a
      href={href(item.id)}
      aria-current={active ? "page" : undefined}
      className={`relative flex h-9 items-center gap-2.5 rounded-control px-3 text-[13px] transition-colors duration-150 ${
        active
          ? "border border-hairline bg-card font-medium text-water-4 shadow-card"
          : "border border-transparent text-body hover:bg-card/70 hover:text-ink"
      }`}
    >
      {active ? (
        <span className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-r-full bg-water-2" />
      ) : null}
      <Icon className={`size-4 ${active ? "text-water-3" : "text-dim"}`} />
      {item.label}
    </a>
  );
}

export function Sidebar() {
  const { state, source } = useConsole();
  const { route } = useRoute();
  const phase = state?.host.phase ?? "idle";
  const tone = phaseTone(phase);
  const adminLoggedIn = Boolean(state?.admin?.loggedIn);

  return (
    <aside className="flex w-[208px] shrink-0 flex-col border-r border-hairline">
      <div className="flex h-14 items-center gap-2.5 px-4">
        <LogoMark />
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-semibold leading-4 tracking-tight text-ink">
            PocaRemote
          </span>
          <span className="block text-[11px] leading-3 text-muted">被控端控制台</span>
        </span>
      </div>

      <nav className="mt-1 space-y-0.5 px-2">
        {NAV.map((item) => (
          <NavLink key={item.id} item={item} active={route === item.id} />
        ))}
      </nav>

      <div className="mt-3 px-2">
        <div className="px-3 pb-1 text-[10px] font-medium tracking-[0.08em] text-muted">
          服务端
        </div>
        <nav className="space-y-0.5">
          {SERVICE_NAV.map((item) => (
            <NavLink key={item.id} item={item} active={route === item.id} />
          ))}
        </nav>
      </div>

      <div className="mt-auto space-y-2 px-2 pb-3">
        <a
          href={href("settings")}
          className={`relative flex h-9 items-center gap-2.5 rounded-control px-3 text-[13px] transition-colors duration-150 ${
            route === "settings"
              ? "border border-hairline bg-card font-medium text-water-4 shadow-card"
              : "border border-transparent text-body hover:bg-card/70 hover:text-ink"
          }`}
        >
          {route === "settings" ? (
            <span className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-r-full bg-water-2" />
          ) : null}
          <Settings
            className={`size-4 ${route === "settings" ? "text-water-3" : "text-dim"}`}
          />
          设置
        </a>

        <div className="border-t border-hairline px-2 pt-3">
          <div className="flex items-center gap-2">
            <StatusDot tone={source === "offline" ? "danger" : tone} />
            <span className="min-w-0 truncate text-[12px] font-medium text-ink">
              {state?.host.name ?? "—"}
            </span>
            <span className="ml-auto text-[11px] text-muted">
              {source === "offline" ? "未连接" : source === "demo" ? "演示" : phaseLabel(phase)}
            </span>
          </div>
          <div className="mt-1.5 truncate font-mono text-[11px] text-dim">
            {state?.host.service.url?.replace(/^https?:\/\//, "") ?? "—"}
          </div>
          <div className="num mt-0.5 flex items-center gap-1 text-[10px] text-muted">
            <span>console {state?.console.version ?? "0.1.0"}</span>
            {adminLoggedIn ? (
              <>
                <span className="text-line2">·</span>
                <span className="truncate text-water-3">{state?.admin?.name ?? "管理员"}</span>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </aside>
  );
}
