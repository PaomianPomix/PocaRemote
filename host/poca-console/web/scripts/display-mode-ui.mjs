// 显示模式 UI 流程验证 + 截图（真实 daemon，不带 ?demo）。
// 用法：node scripts/display-mode-ui.mjs <baseUrl> <outDir>
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:47801";
const outDir = process.argv[3] ?? path.join(os.tmpdir(), "poca-console-display-shots");
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
await mkdir(outDir, { recursive: true });

const api = async (path) => (await page.request.get(`${base}${path}`)).json();
const state = async () => api("/api/state");
const steps = [];
const step = async (name, fn) => {
  try {
    steps.push({ name, value: await fn(), ok: true });
  } catch (error) {
    steps.push({ name, error: String(error?.message ?? error), ok: false });
  }
};

await page.goto(`${base}/#/display`, { waitUntil: "load" });
await page.waitForTimeout(1500);

await step("离线时选择虚拟模式 → 待启动", async () => {
  const s0 = await state();
  if (s0.host.phase !== "idle") throw new Error(`expected idle, got ${s0.host.phase}`);
  await page.getByRole("button", { name: "虚拟", exact: true }).click();
  await page.waitForTimeout(1200);
  const s1 = await state();
  const body = await page.locator("main").innerText();
  return { mode: s1.display.mode, monitors: s1.display.monitors.length, pendingTag: body.includes("待启动") };
});

await page.screenshot({ path: `${outDir}/display-pending-virtual.png` });

await step("以上线按钮启动 → 虚拟模式生效", async () => {
  await page.locator("header button", { hasText: /^上线$/ }).first().click();
  await page.waitForTimeout(2600);
  const s = await state();
  const body = await page.locator("main").innerText();
  return {
    phase: s.host.phase,
    mode: s.display.mode,
    virtualMonitors: s.display.monitors.filter((m) => m.virtual).length,
    pendingTag: body.includes("待启动"),
  };
});

await page.screenshot({ path: `${outDir}/display-online-virtual.png` });

await step("在线切换隐私 → 内联确认 → 生效", async () => {
  await page.getByRole("button", { name: "隐私", exact: true }).click();
  await page.waitForTimeout(400);
  const confirmText = await page.locator("main").innerText();
  const hasConfirm = confirmText.includes("物理屏停止输出");
  if (!hasConfirm) throw new Error("未出现隐私确认条");
  await page.getByRole("button", { name: "确认", exact: true }).click();
  await page.waitForTimeout(1600);
  const s = await state();
  return { mode: s.display.mode };
});

await page.screenshot({ path: `${outDir}/display-online-privacy.png` });

await step("清理：切回物理并下线", async () => {
  await page.getByRole("button", { name: "物理", exact: true }).click();
  await page.waitForTimeout(700);
  const confirm = page.getByRole("button", { name: "确认", exact: true });
  if (await confirm.count()) {
    await confirm.first().click();
    await page.waitForTimeout(700);
  }
  await page.locator("header button", { hasText: /^(下线|确认下线)$/ }).first().click();
  await page.waitForTimeout(300);
  const confirmStop = page.locator("header button", { hasText: /^确认下线$/ });
  if (await confirmStop.count()) await confirmStop.first().click();
  await page.waitForTimeout(2200);
  const s = await state();
  return { phase: s.host.phase, mode: s.display.mode };
});

console.log(JSON.stringify({ steps, errors }, null, 2));
await browser.close();
process.exitCode = steps.some((s) => !s.ok) ? 1 : 0;
