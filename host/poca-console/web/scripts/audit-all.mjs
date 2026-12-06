// 全路由界面审计（Bento 2.0）：8 条路由 × 2 视口，输出 overflow / 卡片数 / 圆角桶 / 字号桶。
// 判据（design/bento/UI-SPEC.md）：
//   1. 圆角：chip 6 / control 10 / card 14 合法；主内容区出现 >14px 的数值圆角即违规
//      （panel 18 只留给抽屉 / 浮层，不进 <main>）。50% 只给状态点与开关滑块。
//   2. 不许胶囊：矩形（宽高差 > 2）、短边 >= 8、圆角盖满短边的元素一律报红；
//      圆点、开关轨道、方形圆钮不在此列。
//   3. 不许解释型文案：正文里出现「数据来自 / 当前页面 / 本页 / 说明」等一律报红。
//   4. main 元素必须存在；横向溢出 > 0 报红。
// 用法：node scripts/audit-all.mjs [baseUrl]
//       AUDIT_SKIP_ADMIN=1 —— T3 并行开发服务管理页时跳过 admin/caps 两条路由。
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5173";
const skipAdmin = process.env.AUDIT_SKIP_ADMIN === "1";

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
].filter(([name]) => !skipAdmin || (name !== "admin" && name !== "caps"));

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

// 主内容区允许的最大数值圆角（UI-SPEC §2.1：card 14）。
const MAX_RADIUS = 14;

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
    const data = await page.evaluate(({ banned, maxRadius }) => {
      const main = document.querySelector("main");
      const radii = {};
      const pills = [];
      const rounds = [];
      if (main) {
        for (const el of main.querySelectorAll("*")) {
          const style = getComputedStyle(el);
          const r = style.borderRadius;
          if (!r || r === "0px") continue;
          const key = r.replace(/([0-9.]+)px/g, (_, n) => `${Math.round(Number(n))}px`);
          radii[key] = (radii[key] ?? 0) + 1;

          // 圆角上限：只统计 px 数值（% 属于圆点/开关滑块，另由胶囊规则约束）。
          const pxParts = r
            .split(/\s+/)
            .map((part) => {
              const n = part.match(/^([0-9.]+)px$/);
              return n ? Number(n[1]) : null;
            })
            .filter((n) => n != null);
          const over = pxParts.filter((n) => n > maxRadius);
          if (over.length) {
            rounds.push(
              `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} r=${key}`,
            );
          }

          // 胶囊判定：矩形（宽高差 > 2）、短边 >= 8、圆角盖满短边。圆点/开关轨道/方形圆钮不算。
          const box = el.getBoundingClientRect();
          if (box.width <= 0 || box.height <= 0) continue;
          const maxPart = Math.max(
            ...r.split(/\s+/).map((part) => {
              const n = part.match(/^([0-9.]+)px$/);
              return n ? Number(n[1]) : /%$/.test(part) ? 9999 : 0;
            }),
          );
          const short = Math.min(box.width, box.height);
          const roundShape = Math.abs(box.width - box.height) <= 2 && short <= 40;
          const switchTrack = el.getAttribute("role") === "switch" || el.closest('[role="switch"]');
          if (!roundShape && !switchTrack && short >= 8 && maxPart >= short / 2 - 0.5) {
            pills.push(
              `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} ${Math.round(box.width)}x${Math.round(box.height)} r=${key}`,
            );
          }
        }
      }

      const fonts = {};
      if (main) {
        for (const el of main.querySelectorAll("h1,h2,span,td,input")) {
          const s = getComputedStyle(el);
          const key = `${s.fontSize}/${s.fontWeight}`;
          fonts[key] = (fonts[key] ?? 0) + 1;
        }
      }

      // 可见正文：只取叶子文本，跳过日志面板与输入框（它们是数据/占位符，不是文案）。
      const copyHits = [];
      const longCopy = [];
      if (main) {
        for (const el of main.querySelectorAll(":not(input):not(textarea)")) {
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
      }

      return {
        hasMain: Boolean(main),
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        scrollH: main ? main.scrollHeight : 0,
        clientH: main ? main.clientHeight : 0,
        cards: main ? main.querySelectorAll("section").length : 0,
        radii,
        fonts,
        rounds: [...new Set(rounds)].slice(0, 8),
        pills: [...new Set(pills)].slice(0, 6),
        copyHits: [...new Set(copyHits)].slice(0, 8),
        longCopy: [...new Set(longCopy)].slice(0, 4),
      };
    }, { banned: BANNED_COPY, maxRadius: MAX_RADIUS });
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
      `radius<=${MAX_RADIUS}=${row.rounds.length ? "no" : "ok"}  ` +
      `pills=${row.pills.length}  copy=${row.copyHits.length}\n` +
      `                   radii: ${radii}`,
  );
  if (!row.hasMain) {
    console.log("                   MAIN 缺少 <main>");
    violations++;
  }
  if (row.overflowX > 0) {
    console.log(`                   OVERFLOW 横向溢出 ${row.overflowX}px`);
    violations++;
  }
  for (const round of row.rounds) {
    console.log(`                   ROUND ${round}`);
    violations++;
  }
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

if (skipAdmin) console.log("AUDIT_SKIP_ADMIN=1：已跳过 admin / caps 两条路由");

console.log(
  violations
    ? `\n${violations} 处不符合「UI 即功能」`
    : "\nUI 即功能：无胶囊、无 >14px 圆角、无解释型文案、无横向溢出",
);
process.exitCode = violations ? 1 : 0;

await browser.close();
