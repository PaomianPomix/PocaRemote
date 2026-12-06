// 设备登记 + 开机自启 UI 验证（dry-run 守护；不写真实状态目录与注册表）。
// 用法：node scripts/settings-ui.mjs <baseUrl> <outDir>
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:47803";
const outDir = process.argv[3] ?? path.join(os.tmpdir(), "poca-console-settings-shots");
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
await mkdir(outDir, { recursive: true });

const steps = [];
const step = async (name, fn) => {
  try {
    steps.push({ name, value: await fn(), ok: true });
  } catch (error) {
    steps.push({ name, error: String(error?.message ?? error), ok: false });
  }
};

await page.goto(`${base}/#/settings`, { waitUntil: "load" });
await page.waitForTimeout(1600);

await step("未登记时显示登记表单且按钮初始禁用", async () => {
  const body = await page.locator("main").innerText();
  const button = page.getByRole("button", { name: "登记", exact: true });
  return {
    hasAccountField: body.includes("账号"),
    hasPasswordField: (await page.locator('input[type="password"]').count()) > 0,
    enrollDisabled: await button.isDisabled(),
    autoStartTag: body.includes("未注册"),
  };
});

await page.screenshot({ path: `${outDir}/settings-unenrolled.png` });

await step("填写并登记 → 显示设备 ID 与已登记", async () => {
  await page.locator('input[type="url"]').fill("https://account.example.com");
  // 设备名固定为示例值：截图会进文档，不能用本机计算机名。
  await page.getByLabel("设备名称").fill("DESKTOP-EXAMPLE");
  await page.locator('input[autocomplete="username"]').fill("console-demo");
  await page.locator('input[type="password"]').fill("demo-password");
  const before = await page.getByRole("button", { name: "登记", exact: true }).isDisabled();
  if (before) throw new Error("填写后按钮仍禁用");
  await page.getByRole("button", { name: "登记", exact: true }).click();
  await page.waitForTimeout(2000);
  const body = await page.locator("main").innerText();
  const state = await (await page.request.get(`${base}/api/state`)).json();
  return {
    enrolled: state.host.enrolled,
    hasDeviceId: body.includes("设备 ID"),
    hasEnrolledTag: body.includes("已登记"),
  };
});

await page.screenshot({ path: `${outDir}/settings-enrolled.png` });

await step("保存设置后自启标签反映注册表事实（dry-run 不注册）", async () => {
  await page.getByRole("switch", { name: "开机自启" }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForTimeout(1500);
  const body = await page.locator("main").innerText();
  const settings = await (await page.request.get(`${base}/api/settings`)).json();
  return { autoStart: settings.autoStart, autoStartActive: settings.autoStartActive, tag: body.includes("已注册") };
});

await step("启动后自动上线开关保存到设置", async () => {
  const toggle = page.getByRole("switch", { name: "启动后自动上线" });
  const before = await toggle.getAttribute("aria-checked");
  await toggle.click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForTimeout(1500);
  const body = await page.locator("main").innerText();
  const settings = await (await page.request.get(`${base}/api/settings`)).json();
  return {
    before,
    autoOnline: settings.autoOnline,
    ariaChecked: await toggle.getAttribute("aria-checked"),
    registryTag: body.includes("已注册") || body.includes("未注册"),
  };
});

await page.screenshot({ path: `${outDir}/settings-auto-online.png` });

await step("音频接管开关保存为 false 并显示保留本机", async () => {
  const toggle = page.getByRole("switch", { name: "音频接管" });
  const before = await toggle.getAttribute("aria-checked");
  await toggle.click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForTimeout(1200);
  const settings = await (await page.request.get(`${base}/api/settings`)).json();
  const body = await page.locator("main").innerText();
  return {
    before,
    audioTakeover: settings.audioTakeover,
    keepHostTag: body.includes("保留本机"),
    hint: body.includes("下次串流生效"),
  };
});

console.log(JSON.stringify({ steps, errors }, null, 2));
await browser.close();
process.exitCode = steps.some((s) => !s.ok) ? 1 : 0;
