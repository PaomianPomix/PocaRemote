import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Check, Lock } from "iconoir-react";
import { useConsole } from "../lib/store";
import type {
  ConsoleSettings,
  DriverSourceMode,
  EnrollResult,
} from "../lib/types";
import {
  DRIVER_SOURCE_OPTIONS,
  driverMirrorError,
  normalizeDriverMirror,
} from "../lib/driver";
import {
  Button,
  Card,
  CardHead,
  Field,
  INPUT_CLASS,
  Segmented,
  StatusDot,
  Tag,
  Toggle,
  phaseLabel,
  phaseTone,
} from "../components/ui";

interface FormState {
  serverUrl: string;
  deviceName: string;
  port: string;
  consolePort: string;
  binDir: string;
  autoStart: boolean;
  audioTakeover: boolean;
  account: string;
  password: string;
  driverSource: DriverSourceMode;
  driverMirror: string;
}

type FieldKey = "serverUrl" | "port" | "consolePort" | "driverMirror";

const EMPTY_FORM: FormState = {
  serverUrl: "",
  deviceName: "",
  port: "",
  consolePort: "",
  binDir: "",
  autoStart: false,
  audioTakeover: true,
  account: "",
  password: "",
  driverSource: "auto",
  driverMirror: "",
};

const STREAM_PORT_MIN = 1030;
const STREAM_PORT_MAX = 65514;
const CONSOLE_PORT_MIN = 1;
const CONSOLE_PORT_MAX = 65535;
const SAVED_MS = 2000;
const URL_ERROR = "https · 无 query/userinfo";

function urlError(value: string): string | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search
    ) {
      return URL_ERROR;
    }
    return null;
  } catch {
    return URL_ERROR;
  }
}

function portError(value: string, min: number, max: number): string | null {
  const parsed = Number(value);
  if (
    value.trim() === "" ||
    !Number.isInteger(parsed) ||
    parsed < min ||
    parsed > max
  ) {
    return `${min}–${max}`;
  }
  return null;
}

export function SettingsPage() {
  const { demo, demoStore, state, refresh } = useConsole();
  const enrolled = state?.host.enrolled ?? null;
  const defaultMirror = state?.driver?.mirrors?.[0] ?? null;
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [autoStartActive, setAutoStartActive] = useState(false);
  const [enrolling, setEnrolling] = useState(false);
  const [enrollError, setEnrollError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [touched, setTouched] = useState<Record<FieldKey, boolean>>({
    serverUrl: false,
    port: false,
    consolePort: false,
    driverMirror: false,
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveErrorCode, setSaveErrorCode] = useState<string | null>(null);
  const savedTimer = useRef(0);

  useEffect(() => {
    let cancelled = false;

    const apply = (settings: ConsoleSettings) => {
      if (cancelled) return;
      setForm({
        serverUrl: settings.serverUrl ?? "",
        deviceName: settings.deviceName ?? "",
        port: String(settings.port ?? ""),
        consolePort: String(settings.consolePort ?? ""),
        binDir: settings.binDir ?? "",
        autoStart: Boolean(settings.autoStart),
        audioTakeover: settings.audioTakeover !== false,
        account: "",
        password: "",
        driverSource: settings.driverSource ?? "auto",
        driverMirror: settings.driverMirror ?? "",
      });
      setAutoStartActive(Boolean(settings.autoStartActive));
      setLoaded(true);
    };

    if (demo && demoStore) {
      apply(demoStore.getSettings());
      return () => {
        cancelled = true;
      };
    }

    void (async () => {
      try {
        const res = await fetch("/api/settings", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        apply((await res.json()) as ConsoleSettings);
      } catch (error) {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : "未连接");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [demo, demoStore]);

  useEffect(() => () => window.clearTimeout(savedTimer.current), []);

  const urlInvalid = urlError(form.serverUrl);
  const streamInvalid = portError(form.port, STREAM_PORT_MIN, STREAM_PORT_MAX);
  const consoleInvalid = portError(
    form.consolePort,
    CONSOLE_PORT_MIN,
    CONSOLE_PORT_MAX,
  );
  const mirrorInvalid = driverMirrorError(form.driverMirror);
  const mirrorBlocksSave =
    form.driverSource === "mirror" && mirrorInvalid !== null;
  const invalid = Boolean(
    urlInvalid || streamInvalid || consoleInvalid || mirrorBlocksSave,
  );
  const actionError = saveError ?? loadError;
  const driverSourceError =
    saveErrorCode === "invalid_driver_source" ||
    saveErrorCode === "invalid_driver_mirror"
      ? saveError
      : null;
  const defaultMirrorName = defaultMirror?.name ?? "gh-proxy.com";
  const defaultMirrorUrl = defaultMirror?.url
    ? defaultMirror.url.replace("{url}", "")
    : "https://gh-proxy.com/";

  const setField = (patch: Partial<FormState>) =>
    setForm((prev) => ({ ...prev, ...patch }));

  const touch = (key: FieldKey) =>
    setTouched((prev) => (prev[key] ? prev : { ...prev, [key]: true }));

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched({
      serverUrl: true,
      port: true,
      consolePort: true,
      driverMirror: true,
    });
    if (!loaded || invalid || saving) return;

    setSaveError(null);
    setSaveErrorCode(null);
    setSaved(false);
    window.clearTimeout(savedTimer.current);
    setSaving(true);
    const payload: ConsoleSettings = {
      serverUrl: form.serverUrl.trim(),
      deviceName: form.deviceName.trim(),
      port: Number(form.port),
      consolePort: Number(form.consolePort),
      binDir: form.binDir.trim(),
      autoStart: form.autoStart,
      audioTakeover: form.audioTakeover,
      driverSource: form.driverSource,
      driverMirror: normalizeDriverMirror(form.driverMirror),
    };

    try {
      if (demo && demoStore) {
        const result = await demoStore.saveSettings(payload);
        if (result.error) {
          setSaveErrorCode(result.error.code ?? null);
          throw new Error(result.error.message);
        }
      } else {
        const res = await fetch("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: { code?: string; message?: string };
          } | null;
          setSaveErrorCode(body?.error?.code ?? `http_${res.status}`);
          throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
        }
      }
      if (!demo) {
        const res = await fetch("/api/settings", { cache: "no-store" });
        if (res.ok) {
          const next = (await res.json()) as ConsoleSettings;
          setAutoStartActive(Boolean(next.autoStartActive));
        }
      }
      setSaveErrorCode(null);
      setSaved(true);
      window.clearTimeout(savedTimer.current);
      savedTimer.current = window.setTimeout(() => setSaved(false), SAVED_MS);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const canEnroll =
    !demo &&
    !enrolled &&
    loaded &&
    !enrolling &&
    !saving &&
    !urlInvalid &&
    form.account.trim() !== "" &&
    form.password !== "";

  const onEnroll = async () => {
    if (!canEnroll) return;
    setEnrollError(null);
    setEnrolling(true);
    try {
      const res = await fetch("/api/account/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceUrl: form.serverUrl.trim(),
          account: form.account.trim(),
          password: form.password,
          deviceName: form.deviceName.trim() !== "" ? form.deviceName.trim() : undefined,
        }),
      });
      const body = (await res.json().catch(() => null)) as EnrollResult | null;
      if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      setForm((prev) => ({ ...prev, password: "" }));
      refresh();
    } catch (error) {
      setEnrollError(error instanceof Error ? error.message : "登记失败");
    } finally {
      setEnrolling(false);
    }
  };

  const inputClass = `${INPUT_CLASS} disabled:cursor-not-allowed disabled:opacity-60`;

  return (
    <form className="grid grid-cols-12 gap-3" onSubmit={onSubmit} noValidate>
      <Card className="col-span-12">
        <CardHead
          title="账号服务"
          extra={
            enrolled ? (
              <span className="flex items-center gap-1.5">
                <StatusDot tone="ok" />
                <span className="text-[11px] text-dim">已登记</span>
              </span>
            ) : null
          }
        />
        {enrolled ? (
          <div className="grid grid-cols-1 gap-3 px-4 pb-4 sm:grid-cols-6">
            <div className="sm:col-span-3">
              <Field label="服务端地址">
                <input className={inputClass} value={form.serverUrl} disabled placeholder="—" />
              </Field>
            </div>
            <div className="sm:col-span-3">
              <Field label="设备名称">
                <input className={inputClass} value={form.deviceName} disabled placeholder="—" />
              </Field>
            </div>
            <div className="sm:col-span-4">
              <Field label="设备 ID">
                <input
                  className={`${inputClass} num font-mono`}
                  value={enrolled.deviceId}
                  disabled
                  placeholder="—"
                />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <span className="mb-1.5 flex items-baseline justify-between gap-3">
                <span className="text-[12px] font-medium text-body">状态</span>
              </span>
              <div className="flex h-9 items-center gap-2 rounded-control bg-subtle px-3">
                <StatusDot tone={phaseTone(state?.host.phase ?? "idle")} />
                <span className="truncate text-[12px] text-body">
                  {phaseLabel(state?.host.phase ?? "idle")}
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 px-4 pb-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
              <div className="sm:col-span-3">
                <Field
                  label="服务端地址"
                  error={touched.serverUrl ? (urlInvalid ?? undefined) : undefined}
                >
                  <input
                    className={inputClass}
                    type="url"
                    value={form.serverUrl}
                    disabled={!loaded}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="—"
                    onChange={(event) => {
                      setField({ serverUrl: event.target.value });
                      touch("serverUrl");
                    }}
                  />
                </Field>
              </div>
              <div className="sm:col-span-3">
                <Field label="设备名称">
                  <input
                    className={inputClass}
                    type="text"
                    value={form.deviceName}
                    disabled={!loaded}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="—"
                    onChange={(event) => setField({ deviceName: event.target.value })}
                  />
                </Field>
              </div>
              <div className="sm:col-span-3">
                <Field label="账号">
                  <input
                    className={inputClass}
                    type="text"
                    value={form.account}
                    disabled={!loaded}
                    spellCheck={false}
                    autoComplete="username"
                    placeholder="—"
                    onChange={(event) => setField({ account: event.target.value })}
                  />
                </Field>
              </div>
              <div className="sm:col-span-3">
                <Field label="密码">
                  <input
                    className={inputClass}
                    type="password"
                    value={form.password}
                    disabled={!loaded}
                    autoComplete="current-password"
                    placeholder="—"
                    onChange={(event) => setField({ password: event.target.value })}
                  />
                </Field>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                icon={<Lock className="size-3.5" strokeWidth={1.6} />}
                loading={enrolling}
                disabled={!canEnroll}
                onClick={() => void onEnroll()}
              >
                登记
              </Button>
              {enrollError ? (
                <span className="min-w-0 truncate text-[11px] text-danger" title={enrollError}>
                  {enrollError}
                </span>
              ) : null}
            </div>
          </div>
        )}
      </Card>

      <Card className="col-span-12 lg:col-span-4">
        <CardHead title="串流" />
        <div className="px-4 pb-4">
          <Field
            label="串流端口"
            error={touched.port ? (streamInvalid ?? undefined) : undefined}
          >
            <input
              className={inputClass}
              type="number"
              inputMode="numeric"
              min={STREAM_PORT_MIN}
              max={STREAM_PORT_MAX}
              value={form.port}
              disabled={!loaded}
              placeholder="—"
              onChange={(event) => {
                setField({ port: event.target.value });
                touch("port");
              }}
            />
          </Field>

          <div className="mt-3 flex items-center justify-between gap-3 border-t border-hairline pt-3">
            <div className="min-w-0">
              <span className="flex items-center gap-2 text-[12px] font-medium text-body">
                音频接管
                <Tag tone={form.audioTakeover ? "busy" : "ok"}>
                  {form.audioTakeover ? "接管" : "保留本机"}
                </Tag>
              </span>
              <span className="mt-0.5 block text-[11px] leading-4 text-muted">
                关闭后保留本机扬声器输出 · 下次串流生效
              </span>
            </div>
            <Toggle
              checked={form.audioTakeover}
              onChange={(next) => setField({ audioTakeover: next })}
              label="音频接管"
              disabled={!loaded}
            />
          </div>
        </div>
      </Card>

      <Card className="col-span-12 lg:col-span-8">
        <CardHead title="控制台" />
        <div className="flex flex-col gap-3 px-4 pb-4">
          <div className="w-full sm:w-1/3">
            <Field
              label="控制台端口"
              error={
                touched.consolePort ? (consoleInvalid ?? undefined) : undefined
              }
            >
              <input
                className={inputClass}
                type="number"
                inputMode="numeric"
                min={CONSOLE_PORT_MIN}
                max={CONSOLE_PORT_MAX}
                value={form.consolePort}
                disabled={!loaded}
                placeholder="—"
                onChange={(event) => {
                  setField({ consolePort: event.target.value });
                  touch("consolePort");
                }}
              />
            </Field>
          </div>
          <Field label="二进制目录">
            <input
              className={inputClass}
              type="text"
              value={form.binDir}
              disabled={!loaded}
              spellCheck={false}
              autoComplete="off"
              placeholder="—"
              onChange={(event) => setField({ binDir: event.target.value })}
            />
          </Field>
        </div>
      </Card>

      <Card className="col-span-12">
        <CardHead title="虚拟屏驱动下载源" />
        <div className="flex flex-col gap-3 px-4 pb-4">
          <div className="flex flex-wrap items-center gap-3">
            <Segmented<DriverSourceMode>
              value={form.driverSource}
              options={DRIVER_SOURCE_OPTIONS}
              disabled={!loaded}
              onChange={(next) => setField({ driverSource: next })}
            />
            <span className="num min-w-0 truncate text-[11px] text-muted">
              {form.driverSource === "mirror"
                ? form.driverMirror.trim() || `默认 ${defaultMirrorName}`
                : form.driverSource === "direct"
                  ? "GitHub"
                  : "自动选择"}
            </span>
          </div>
          {form.driverSource === "mirror" ? (
            <div className="w-full sm:w-1/2">
              <Field
                label="自定义镜像前缀"
                hint="http/https · 可选"
                error={
                  touched.driverMirror ? (mirrorInvalid ?? undefined) : undefined
                }
              >
                <input
                  className={inputClass}
                  type="url"
                  value={form.driverMirror}
                  disabled={!loaded}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={defaultMirrorUrl}
                  onChange={(event) => {
                    setField({ driverMirror: event.target.value });
                    touch("driverMirror");
                  }}
                />
              </Field>
            </div>
          ) : null}
          {driverSourceError ? (
            <span className="text-[11px] text-danger">{driverSourceError}</span>
          ) : null}
        </div>
      </Card>

      <Card className="col-span-12">
        <CardHead title="启动" />
        <div className="flex items-center justify-between gap-3 px-4 pb-4">
          <span className="flex items-center gap-2 text-[12px] font-medium text-body">
            开机自启
            <Tag tone={autoStartActive ? "ok" : "idle"}>
              {autoStartActive ? "已注册" : "未注册"}
            </Tag>
          </span>
          <Toggle
            checked={form.autoStart}
            onChange={(next) => setField({ autoStart: next })}
            label="开机自启"
            disabled={!loaded}
          />
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-hairline px-4 py-3">
          <div className="min-w-0">
            {saved ? (
              <Tag tone="ok">已保存</Tag>
            ) : actionError ? (
              <span
                className="block truncate text-[11px] text-danger"
                title={actionError}
              >
                {actionError}
              </span>
            ) : null}
          </div>
          <Button
            type="submit"
            variant="primary"
            icon={<Check className="size-3.5" strokeWidth={1.6} />}
            loading={saving}
            disabled={!loaded || invalid || saving}
          >
            保存
          </Button>
        </div>
      </Card>
    </form>
  );
}
