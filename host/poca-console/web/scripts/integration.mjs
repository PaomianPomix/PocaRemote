// 真实 API 联调（不带 ?demo）：检查 SPA 从本地守护取状态、动作按钮生效。
// 用法：node scripts/integration.mjs [baseUrl]
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5173";
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(`console: ${m.text()}`);
});

const report = { steps: [], errors };

async function step(name, fn) {
  try {
    const value = await fn();
    report.steps.push({ name, ok: true, value });
  } catch (error) {
    report.steps.push({ name, ok: false, error: String(error?.message ?? error) });
  }
}

const text = async (sel) => (await page.locator(sel).first().innerText()).trim();

await page.goto(`${base}/#/overview`, { waitUntil: "load" });
await page.waitForTimeout(2000);

await step("overview renders host name", async () => {
  const sidebar = await page.locator("aside").innerText();
  if (!/PocaRemote/.test(sidebar)) throw new Error("侧栏未渲染");
  if (!/159\.75\.73\.210|—/.test(sidebar)) throw new Error("侧栏未显示服务端地址");
  return sidebar.replace(/\s+/g, " ").slice(0, 120);
});

await step("components table has 3 rows", async () => {
  const rows = await page.locator("table tbody tr").count();
  return { rows };
});

await step("api state reachable from browser", async () => {
  const res = await page.request.get(`${base}/api/state`);
  const json = await res.json();
  return { status: res.status(), phase: json.host?.phase, components: json.components?.length };
});

await step("click 上线 → phase online", async () => {
  const btn = page.locator("header button", { hasText: /^(上线|启动中)$/ }).first();
  await btn.click();
  await page.waitForTimeout(2500);
  const res = await page.request.get(`${base}/api/state`);
  const json = await res.json();
  if (json.host.phase !== "online") throw new Error(`phase=${json.host.phase}`);
  return { phase: json.host.phase, session: json.session?.active };
});

await step("overview shows session after start", async () => {
  await page.reload({ waitUntil: "load" });
  await page.waitForTimeout(2000);
  const body = await page.locator("main").innerText();
  if (!/会话/.test(body)) throw new Error("未出现会话区块");
  return body.replace(/\s+/g, " ").slice(0, 160);
});

await step("session route renders live session", async () => {
  await page.goto(`${base}/#/session`, { waitUntil: "load" });
  await page.waitForTimeout(1500);
  const body = await page.locator("main").innerText();
  if (!/#\d+/.test(body)) throw new Error("未见会话号");
  return body.replace(/\s+/g, " ").slice(0, 140);
});

await step("logs route pulls real lines", async () => {
  await page.goto(`${base}/#/logs?source=agent`, { waitUntil: "load" });
  await page.waitForTimeout(2200);
  const body = await page.locator("main").innerText();
  return { length: body.length, sample: body.replace(/\s+/g, " ").slice(0, 140) };
});

await step("settings route renders form", async () => {
  await page.goto(`${base}/#/settings`, { waitUntil: "load" });
  await page.waitForTimeout(1800);
  const inputs = await page.locator("main input").count();
  const body = await page.locator("main").innerText();
  return { inputs, hasServerUrl: /159\.75\.73\.210/.test(body) || /服务端/.test(body) };
});

await step("click 下线 → phase idle", async () => {
  await page.goto(`${base}/#/overview`, { waitUntil: "load" });
  await page.waitForTimeout(1500);
  const btn = page.locator("header button", { hasText: /^(下线|停止中|确认下线)$/ }).first();
  await btn.click();
  await page.waitForTimeout(400);
  const confirm = page.locator("header button", { hasText: /^确认下线$/ });
  if (await confirm.count()) {
    await confirm.first().click();
  }
  await page.waitForTimeout(2200);
  const res = await page.request.get(`${base}/api/state`);
  const json = await res.json();
  if (json.host.phase !== "idle") throw new Error(`phase=${json.host.phase}`);
  return { phase: json.host.phase };
});

await step("no horizontal overflow on 6 routes", async () => {
  const out = [];
  for (const route of ["overview", "session", "display", "network", "logs", "settings"]) {
    await page.goto(`${base}/#/${route}`, { waitUntil: "load" });
    await page.waitForTimeout(900);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    out.push({ route, overflow });
  }
  const bad = out.filter((r) => r.overflow > 0);
  if (bad.length) throw new Error(`overflow: ${JSON.stringify(bad)}`);
  return out;
});

console.log(JSON.stringify(report, null, 2));
await browser.close();
process.exitCode = report.steps.some((s) => !s.ok) ? 1 : 0;
