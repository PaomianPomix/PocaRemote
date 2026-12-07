import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Check, Lock } from "iconoir-react";
import { useConsole } from "../lib/store";
import type { ConsoleSettings, DriverSourceMode, EnrollResult } from "../lib/types";
import {
  DRIVER_SOURCE_OPTIONS,
  driverMirrorError,
  normalizeDriverMirror,
} from "../lib/driver";
import {
  Button,
  Card,
  CardFoot,
  CardHead,
  Field,
  INPUT_CLASS,
  phaseLabel,
  phaseTone,
  Segmented,
  StatusDot,
  Tag,
  Toggle,
} from "../components/ui";
import { DetailRow } from "../components/PageParts";

interface FormState {
  serverUrl: string;
  deviceName: string;
  port: string;
  consolePort: string;
  binDir: string;
  autoStart: boolean;
  autoOnline: boolean;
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
  autoOnline: false,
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
    if (url.protocol !== "https:" || url.username || url.password || url.search) {
      return URL_ERROR;
    }
    return null;
  } catch {
    return URL_ERROR;
  }
}

function portError(value: string, min: number, max: number): string | null {
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isInteger(parsed) || parsed < min || parsed > max) {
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
        autoOnline: Boolean(settings.autoOnline),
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
  const consoleInvalid = portError(form.consolePort, CONSOLE_PORT_MIN, CONSOLE_PORT_MAX);
  const mirrorInvalid = driverMirrorError(form.driverMirror);
  const mirrorBlocksSave = form.driverSource === "mirror" && mirrorInvalid !== null;
  const invalid = Boolean(urlInvalid || streamInvalid || consoleInvalid || mirrorBlocksSave);
  const actionError = saveError ?? loadError;
  const driverSourceError =
    saveErrorCode === "invalid_driver_source" || saveErrorCode === "invalid_driver_mirror"
      ? saveError
      : null;
  const defaultMirrorUrl = defaultMirror?.url
    ? defaultMirror.url.replace("{url}", "")
    : "https://gh-proxy.com/";
  const sourceLabel =
    form.driverSource === "mirror" ? "镜像" : form.driverSource === "direct" ? "直连" : "自动";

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
      autoOnline: form.autoOnline,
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
  const numberClass = `${inputClass} num`;
  const pathClass = `${inputClass} mono`;

  return (
    <form className="bento" onSubmit={onSubmit} noValidate>
      {/* 账号服务：未登记表单 / 已登记只读身份 */}
      <Card className="c6 rise" tone={enrolled ? "ok" : "idle"}>
        <CardHead
          title="账号服务"
          extra={
            enrolled ? (
              <span className="flex items-center gap-1.5">
                <StatusDot tone="ok" />
                <span className="text-[11px] text-dim">已登记</span>
              </span>
            ) : undefined
          }
        />

        {enrolled ? (
          <div className="flex flex-col">
            <DetailRow label="服务">
              <span className="mono">{enrolled.service ?? form.serverUrl ?? "—"}</span>
            </DetailRow>
            <DetailRow label="设备名">{enrolled.name ?? form.deviceName ?? "—"}</DetailRow>
            <DetailRow label="设备 ID">
              <span className="mono">{enrolled.deviceId}</span>
            </DetailRow>
            <DetailRow label="状态">
              <span className="inline-flex items-center gap-1.5">
                <StatusDot tone={phaseTone(state?.host.phase ?? "idle")} />
                <span className={`text-[12px] ${phaseTone(state?.host.phase ?? "idle") === "idle" ? "text-body" : ""}`}>
                  {phaseLabel(state?.host.phase ?? "idle")}
                </span>
              </span>
            </DetailRow>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
            <div className="flex flex-wrap items-center gap-2">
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

      {/* 串流：端口 / 音频接管 */}
      <Card className="c6 rise d1">
        <CardHead
          title="串流"
          extra={
            <Tag tone={form.audioTakeover ? "busy" : "ok"}>
              {form.audioTakeover ? "接管" : "保留本机"}
            </Tag>
          }
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="串流端口" error={touched.port ? (streamInvalid ?? undefined) : undefined}>
            <input
              className={numberClass}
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
          <div className="flex flex-col justify-end gap-1">
            <div className="switch-row border-t border-hairline pt-2 sm:border-t-0 sm:pt-0">
              <span className="name">音频接管</span>
              <Toggle
                checked={form.audioTakeover}
                onChange={(next) => setField({ audioTakeover: next })}
                label="音频接管"
                disabled={!loaded}
              />
            </div>
            <span className="caption muted">关闭后保留本机扬声器输出 · 下次串流生效</span>
          </div>
        </div>
      </Card>

      {/* 控制台：端口 / 二进制目录 */}
      <Card className="c4 rise d2">
        <CardHead title="控制台" />
        <Field
          label="控制台端口"
          error={touched.consolePort ? (consoleInvalid ?? undefined) : undefined}
        >
          <input
            className={numberClass}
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
        <Field label="二进制目录">
          <input
            className={pathClass}
            type="text"
            value={form.binDir}
            disabled={!loaded}
            spellCheck={false}
            autoComplete="off"
            placeholder="—"
            onChange={(event) => setField({ binDir: event.target.value })}
          />
        </Field>
      </Card>

      {/* 驱动下载源：自动 / 直连 / 镜像 + 镜像前缀校验 */}
      <Card className="c4 rise d3">
        <CardHead
          title="虚拟屏驱动下载源"
          extra={<Tag tone={form.driverSource === "mirror" ? "busy" : "idle"}>{sourceLabel}</Tag>}
        />
        <Segmented<DriverSourceMode>
          stretch
          value={form.driverSource}
          options={DRIVER_SOURCE_OPTIONS}
          disabled={!loaded}
          onChange={(next) => setField({ driverSource: next })}
        />
        {form.driverSource === "mirror" ? (
          <Field
            label="自定义镜像前缀"
            hint="http/https · 可选"
            error={touched.driverMirror ? (mirrorInvalid ?? undefined) : undefined}
          >
            <input
              className={`${inputClass} mono`}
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
        ) : (
          <div className="num mono truncate text-[11px] text-muted">
            {form.driverSource === "direct" ? "GitHub" : "自动选择"}
          </div>
        )}
        {driverSourceError ? <div className="inline-err">{driverSourceError}</div> : null}
      </Card>

      {/* 开机自启 + 保存 */}
      <Card className="c4 rise d4">
        <CardHead
          title="开机自启"
          extra={
            <Tag tone={autoStartActive ? "ok" : "idle"}>
              {autoStartActive ? "已注册" : "未注册"}
            </Tag>
          }
        />
        <div className="switch-row">
          <span className="name">随 Windows 启动</span>
          <Toggle
            checked={form.autoStart}
            onChange={(next) => setField({ autoStart: next })}
            label="开机自启"
            disabled={!loaded}
          />
        </div>
        <div className="switch-row">
          <span className="name">启动后自动上线</span>
          <Toggle
            checked={form.autoOnline}
            onChange={(next) => setField({ autoOnline: next })}
            label="启动后自动上线"
            disabled={!loaded}
          />
        </div>
        <CardFoot>
          <span className="min-w-0 flex-1 truncate">
            {state?.console?.serviceMode ? (
              <Tag tone="ok">受保护服务模式</Tag>
            ) : (
              <Tag tone="idle">普通权限</Tag>
            )}
            {saved ? (
              <>
                {" "}
                <Tag tone="ok">已保存</Tag>
              </>
            ) : actionError ? (
              <span className="text-[11px] text-danger" title={actionError}>
                {actionError}
              </span>
            ) : null}
          </span>
          <Button
            type="submit"
            variant="primary"
            icon={<Check className="size-3.5" strokeWidth={1.6} />}
            loading={saving}
            disabled={!loaded || invalid || saving}
          >
            保存
          </Button>
        </CardFoot>
      </Card>
    </form>
  );
}
