import { useState } from "react";
import { Download, Refresh } from "iconoir-react";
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
  CardFoot,
  CardHead,
  Segmented,
  StatusDot,
  Tag,
  TONE,
} from "../components/ui";
import { EmptyRow, Fact, MiniFact } from "../components/PageParts";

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

/* ---------------- 虚拟屏驱动管理（c8 r2） ---------------- */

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
  const sourceOptions = DRIVER_SOURCE_OPTIONS;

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
    <Card className="c8 r2 rise" tone={driver ? statusTone : "idle"}>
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
              icon={<Refresh className="size-3.5" {...ICON} />}
              onClick={() => void run("guard/probe")}
            >
              探测
            </Button>
          </>
        }
      />

      <div className="flex min-w-0 items-center gap-2">
        <StatusDot tone={statusTone} pulse={operationActive} />
        <span className={`heading ${statusTone === "idle" ? "text-ink" : TONE[statusTone].text}`}>
          {status}
        </span>
        {driver?.installed && driver.updateAvailable ? <Tag tone="warn">有新版本</Tag> : null}
        {showInstall ? <Tag tone="busy">待安装</Tag> : null}
        <span className="num mono ml-auto min-w-0 truncate caption muted">
          {driver?.device?.instanceId ?? (driver ? "无设备" : "—")}
        </span>
      </div>

      <div
        className="probe"
        title={driver?.readyDetail ?? driver?.detail ?? undefined}
      >
        {driver?.readyDetail ?? driver?.detail ?? "—"}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MiniFact
          label="驱动版本"
          mono
          value={driverInstalledVersionLabel(
            driver?.installedVersion ?? (driver?.installed ? driver.version : null),
          )}
        />
        <MiniFact
          label="可用版本"
          mono
          tone={driver?.installed && driver.updateAvailable ? "warn" : undefined}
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

      <div className="meta-strip" style={{ gap: 16 }}>
        <Fact label="设备" value={driver?.device?.description ?? "—"} />
        <Fact label="提供者" value={driver?.device?.provider ?? "—"} mono />
        <Fact
          label="问题码"
          mono
          value={driver?.device?.problemCode ?? "—"}
          tone={driver?.device?.problemCode != null ? "danger" : "idle"}
        />
        <Fact label="安装工具" value={driver?.nefcon?.version ?? "—"} mono />
      </div>

      <div className="meta-strip" style={{ gap: 16 }}>
        <Fact label="架构" value={driver?.package?.arch ?? "—"} mono />
        <Fact label="来源" value={driver?.package?.source ?? "—"} mono />
        <Fact
          label="校验"
          value={driver?.package ? (driver.package.verified ? "通过" : "未校验") : "—"}
          tone={driver?.package ? (driver.package.verified ? "ok" : "warn") : "idle"}
        />
        <Fact label="下载" value={fmtClock(driver?.package?.downloadedAt)} />
      </div>

      {driver?.otherVirtualAdapters?.length ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Tag tone="warn">其他虚拟适配器</Tag>
          {driver.otherVirtualAdapters.map((adapter, index) => (
            <Tag
              key={`${adapter.instanceId ?? adapter.description ?? "adapter"}-${index}`}
              className="max-w-[240px] overflow-hidden"
            >
              <span className="truncate">
                {adapter.description ?? adapter.provider ?? adapter.instanceId ?? "—"}
              </span>
            </Tag>
          ))}
        </div>
      ) : null}

      {driver ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="shrink-0 text-[12px] text-dim">下载源</span>
          <Segmented<DriverSourceMode>
            value={sourceMode}
            options={sourceOptions}
            disabled={locked}
            onChange={(mode) => void saveSource(mode)}
          />
          {sourceMode === "mirror" ? (
            <>
              <span className="num min-w-0 truncate text-[11px] text-body">
                {driverMirrorName(driver) ?? "镜像"}
              </span>
              {driver.source?.customMirror ? <Tag tone="busy">自定义</Tag> : null}
            </>
          ) : null}
          {sourceSaving ? <span className="text-[11px] text-muted">保存中</span> : null}
          {sourceError ? (
            <span className="min-w-0 truncate text-[11px] text-danger" title={sourceError}>
              {sourceError}
            </span>
          ) : null}
        </div>
      ) : null}

      {operationActive ? (
        <div className="flex flex-col gap-1.5">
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
              <span className="num ml-auto text-[11px] text-dim">{progress}%</span>
            ) : null}
          </div>
          <div
            className={`bar ${progress == null || operation?.phase === "waiting-elevation" ? "indeterminate" : ""}`}
            role="progressbar"
            aria-label="驱动操作进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress ?? undefined}
          >
            <i style={progress == null ? undefined : { width: `${progress}%` }} />
          </div>
          {operation?.message ? (
            <div className="truncate text-[11px] text-muted" title={operation.message}>
              {operation.message}
            </div>
          ) : null}
        </div>
      ) : null}

      {operation?.phase === "failed" ? (
        <div className="inline-err">
          <span className="min-w-0 flex-1 truncate" title={operation.error?.message ?? undefined}>
            {operation.error?.message ?? "操作失败"}
          </span>
          {operation.kind ? (
            <Button size="sm" variant="secondary" disabled={pendingAny} onClick={retry}>
              重试
            </Button>
          ) : null}
        </div>
      ) : null}
      {operation?.phase === "cancelled" ? (
        <div className="text-[11px] text-warn">已取消</div>
      ) : null}
      {operation?.phase === "succeeded" ? (
        <div className="text-[11px] text-ok">
          已完成{operation.finishedAt ? ` · ${fmtClock(operation.finishedAt)}` : ""}
        </div>
      ) : null}

      {confirm === "install" ? (
        <div className="confirm">
          <span className="msg">会请求管理员授权；未受信任时导入驱动签名证书</span>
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
        <div className="confirm">
          <span className="msg">虚拟显示器会从桌面移除</span>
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

      {error ? <div className="inline-err">{error}</div> : null}

      <CardFoot>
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
        <span className="num mono ml-auto min-w-0 truncate text-[10px] text-muted">
          {driver ? `${driver.project} · ${driver.license}` : "—"}
        </span>
      </CardFoot>
    </Card>
  );
}

/* ---------------- 显示模式（c4） ---------------- */

function ModeCard() {
  const { state, act, pending } = useConsole();
  const display = state?.display;
  const mode = display?.mode ?? "physical";
  const online = state?.host.phase === "online";
  const primary = display?.monitors.find((monitor) => monitor.primary) ?? display?.monitors[0];
  const [confirmMode, setConfirmMode] = useState<DisplayMode | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 离线：选择写入「下次上线」的模式；在线：虚拟/隐私由 Sunshine 启动参数决定，切换会短暂断流。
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
    <Card className="c4 rise d1" tone={mode === "physical" ? "idle" : mode === "privacy" ? "warn" : "busy"}>
      <CardHead
        title="显示模式"
        meta={`显示器 ${display?.monitors.length ?? 0}`}
        extra={
          <>
            {!online && mode !== "physical" ? <Tag tone="busy">待启动</Tag> : null}
            <Tag tone={mode === "physical" ? "idle" : mode === "privacy" ? "warn" : "busy"}>
              {displayModeLabel(mode)}
            </Tag>
          </>
        }
      />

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
        <div className="confirm">
          <span className="msg">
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

      {error ? <div className="inline-err">{error}</div> : null}

      <div className="spec-grid mt-auto">
        <MiniFact
          label="分辨率"
          mono
          value={resolution(primary?.width ?? null, primary?.height ?? null)}
        />
        <MiniFact label="刷新率" value={primary?.hz ? `${primary.hz} Hz` : "—"} />
      </div>
    </Card>
  );
}

/* ---------------- 拓扑：监视器 → Sunshine，虚拟槽位（c4） ---------------- */

function MonitorNode({ monitor, active }: { monitor: MonitorInfo; active: boolean }) {
  return (
    <div
      className="mon"
      data-active={active ? "true" : undefined}
      data-slot={monitor.virtual ? "virtual" : "physical"}
    >
      <div className="screen" />
      <span className="name" title={monitor.name}>
        {monitor.name}
      </span>
      <span className="spec num">
        {resolution(monitor.width, monitor.height)}
        {monitor.hz ? ` · ${monitor.hz}` : ""}
      </span>
    </div>
  );
}

function TopologyCard() {
  const { state, act, pending } = useConsole();
  const display = state?.display;
  const monitors = display?.monitors ?? [];
  const mode = display?.mode ?? "physical";
  const online = state?.host.phase === "online";
  const [error, setError] = useState<string | null>(null);

  const attachVirtual = async () => {
    setError(null);
    const result = await act("display/mode", { mode: "virtual" });
    if (result.error) {
      setError(result.error.code === "not_implemented" ? "未接入" : "切换失败");
    }
  };

  return (
    <Card className="c4 rise d2" tone={monitors.some((monitor) => monitor.virtual) ? "busy" : "idle"}>
      <CardHead
        title="拓扑"
        meta={`显示器 ${monitors.length}`}
        extra={
          <>
            {error ? <span className="text-[11px] text-danger">{error}</span> : null}
            <span className="num caption muted">{state ? fmtClock(state.updatedAt) : "—"}</span>
          </>
        }
      />

      <div className="monitors">
        {monitors.map((monitor) => (
          <MonitorNode
            key={monitor.id}
            monitor={monitor}
            active={monitor.primary || (monitor.virtual && mode === "virtual")}
          />
        ))}

        <button
          type="button"
          aria-label="接入虚拟屏"
          title="接入虚拟屏"
          disabled={pending === "display/mode" || mode === "virtual"}
          onClick={() => void attachVirtual()}
          className="mon text-left"
          data-slot="virtual"
          data-active={mode === "virtual" ? "true" : undefined}
        >
          <span className="screen block" />
          <span className="name">虚拟槽位</span>
          <span className="spec num">{mode === "virtual" ? "已接入" : "待接入"}</span>
        </button>
      </div>

      <div className="topo">
        <span className="tiny muted">→</span>
        <div className={`node ${online ? "on" : ""}`}>
          <span className="n">Sunshine</span>
          <span className="s num">
            {state?.host.port ?? "—"} · {online ? "在线" : "离线"}
          </span>
        </div>
      </div>
    </Card>
  );
}

/* ---------------- 显示器表（c12） ---------------- */

function MonitorTable() {
  const { state } = useConsole();
  const monitors = state?.display.monitors ?? [];
  const primary = monitors.find((monitor) => monitor.primary) ?? monitors[0];
  const mode = state?.display.mode ?? "physical";
  const virtualActive = monitors.some((monitor) => monitor.virtual);
  const fps = state?.session.active ? state?.session.metrics.fps : null;

  return (
    <Card className="c12 rise d3">
      <CardHead
        title="显示器"
        meta={state ? <span className="num">{monitors.length}</span> : undefined}
        extra={
          <span className="num caption muted">{state ? fmtClock(state.updatedAt) : "—"}</span>
        }
      />

      <table className="tbl">
        <thead>
          <tr>
            <th>名称</th>
            <th>类型</th>
            <th>分辨率</th>
            <th>刷新率</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          {monitors.length === 0 ? (
            <EmptyRow colSpan={5} />
          ) : (
            monitors.map((monitor) => {
              const tone = monitor.virtual ? "busy" : monitor.primary ? "ok" : "idle";
              return (
                <tr key={monitor.id} data-tone={tone}>
                  <td>
                    <span className="rowdot">
                      <StatusDot tone={tone} pulse={monitor.primary} />
                      <span className="lead truncate" title={monitor.name}>
                        {monitor.name}
                      </span>
                    </span>
                  </td>
                  <td className="text-body">{monitor.virtual ? "虚拟" : "物理"}</td>
                  <td className="mono num">{resolution(monitor.width, monitor.height)}</td>
                  <td className="mono num">{monitor.hz ? `${monitor.hz} Hz` : "—"}</td>
                  <td>
                    <Tag tone={tone}>
                      {monitor.primary ? "主屏" : monitor.virtual ? "虚拟" : "副屏"}
                    </Tag>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>

      <div className="meta-strip" style={{ gap: 16 }}>
        <Fact
          label="主屏"
          mono
          value={
            primary
              ? `${resolution(primary.width, primary.height)}${primary.hz ? `@${primary.hz}` : ""}`
              : "—"
          }
        />
        <Fact label="模式" value={displayModeLabel(mode)} />
        <Fact label="编码帧率" value={fps ? `${fps} fps` : "—"} />
        <Fact
          label="虚拟目标"
          value={virtualActive ? "已接入" : "未接入"}
          tone={virtualActive ? "busy" : "idle"}
        />
      </div>
    </Card>
  );
}

export function DisplayPage() {
  return (
    <div className="bento">
      <DriverCard />
      <ModeCard />
      <TopologyCard />
      <MonitorTable />
    </div>
  );
}
