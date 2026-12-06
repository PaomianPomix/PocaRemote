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
import { phaseTone, StatusDot } from "./ui";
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

const SERVICE_NAV: NavItem[] = [
  { id: "admin", label: "服务管理", icon: Shield },
  { id: "settings", label: "设置", icon: Settings },
];

/** 品牌图形（public/brand-icon.svg）。保留导出供兼容旧调用。 */
export function LogoMark({ className = "" }: { className?: string }) {
  return (
    <img
      src="./brand-icon.svg"
      alt=""
      aria-hidden
      draggable={false}
      className={`brand-icon shrink-0 select-none ${className}`}
    />
  );
}

function NavLink({
  item,
  active,
  badge,
}: {
  item: NavItem;
  active: boolean;
  badge?: number | null;
}) {
  const Icon = item.icon;
  return (
    <a href={href(item.id)} aria-current={active ? "page" : undefined} className="nav">
      <Icon />
      <span className="truncate">{item.label}</span>
      {badge != null ? <span className="badge">{badge}</span> : null}
    </a>
  );
}

export function Sidebar() {
  const { state, source } = useConsole();
  const { route } = useRoute();
  const phase = state?.host.phase ?? "idle";
  const tone = source === "offline" ? "danger" : phaseTone(phase);
  const sessionId = state?.session.active ? state.session.id : null;
  const adminLoggedIn = Boolean(state?.admin?.loggedIn);

  return (
    <aside className="side">
      <div className="brand">
        <LogoMark />
        <div className="min-w-0">
          <div className="name truncate">PocaRemote</div>
          <div className="sub truncate">被控端控制台</div>
        </div>
      </div>

      <nav aria-label="主导航">
        {NAV.map((item) => (
          <NavLink
            key={item.id}
            item={item}
            active={route === item.id}
            badge={item.id === "session" ? sessionId : null}
          />
        ))}
      </nav>

      <div className="nav-group">服务端</div>
      <nav aria-label="服务端导航">
        {SERVICE_NAV.map((item) => (
          <NavLink key={item.id} item={item} active={route === item.id} />
        ))}
      </nav>

      <img
        className="side-mascot"
        src="./mascot.png"
        alt=""
        aria-hidden
        draggable={false}
      />

      <div className="side-foot">
        <div className="n">
          <StatusDot tone={tone} pulse={tone === "ok"} />
          <span className="truncate">{state?.host.name ?? "—"}</span>
        </div>
        <div className="s mono">
          {state?.host.service.url?.replace(/^https?:\/\//, "") ?? "—"}
        </div>
        <div className="s mono">
          console {state?.console.version ?? "0.1.0"}
          {adminLoggedIn ? ` · ${state?.admin?.name ?? "管理员"}` : ""}
        </div>
      </div>
    </aside>
  );
}
