import { useConsole } from "../lib/store";
import { navigate } from "../lib/router";
import { fmtClock } from "../lib/format";
import {
  Button,
  Card,
  CardHead,
  componentStateLabel,
  componentTone,
  StatusDot,
  TONE,
} from "./ui";

/** 组件表：.tbl + 行首状态条 + 状态点 + 行内「日志 / 探测」动作。 */
export function ComponentsCard({ className = "" }: { className?: string }) {
  const { state, act, pending } = useConsole();
  const components = state?.components ?? [];
  const readyCount = components.filter(
    (c) => c.state === "running" || c.state === "ready",
  ).length;

  return (
    <Card className={className}>
      <CardHead
        title="组件"
        meta={state ? `${readyCount} / ${components.length}` : undefined}
        extra={
          <span className="mono caption muted num">
            {state ? fmtClock(state.updatedAt) : "—"}
          </span>
        }
      />
      <div className="overflow-x-auto">
        <table className="tbl" style={{ minWidth: 640 }}>
          <colgroup>
            <col style={{ width: "38%" }} />
            <col style={{ width: "13%" }} />
            <col style={{ width: "21%" }} />
            <col style={{ width: "11%" }} />
            <col style={{ width: "9%" }} />
            <col style={{ width: "8%" }} />
          </colgroup>
          <thead>
            <tr>
              <th>组件</th>
              <th>状态</th>
              <th>版本</th>
              <th>端口</th>
              <th>PID</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {components.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-4">
                  <div className="empty" />
                </td>
              </tr>
            ) : (
              components.map((component) => {
                const tone = componentTone(component.state);
                const busy =
                  component.state === "starting" || component.state === "stopping";
                return (
                  <tr key={component.id} data-tone={tone}>
                    <td>
                      <span className="rowdot">
                        <StatusDot tone={tone} pulse={busy} />
                        <span className="lead">{component.label}</span>
                        {component.detail ? (
                          <span className="mono tiny muted truncate max-w-[220px]">
                            {component.detail}
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td>
                      <span
                        className={
                          tone === "idle" ? "text-dim" : TONE[tone].text
                        }
                      >
                        {componentStateLabel(component.state)}
                      </span>
                    </td>
                    <td className="mono">{component.version ?? "—"}</td>
                    <td className="mono num">{component.port ?? "—"}</td>
                    <td className="mono num">{component.pid ?? "—"}</td>
                    <td>
                      {component.id === "guard" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={pending === "guard/probe"}
                          onClick={() => void act("guard/probe")}
                        >
                          探测
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => navigate("logs", { source: component.id })}
                        >
                          日志
                        </Button>
                      )}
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
