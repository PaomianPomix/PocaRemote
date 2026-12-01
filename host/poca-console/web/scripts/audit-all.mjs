// 全路由界面审计：6 路由 × 2 视口，输出 overflow / 高度 / 卡片数 / 圆角桶 / 字号桶。
// 同时检查两条「UI 即功能」硬规则（见 docs/host-console-design.md）：
//   1. 不许胶囊/大圆角矩形：只允许圆点、开关轨道、≤10px 的控件与卡片圆角；
//   2. 不许解释型文案：正文里出现「数据来自 / 当前页面 / 本页 / 说明」等一律报红。
// 用法：node scripts/audit-all.mjs [baseUrl]
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5173";
// 服务管理页要先用演示账号登录，才能看到登录卡之后的部分。
async function demoAdminLogin(page) {
  await page.waitForTimeout(400);
  await page.fill('input[autocomplete="url"]', "https://account.example.com");
  await page.fill('input[autocomplete="username"]', "demo-admin");
  await page.fill('input[autocomplete="current-password"]', "demo-pass");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.waitForTimeout(900);
}

const routes = [
  ["overview", "?demo=session#/overview"],
  ["session", "?demo=session#/session"],
  ["display", "?demo=session#/display"],
  ["network", "?demo=session#/network"],
  ["logs", "?demo=session#/logs?source=agent"],
  ["settings", "?demo=idle#/settings"],
  ["admin", "?demo=idle&admin=login#/admin", demoAdminLogin],
  ["caps", "?demo=idle&admin=login&view=caps#/admin", async (page) => {
    await demoAdminLogin(page);
    await page.getByRole("button", { name: "能力权限", exact: true }).click();
    await page.waitForTimeout(700);
  }],
];
const viewports = [
  { label: "1440x900", width: 1440, height: 900 },
  { label: "1280x800", width: 1280, height: 800 },
];

// 解释型文案的特征词：出现即视为狗皮膏药（只匹配可见正文，不匹配 title/aria）。
const BANNED_COPY = [
  "数据来自",
  "数据来源",
  "来自后端",
  "来自日志",
  "当前页面",
  "本页面",
  "本页",
  "这个页面",
  "本面板",
  "此面板",
  "面板用于",
  "用于展示",
  "说明一下",
  "如需了解",
  "请注意",
  "您可以",
  "支持通过",
];

const browser = await chromium.launch({ channel: "msedge" });
const rows = [];
const allErrors = [];

for (const vp of viewports) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, locale: "zh-CN" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(`${String(e)}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  for (const [name, target, prep] of routes) {
    await page.goto(`${base}/${target}`, { waitUntil: "load" });
    await page.waitForTimeout(1100);
    if (prep) await prep(page);
    const data = await page.evaluate((banned) => {
      const main = document.querySelector("main");
      const radii = {};
      const pills = [];
      for (const el of document.querySelectorAll("main *")) {
        const style = getComputedStyle(el);
        const r = style.borderRadius;
        if (!r || r === "0px") continue;
        const key = r.replace(/([0-9.]+)px/g, (_, n) => `${Math.round(Number(n))}px`);
        radii[key] = (radii[key] ?? 0) + 1;

        // 胶囊判定：矩形（宽高差 > 2）、短边 >= 8px、圆角盖满短边。圆点/开关轨道/旋转指示器不算。
        const box = el.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) continue;
        const maxRadius = Math.max(...r.split(/\s+/).map((part) => {
          const n = part.match(/^([0-9.]+)px$/);
          return n ? Number(n[1]) : /%$/.test(part) ? 9999 : 0;
        }));
        const short = Math.min(box.width, box.height);
        const roundShape = Math.abs(box.width - box.height) <= 2 && short <= 40;
        const switchTrack = el.getAttribute("role") === "switch" || el.closest('[role="switch"]');
        if (!roundShape && !switchTrack && short >= 8 && maxRadius >= short / 2 - 0.5) {
          pills.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} ${Math.round(box.width)}x${Math.round(box.height)} r=${key}`);
        }
      }

      const fonts = {};
      for (const el of document.querySelectorAll("main h1,main h2,main span,main td,main input")) {
        const s = getComputedStyle(el);
        const key = `${s.fontSize}/${s.fontWeight}`;
        fonts[key] = (fonts[key] ?? 0) + 1;
      }

      // 可见正文：只取叶子文本，跳过日志面板与输入框（它们是数据/占位符，不是文案）。
      const copyHits = [];
      const longCopy = [];
      for (const el of document.querySelectorAll("main :not(input):not(textarea)")) {
        if (el.closest("[data-log-panel]")) continue;
        const own = [...el.childNodes]
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent.trim())
          .join(" ")
          .trim();
        if (!own) continue;
        const text = own.replace(/\s+/g, " ");
        const hit = banned.find((word) => text.includes(word));
        if (hit) copyHits.push(`${hit} → ${text.slice(0, 48)}`);
        else if (text.length > 26) longCopy.push(text.slice(0, 64));
      }

      return {
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        scrollH: main ? main.scrollHeight : 0,
        clientH: main ? main.clientHeight : 0,
        cards: document.querySelectorAll("main section").length,
        radii,
        fonts,
        bigRadius: Object.keys(radii)
          .map((k) => Number((k.match(/[0-9.]+/) ?? [0])[0]))
          .filter((n) => n > 10),
        pills: [...new Set(pills)].slice(0, 6),
        copyHits: [...new Set(copyHits)].slice(0, 8),
        longCopy: [...new Set(longCopy)].slice(0, 4),
      };
    }, BANNED_COPY);
    rows.push({ viewport: vp.label, route: name, ...data });
  }

  if (errors.length) allErrors.push({ viewport: vp.label, errors });
  await page.close();
}

let violations = 0;
for (const row of rows) {
  const radii = Object.entries(row.radii)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k, v]) => `${k}×${v}`)
    .join(" ");
  console.log(
    `${row.viewport}  ${row.route.padEnd(9)} overflow=${row.overflowX}  ` +
      `scroll=${row.scrollH}/${row.clientH}  cards=${row.cards}  ` +
      `bigRadius=${row.bigRadius.length ? row.bigRadius.join(",") : "0"}  ` +
      `pills=${row.pills.length}  copy=${row.copyHits.length}\n` +
      `                   radii: ${radii}`,
  );
  for (const pill of row.pills) {
    console.log(`                   PILL ${pill}`);
    violations++;
  }
  for (const hit of row.copyHits) {
    console.log(`                   COPY ${hit}`);
    violations++;
  }
  if (process.env.AUDIT_COPY_REVIEW && row.longCopy.length) {
    for (const text of row.longCopy) console.log(`                   long "${text}"`);
  }
}

if (allErrors.length) {
  console.log("\nconsole errors:");
  for (const item of allErrors) console.log(`  ${item.viewport}: ${item.errors.join(" | ")}`);
  violations += allErrors.length;
} else {
  console.log("\nno console errors");
}

console.log(violations ? `\n${violations} 处不符合「UI 即功能」` : "\nUI 即功能：无胶囊圆角、无解释型文案");
process.exitCode = violations ? 1 : 0;

await browser.close();
