import { Fragment, useState } from "react";
import { Download, Plus, Refresh } from "iconoir-react";
import { useConsole } from "../lib/store";
import type {
  ActionName,
  DisplayMode,
  DriverSourceMode,
  MonitorInfo,
} from "../lib/types";
import { fmtClock } from "../lib/format";
import {
  DRIVER_SOURCE_OPTIONS,
  driverInstalledVersionLabel,
  driverMirrorName,
  driverOperationActive,
  driverOperationKindLabel,
  driverOperationPhaseLabel,
  driverPackageLabel,
  driverPackageTone,
  driverProgressPercent,
  driverStatusLabel,
  driverStatusTone,
} from "../lib/driver";
import {
  Button,
  Card,
  CardHead,
  Segmented,
  StatusDot,
  Tag,
  TONE,
} from "../components/ui";
import { MiniFact } from "../components/PageParts";

const ICON = { strokeWidth: 1.6 } as const;

function resolution(width: number | null, height: number | null): string {
  return width && height ? `${width}×${height}` : "—";
}

function displayModeLabel(mode: DisplayMode | undefined): string {
  if (mode === "virtual") return "虚拟";
  if (mode === "privacy") return "隐私";
  return "物理";
}

type DriverConfirm = "install" | "disable" | null;

function DriverCard() {
  const { state, act, pending, demo, demoStore, refresh } = useConsole();
  const driver = state?.driver ?? null;
  const [confirm, setConfirm] = useState<DriverConfirm>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourceSaving, setSourceSaving] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);

  const operation = driver?.operation ?? null;
  const operationActive = driverOperationActive(operation);
  const progress = driverProgressPercent(operation);
  const status = driverStatusLabel(driver);
  const statusTone = driverStatusTone(driver);
  const pendingAny = pending !== null;
  const locked = pendingAny || operationActive || sourceSaving;
  const packageReady = Boolean(driver?.package);
  const sourceMode = driver?.source?.mode ?? "auto";

  const run = async (name: ActionName, body?: unknown): Promise<boolean> => {
    setError(null);
    const result = await act(name, body);
    if (result.error) {
      setError(result.error.message || "操作失败");
      return false;
    }
    return true;
  };

  const confirmInstall = async () => {
    setConfirm(null);
    await run("driver/install", { download: !packageReady });
  };

  const confirmDisable = async () => {
    setConfirm(null);
    await run("driver/disable");
  };

  const retry = () => {
    if (locked) return;
    switch (operation?.kind) {
      case "install":
        setConfirm("install");
        break;
      case "disable":
        setConfirm("disable");
        break;
      case "download":
        void run("driver/download", { force: true });
        break;
      case "enable":
        void run("driver/enable");
        break;
      default:
        void run("driver/refresh");
    }
  };

  const saveSource = async (mode: DriverSourceMode) => {
    if (!driver || sourceSaving || mode === sourceMode || operationActive) return;
    setSourceError(null);
    setSourceSaving(true);
    try {
      if (demo && demoStore) {
        const result = await demoStore.saveSettings({
          ...demoStore.getSettings(),
          driverSource: mode,
        });
        if (result.error) throw new Error(result.error.message);
        refresh();
      } else {
        const res = await fetch("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ driverSource: mode }),
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          throw new Error(payload?.error?.message ?? `HTTP ${res.status}`);
        }
        refresh();
      }
    } catch (cause) {
      setSourceError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSourceSaving(false);
    }
  };

  const showDownloadInstall = driver?.state === "not-installed";
  const showInstall = driver?.state === "staged";
  const showEnable = driver?.state === "installed-disabled";
  const showDisable = driver?.state === "installed-enabled";

  return (
    <Card className="col-span-12 xl:col-span-8">
      <CardHead
        title="虚拟屏驱动"
        meta={driver ? `${driver.name} · ${driver.license}` : undefined}
        extra={
          <>
            {driver ? (
              <Button
                size="sm"
                variant="ghost"
                loading={pending === "driver/refresh"}
                disabled={locked}
                onClick={() => void run("driver/refresh")}
              >
                刷新
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              loading={pending === "guard/probe"}
              disabled={pendingAny}
              icon={<Refresh className="size-3" {...ICON} />}
              onClick={() => void run("guard/probe")}
            >
              探测
            </Button>
          </>
        }
      />
      <div className="px-4 pb-4">
        <div className="flex items-center gap-2">
          <StatusDot tone={statusTone} pulse={operationActive} />
          <span
            className={`text-[16px] font-semibold leading-none ${
              statusTone === "idle" ? "text-ink" : TONE[statusTone].text
            }`}
          >
            {status}
          </span>
          {driver?.installed && driver.updateAvailable ? (
            <Tag tone="warn">有新版本</Tag>
          ) : null}
          {showInstall ? <Tag tone="busy">待安装</Tag> : null}
          <span className="num ml-auto truncate font-mono text-[10px] text-muted">
            {driver?.device?.instanceId ?? (driver ? "无设备" : "—")}
          </span>
        </div>

        <div
          className="mt-2.5 line-clamp-1 min-h-[16px] font-mono text-[10px] leading-4 text-muted"
          title={driver?.readyDetail ?? driver?.detail ?? undefined}
        >
          {driver?.readyDetail ?? driver?.detail ?? "—"}
        </div>

        <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <MiniFact
            label="驱动版本"
            mono
            value={driverInstalledVersionLabel(
              driver?.installedVersion ??
                (driver?.installed ? driver.version : null),
            )}
          />
          <MiniFact
            label="可用版本"
            mono
            tone={
              driver?.installed && driver.updateAvailable ? "warn" : undefined
            }
            value={driver?.version ?? driver?.package?.version ?? "—"}
          />
          <MiniFact
            label="探针"
            value={driver ? (driver.ready ? "就绪" : "未就绪") : "—"}
            tone={driver?.ready ? "ok" : driver ? "warn" : undefined}
          />
          <MiniFact
            label="下载包"
            value={driverPackageLabel(driver?.package)}
            tone={driverPackageTone(driver?.package)}
          />
        </div>

        {driver?.otherVirtualAdapters?.length ? (
          <div className="mt-2 flex min-w-0 items-center gap-1.5">
            <Tag tone="warn">其他虚拟适配器</Tag>
            <span className="truncate text-[11px] text-dim">
              {driver.otherVirtualAdapters
                .map(
                  (adapter) =>
                    adapter.description ?? adapter.provider ?? adapter.instanceId ?? "—",
                )
                .join("、")}
            </span>
          </div>
        ) : null}

        {driver ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="shrink-0 text-[12px] text-dim">下载源</span>
            <Segmented<DriverSourceMode>
              value={sourceMode}
              options={DRIVER_SOURCE_OPTIONS}
              disabled={locked}
              onChange={(mode) => void saveSource(mode)}
            />
            {sourceMode === "mirror" ? (
              <>
                <span className="num min-w-0 truncate text-[11px] text-body">
                  {driverMirrorName(driver) ?? "镜像"}
                </span>
                {driver.source?.customMirror ? (
                  <Tag tone="busy">自定义</Tag>
                ) : null}
              </>
            ) : null}
            {sourceSaving ? (
              <span className="text-[11px] text-muted">保存中</span>
            ) : null}
            {sourceError ? (
              <span
                className="min-w-0 truncate text-[11px] text-danger"
                title={sourceError}
              >
                {sourceError}
              </span>
            ) : null}
          </div>
        ) : null}

        {operationActive ? (
          <div className="mt-3">
            <div className="flex items-center gap-2 text-[11px]">
              <span className="font-medium text-body">
                {driverOperationKindLabel(operation?.kind)}
              </span>
              <span
                className={
                  operation?.phase === "waiting-elevation"
                    ? TONE.warn.text
                    : "text-dim"
                }
              >
                {driverOperationPhaseLabel(operation?.phase) ?? "进行中"}
              </span>
              {progress != null && operation?.phase !== "waiting-elevation" ? (
                <span className="num ml-auto text-[11px] text-dim">
                  {progress}%
                </span>
              ) : null}
            </div>
            <div
              className="mt-1.5 h-1 overflow-hidden rounded-[1px] bg-sunken"
              role="progressbar"
              aria-label="驱动操作进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress ?? undefined}
            >
              <div
                className={`h-full ${TONE.busy.bar} ${
                  progress == null ? "w-full opacity-40 pulse-dot" : ""
                }`}
                style={progress == null ? undefined : { width: `${progress}%` }}
              />
            </div>
            {operation?.message ? (
              <div
                className="mt-1 truncate text-[11px] text-muted"
                title={operation.message}
              >
                {operation.message}
              </div>
            ) : null}
          </div>
        ) : null}

        {operation?.phase === "failed" ? (
          <div className="mt-2 flex items-center gap-2 rounded-control bg-danger-bg px-2 py-1.5">
            <span
              className="min-w-0 flex-1 truncate text-[11px] text-danger"
              title={operation.error?.message ?? undefined}
            >
              {operation.error?.message ?? "操作失败"}
            </span>
            {operation.kind ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={pendingAny}
                onClick={retry}
              >
                重试
              </Button>
            ) : null}
          </div>
        ) : null}
        {operation?.phase === "cancelled" ? (
          <div className="mt-2 text-[11px] text-warn">已取消</div>
        ) : null}
        {operation?.phase === "succeeded" ? (
          <div className="mt-2 text-[11px] text-ok">
            已完成{operation.finishedAt ? ` · ${fmtClock(operation.finishedAt)}` : ""}
          </div>
        ) : null}

        {confirm === "install" ? (
          <div className="mt-2 flex items-center gap-2 rounded-control bg-warn-bg px-2 py-1.5">
            <span className="flex-1 text-[11px] leading-4 text-warn">
              会请求管理员授权；未受信任时导入驱动签名证书
            </span>
            <Button
              size="sm"
              variant="secondary"
              loading={pending === "driver/install"}
              onClick={() => void confirmInstall()}
            >
              确认安装
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
              取消
            </Button>
          </div>
        ) : null}
        {confirm === "disable" ? (
          <div className="mt-2 flex items-center gap-2 rounded-control bg-warn-bg px-2 py-1.5">
            <span className="flex-1 text-[11px] leading-4 text-warn">
              虚拟显示器会从桌面移除
            </span>
            <Button
              size="sm"
              variant="secondary"
              loading={pending === "driver/disable"}
              onClick={() => void confirmDisable()}
            >
              确认禁用
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
              取消
            </Button>
          </div>
        ) : null}

        {error ? <div className="mt-1.5 text-[11px] text-danger">{error}</div> : null}

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-hairline/80 pt-3">
          {showDownloadInstall ? (
            <Button
              variant="primary"
              icon={<Download className="size-3.5" {...ICON} />}
              loading={pending === "driver/install"}
              disabled={locked}
              onClick={() => setConfirm("install")}
            >
              下载并安装
            </Button>
          ) : null}
          {showInstall ? (
            <Button
              variant="primary"
              loading={pending === "driver/install"}
              disabled={locked}
              onClick={() => setConfirm("install")}
            >
              安装
            </Button>
          ) : null}
          {showEnable ? (
            <Button
              variant="primary"
              loading={pending === "driver/enable"}
              disabled={locked}
              onClick={() => void run("driver/enable")}
            >
              启用
            </Button>
          ) : null}
          {showDisable ? (
            <>
              <Button
                variant="danger"
                loading={pending === "driver/disable"}
                disabled={locked}
                onClick={() => setConfirm("disable")}
              >
                禁用
              </Button>
              <Button
                variant="secondary"
                loading={pending === "driver/download"}
                disabled={locked}
                onClick={() => void run("driver/download", { force: true })}
              >
                重新下载
              </Button>
            </>
          ) : null}
          {!driver ? (
            <Button
              variant="secondary"
              loading={pending === "driver/refresh"}
              disabled={pendingAny}
              onClick={() => void run("driver/refresh")}
            >
              刷新
            </Button>
          ) : null}
          {driver ? (
            <span className="num ml-auto truncate text-[10px] text-muted">
              {driver.project} · {driver.license}
            </span>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

function ModeCard() {
  const { state, act, pending } = useConsole();
  const display = state?.display;
  const mode = display?.mode ?? "physical";
  const online = state?.host.phase === "online";
  const primary = display?.monitors.find((monitor) => monitor.primary) ?? display?.monitors[0];
  const [confirmMode, setConfirmMode] = useState<DisplayMode | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 离线：选择写入「下次上线」的模式；在线：虚拟/隐私由 Sunshine 启动参数决定，切换需要重启（短暂断流）。
  const needsConfirm = (next: DisplayMode) => next === "privacy" || (online && next !== mode);

  const onMode = async (next: DisplayMode) => {
    if (next === mode) return;
    if (needsConfirm(next) && confirmMode !== next) {
      setConfirmMode(next);
      return;
    }
    setError(null);
    const result = await act("display/mode", { mode: next });
    setConfirmMode(null);
    if (result.error) {
      setError(
        result.error.code === "host_busy"
          ? "切换中"
          : result.error.code === "invalid_mode"
            ? "不支持"
            : result.error.message || "切换失败",
      );
    }
  };

  return (
    <Card className="col-span-12 xl:col-span-4">
      <CardHead
        title="显示模式"
        meta={`显示器 ${display?.monitors.length ?? 0}`}
        extra={
          <span className="flex items-center gap-1.5">
            {!online && mode !== "physical" ? <Tag tone="busy">待启动</Tag> : null}
            <span className="text-[10px] text-muted">输出</span>
            <span className="num max-w-[120px] truncate font-mono text-[11px] text-body">
              {primary?.name ?? "—"}
            </span>
          </span>
        }
      />
      <div className="px-4 pb-4">
        <Segmented<DisplayMode>
          stretch
          value={mode}
          onChange={(next) => void onMode(next)}
          disabled={pending === "display/mode"}
          options={[
            { value: "physical", label: "物理" },
            { value: "virtual", label: "虚拟" },
            { value: "privacy", label: "隐私" },
          ]}
        />

        {confirmMode ? (
          <div className="mt-2 flex items-center gap-2 rounded-control bg-warn-bg px-2 py-1.5">
            <span className="flex-1 text-[11px] leading-4 text-warn">
              {confirmMode === "privacy" ? "物理屏停止输出" : "切换会短暂断流"}
            </span>
            <Button
              size="sm"
              variant="secondary"
              loading={pending === "display/mode"}
              onClick={() => void onMode(confirmMode)}
            >
              确认
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmMode(null)}>
              取消
            </Button>
          </div>
        ) : null}

        {error ? <div className="mt-1.5 text-[11px] text-danger">{error}</div> : null}

        <div className="mt-3 grid grid-cols-2 gap-2">
          <MiniFact
            label="分辨率"
            value={resolution(primary?.width ?? null, primary?.height ?? null)}
            mono
          />
          <MiniFact label="刷新率" value={primary?.hz ? `${primary.hz} Hz` : "—"} />
        </div>
      </div>
    </Card>
  );
}

function MonitorNode({ monitor }: { monitor: MonitorInfo }) {
  const virtual = monitor.virtual;
  const primary = monitor.primary;
  const border = virtual
    ? "border-water-2 border-dashed"
    : primary
      ? "border-water-3"
      : "border-hairline";

  return (
    <div
      className={`flex h-[90px] w-[160px] shrink-0 flex-col justify-between rounded-control border bg-card px-3 py-2 ${border}`}
    >
      <div className="flex items-center gap-1">
        {primary ? (
          <span className="rounded-chip bg-water-1 px-1.5 text-[10px] leading-4 text-water-4">
            主屏
          </span>
        ) : null}
        {virtual ? (
          <span className="rounded-chip bg-sunken px-1.5 text-[10px] leading-4 text-water-3">
            虚拟
          </span>
        ) : null}
      </div>
      <div className="min-w-0">
        <div className="truncate text-[12px] font-medium text-ink">{monitor.name}</div>
        <div className="num truncate font-mono text-[11px] text-muted">
          {resolution(monitor.width, monitor.height)}
          {monitor.hz ? ` · ${monitor.hz} Hz` : ""}
        </div>
      </div>
    </div>
  );
}

function TopologyCard() {
  const { state, act, pending } = useConsole();
  const monitors = state?.display.monitors ?? [];
  const primary = monitors.find((monitor) => monitor.primary) ?? monitors[0];
  const fps = state?.session.active ? state?.session.metrics.fps : null;
  const [error, setError] = useState<string | null>(null);

  const attachVirtual = async () => {
    setError(null);
    const result = await act("display/mode", { mode: "virtual" });
    if (result.error) {
      setError(
        result.error.code === "not_implemented" ? "未接入" : "切换失败",
      );
    }
  };

  return (
    <Card className="col-span-12 xl:col-span-8">
      <CardHead
        title="显示拓扑"
        meta={`显示器 ${monitors.length}`}
        extra={
          <span className="flex items-center gap-2">
            {error ? <span className="text-[11px] text-danger">{error}</span> : null}
            <span className="num text-[10px] text-muted">
              {state ? fmtClock(state.updatedAt) : "—"}
            </span>
          </span>
        }
      />
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3 pt-1">
        {monitors.map((monitor) => (
          <Fragment key={monitor.id}>
            <MonitorNode monitor={monitor} />
            <span className="h-[2px] w-8 shrink-0 bg-line2" aria-hidden />
          </Fragment>
        ))}

        <button
          type="button"
          aria-label="接入虚拟屏"
          title="接入虚拟屏"
          disabled={pending === "display/mode"}
          onClick={() => void attachVirtual()}
          className="flex h-[110px] w-[180px] shrink-0 items-center justify-center rounded-control border border-dashed border-line2 text-muted transition-colors duration-150 hover:border-water-2 hover:text-water-3 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-water-2"
        >
          <Plus className="size-5" strokeWidth={1.6} />
        </button>

        <span className="h-[2px] w-8 shrink-0 bg-line2" aria-hidden />

        <div className="flex h-[110px] w-[160px] shrink-0 flex-col justify-center gap-1 rounded-control border border-hairline bg-subtle px-3">
          <span className="text-[12px] font-medium text-ink">Sunshine</span>
          <span className="num font-mono text-[11px] text-muted">
            {state?.host.port ?? "—"}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 border-t border-hairline/80 px-4 py-3 sm:grid-cols-4">
        <MiniFact
          label="主屏"
          value={
            primary
              ? `${resolution(primary.width, primary.height)}${primary.hz ? `@${primary.hz}` : ""}`
              : "—"
          }
          mono
        />
        <MiniFact label="模式" value={displayModeLabel(state?.display.mode)} />
        <MiniFact label="编码帧率" value={fps ? `${fps} fps` : "—"} />
        <MiniFact
          label="虚拟目标"
          value={monitors.some((monitor) => monitor.virtual) ? "已接入" : "未接入"}
          tone={monitors.some((monitor) => monitor.virtual) ? "busy" : "idle"}
        />
      </div>
    </Card>
  );
}

function MonitorTable() {
  const { state } = useConsole();
  const monitors = state?.display.monitors ?? [];

  return (
    <Card className="col-span-12 flex flex-col xl:col-span-4">
      <CardHead
        title="显示器"
        meta={state ? `${monitors.length}` : undefined}
        extra={
          <span className="num text-[10px] text-muted">
            {state ? fmtClock(state.updatedAt) : "—"}
          </span>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {monitors.length === 0 ? (
          <div className="mx-2 my-3 border-t border-dashed border-line2" />
        ) : (
          <ul className="divide-y divide-hairline/60">
            {monitors.map((monitor) => (
              <li
                key={monitor.id}
                className={`flex items-center gap-2.5 py-2.5 pl-2 ${
                  monitor.virtual
                    ? "border-l-2 border-water-2"
                    : "border-l-2 border-transparent"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-1.5">
                    <span className="truncate text-[13px] font-medium text-ink">
                      {monitor.name}
                    </span>
                    {monitor.primary ? <Tag tone="ok">主屏</Tag> : null}
                    {monitor.virtual ? <Tag tone="busy">虚拟</Tag> : null}
                  </div>
                  <div className="num mt-0.5 truncate font-mono text-[11px] leading-4 text-muted">
                    {resolution(monitor.width, monitor.height)}
                    {monitor.hz ? ` · ${monitor.hz} Hz` : ""}
                  </div>
                </div>
                <StatusDot tone={monitor.virtual ? "busy" : monitor.primary ? "ok" : "idle"} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

export function DisplayPage() {
  return (
    <div className="grid grid-cols-12 gap-3">
      <DriverCard />
      <ModeCard />
      <TopologyCard />
      <MonitorTable />
    </div>
  );
}
