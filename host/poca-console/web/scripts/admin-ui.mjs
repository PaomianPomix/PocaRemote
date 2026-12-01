// 服务管理页 UI 走查（演示数据，不连接真实服务端）：
// 断言登录卡、六个页签、设备 pending 与能力三态的结构，并输出截图供视觉评审。
// 用法：node scripts/admin-ui.mjs <baseUrl> <outDir>（outDir 缺省为系统临时目录，避免污染仓库）
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:47931";
const outDir = process.argv[3] ?? path.join(os.tmpdir(), "poca-console-admin-shots");

const browser = await chromium.launch(
  process.env.SHOT_BROWSER === "chromium" ? {} : { channel: process.env.SHOT_BROWSER ?? "msedge" },
);
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  locale: "zh-CN",
});

const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

await mkdir(outDir, { recursive: true });

/* 1) 登录卡 */
await page.goto(`${base}/?demo=idle&admin=login#/admin`, { waitUntil: "load" });
await page.waitForTimeout(1200);
let text = await page.locator("main").innerText();
check("登录卡出现", text.includes("管理员登录"));
check(
  "登录卡含服务端/账号/密码输入",
  (await page.locator('input[autocomplete="url"]').count()) === 1 &&
    (await page.locator('input[autocomplete="username"]').count()) === 1 &&
    (await page.locator('input[autocomplete="current-password"]').count()) === 1,
);
await page.screenshot({ path: `${outDir}/01-login.png` });

/* 2) 登录 → 六个页签 + 用户表 */
await page.fill('input[autocomplete="url"]', "https://account.example.com");
await page.fill('input[autocomplete="username"]', "demo-admin");
await page.fill('input[autocomplete="current-password"]', "demo-pass");
await page.getByRole("button", { name: "登录", exact: true }).click();
await page.waitForTimeout(900);
text = await page.locator("main").innerText();
for (const tab of ["用户", "设备", "分组", "能力权限", "审计", "活跃会话"]) {
  check(`页签可见：${tab}`, text.includes(tab));
}
check("用户表含 demo-admin 与角色标签", text.includes("demo-admin") && text.includes("管理员"));
check("密码框登录后清空", (await page.locator('input[autocomplete="current-password"]').count()) === 0);
await page.screenshot({ path: `${outDir}/02-users.png` });

/* 3) 设备页签 + 待审批筛选 */
await page.getByRole("button", { name: "设备", exact: true }).click();
await page.waitForTimeout(600);
text = await page.locator("main").innerText();
check("设备表含已授权设备", text.includes("DESKTOP-EXAMPLE") && text.includes("已授权"));
check("设备表含待审批状态", text.includes("待审批"));
await page.getByRole("button", { name: "待审批", exact: true }).click();
await page.waitForTimeout(400);
text = await page.locator("main").innerText();
check("待审批筛选只剩未审批设备", text.includes("LAPTOP-ZW") && !text.includes("DESKTOP-EXAMPLE"));
await page.screenshot({ path: `${outDir}/03-devices-pending.png` });

/* 4) 分组 */
await page.getByRole("button", { name: "分组", exact: true }).click();
await page.waitForTimeout(500);
text = await page.locator("main").innerText();
check("分组表含开发组/运维组与成员数", text.includes("开发组") && text.includes("运维组") && text.includes("人"));
await page.screenshot({ path: `${outDir}/04-groups.png` });

/* 5) 能力权限：分类分组 + 三态 + 清除覆盖 */
await page.getByRole("button", { name: "能力权限", exact: true }).click();
await page.waitForTimeout(700);
text = await page.locator("main").innerText();
for (const category of ["采集", "输入", "数据", "电源", "资源"]) {
  check(`能力分类可见：${category}`, text.includes(category));
}
check("默认/允许/拒绝三态按钮可见", text.includes("默认") && text.includes("允许") && text.includes("拒绝"));
check("18 项能力计数", text.includes("18 项"));
await page.selectOption('select[aria-label="管理对象"]', { label: "zhang.wei" });
await page.waitForTimeout(600);
const clearCount = await page.getByRole("button", { name: "清除覆盖" }).count();
check("有覆盖时可清除覆盖", clearCount >= 1, `清除覆盖按钮 ${clearCount} 个`);
await page.screenshot({ path: `${outDir}/05-capabilities.png` });

/* 6) 审计：分页 + 筛选 */
await page.getByRole("button", { name: "审计", exact: true }).click();
await page.waitForTimeout(700);
text = await page.locator("main").innerText();
check("审计分页文案", /第 1 \/ \d+ 页/.test(text));
check("审计动作列可见", text.includes("login") || text.includes("user.create"));
await page.fill('input[placeholder="筛选动作（如 user.）"]', "user.");
await page.waitForTimeout(300);
text = await page.locator("main").innerText();
check("审计筛选生效", !text.includes("device.approve"));
await page.screenshot({ path: `${outDir}/06-audit.png` });

/* 7) 活跃会话 */
await page.getByRole("button", { name: "活跃会话", exact: true }).click();
await page.waitForTimeout(600);
text = await page.locator("main").innerText();
check("活跃会话表含用户与能力范围", text.includes("zhang.wei") && text.includes("允许"));
await page.screenshot({ path: `${outDir}/07-sessions.png` });

const failed = checks.filter((item) => !item.ok);
await browser.close();
console.log(`\n通过 ${checks.length - failed.length} / ${checks.length}`);
if (errors.length) {
  console.error(`页面错误：\n${errors.join("\n")}`);
}
if (failed.length || errors.length) process.exit(1);
