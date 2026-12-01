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

export function ComponentsCard({ className = "" }: { className?: string }) {
  const { state, act, pending } = useConsole();
  const components = state?.components ?? [];

  return (
    <Card className={className}>
      <CardHead
        title="组件"
        meta={state ? `${components.filter((c) => c.state === "running" || c.state === "ready").length}/${components.length}` : undefined}
        extra={
          <span className="num text-[10px] text-muted">
            {state ? fmtClock(state.updatedAt) : "—"}
          </span>
        }
      />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] table-fixed">
          <colgroup>
            <col className="w-[42%]" />
            <col className="w-[12%]" />
            <col className="w-[20%]" />
            <col className="w-[10%]" />
            <col className="w-[8%]" />
            <col className="w-[8%]" />
          </colgroup>
          <thead>
            <tr className="border-y border-hairline/70 text-left text-[11px] text-muted">
              <th className="py-1 pl-4 font-normal">组件</th>
              <th className="py-1.5 font-normal">状态</th>
              <th className="py-1.5 font-normal">版本</th>
              <th className="py-1.5 font-normal">端口</th>
              <th className="py-1.5 font-normal">PID</th>
              <th className="py-1.5 pr-4 text-right font-normal">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline/60">
            {components.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6">
                  <div className="w-40 border-t border-dashed border-line2" />
                </td>
              </tr>
            ) : (
              components.map((component) => {
                const tone = componentTone(component.state);
                const busy =
                  component.state === "starting" || component.state === "stopping";
                return (
                  <tr
                    key={component.id}
                    className="group transition-colors hover:bg-subtle"
                  >
                    <td className="py-2 pl-4">
                      <div className="flex items-center gap-2">
                        <StatusDot tone={tone} pulse={busy} />
                        <span className="whitespace-nowrap text-[13px] font-medium text-ink">
                          {component.label}
                        </span>
                        <span className="hidden truncate font-mono text-[10px] text-muted 2xl:inline">
                          {component.detail}
                        </span>
                      </div>
                    </td>
                    <td className="py-2">
                      <span
                        className={`text-[12px] ${
                          tone === "idle" ? "text-dim" : TONE[tone].text
                        }`}
                      >
                        {componentStateLabel(component.state)}
                      </span>
                    </td>
                    <td className="truncate py-2 pr-2 font-mono text-[11px] text-dim">
                      {component.version ?? "—"}
                    </td>
                    <td className="num py-2 font-mono text-[12px] text-body">
                      {component.port ?? "—"}
                    </td>
                    <td className="num py-2 font-mono text-[12px] text-dim">
                      {component.pid ?? "—"}
                    </td>
                    <td className="py-2 pr-3 text-right">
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
