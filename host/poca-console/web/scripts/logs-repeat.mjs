// 校验日志面板的重复行折叠：用固定 /api/logs 响应驱动，不依赖真实日志内容。
// 覆盖：折叠开关默认开、×N 徽标、关掉折叠后逐行还原。
// 用法：node scripts/logs-repeat.mjs [baseUrl]
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:47800";
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
});

const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error}`));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(`console: ${message.text()}`);
});

const REPEATS = 120;
const REPEATED_TEXT =
  "Error: Couldn't receive data from udp socket (10061): 由于目标计算机积极拒绝，无法连接。";
const lines = [
  {
    ts: "2026-11-24T16:00:00+08:00",
    level: "info",
    text: "Info: New streaming session started [active sessions: 1]",
  },
  ...Array.from({ length: REPEATS }, (_, index) => ({
    ts: `2026-11-24T16:00:${String(index % 60).padStart(2, "0")}+08:00`,
    level: "error",
    text: REPEATED_TEXT,
  })),
  {
    ts: "2026-11-24T16:00:59+08:00",
    level: "info",
    text: "Info: CLIENT DISCONNECTED",
  },
];

const report = { steps: [], errors };
async function step(name, fn) {
  try {
    const value = await fn();
    report.steps.push({ name, ok: true, value });
  } catch (error) {
    report.steps.push({ name, ok: false, error: String(error?.message ?? error) });
  }
}

await page.route("**/api/logs**", (route) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ source: "sunshine", lines }),
  }),
);

await page.goto(`${base}/#/logs?source=sunshine`, { waitUntil: "load" });
await page
  .waitForFunction(() => document.querySelectorAll("[data-log-row]").length > 0, null, {
    timeout: 15000,
  })
  .catch(() => {});

await step("折叠默认开启：重复行只占一行并显示 ×N", async () => {
  const rows = await page.locator("[data-log-row]").count();
  const badges = await page.locator("[data-log-repeat]").evaluateAll((nodes) =>
    nodes.map((node) => ({
      count: node.getAttribute("data-log-repeat"),
      text: node.textContent?.trim(),
    })),
  );
  if (rows !== 3) throw new Error(`期望 3 行（首行 + 折叠组 + 末行），实际 ${rows}`);
  if (badges.length !== 1) throw new Error(`期望 1 个重复徽标，实际 ${badges.length}`);
  if (badges[0].count !== String(REPEATS)) throw new Error(`徽标计数 ${badges[0].count}`);
  if (badges[0].text !== `×${REPEATS}`) throw new Error(`徽标文本 ${badges[0].text}`);
  return { rows, badge: badges[0].text };
});

await step("折叠组保留最新的时间戳", async () => {
  const stamps = await page.locator("[data-log-row]").evaluateAll((nodes) =>
    nodes.map((node) => node.children[0]?.textContent?.trim() ?? ""),
  );
  if (stamps.length !== 3) throw new Error(`行数 ${stamps.length}`);
  return { stamps };
});

await step("关闭折叠开关后逐行还原", async () => {
  await page.getByRole("switch", { name: "折叠重复" }).click();
  await page
    .waitForFunction(
      (expected) => document.querySelectorAll("[data-log-row]").length === expected,
      lines.length,
      { timeout: 5000 },
    )
    .catch(() => {});
  const rows = await page.locator("[data-log-row]").count();
  const badges = await page.locator("[data-log-repeat]").count();
  if (rows !== lines.length) throw new Error(`期望 ${lines.length} 行，实际 ${rows}`);
  if (badges !== 0) throw new Error(`仍有 ${badges} 个重复徽标`);
  return { rows, badges };
});

await step("再次开启折叠后恢复 ×N", async () => {
  await page.getByRole("switch", { name: "折叠重复" }).click();
  await page
    .waitForFunction(() => document.querySelectorAll("[data-log-repeat]").length === 1, null, {
      timeout: 5000,
    })
    .catch(() => {});
  const rows = await page.locator("[data-log-row]").count();
  const badge = await page.locator("[data-log-repeat]").first().textContent();
  if (rows !== 3) throw new Error(`期望 3 行，实际 ${rows}`);
  if (badge?.trim() !== `×${REPEATS}`) throw new Error(`徽标 ${badge}`);
  return { rows, badge: badge?.trim() };
});

console.log(JSON.stringify(report, null, 2));
await browser.close();

const failed = report.steps.filter((item) => !item.ok);
if (failed.length || errors.length) process.exitCode = 1;
