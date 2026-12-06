// 视觉 QA：对控制台各路由截图（开发用，不在产品运行时加载）。
// 用法：node scripts/shot.mjs <baseUrl> <outDir> [routes...]
//       SHOT_W=1280 SHOT_H=800 node scripts/shot.mjs <baseUrl> <outDir>
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5173";
const outDir = process.argv[3] ?? "shots";
const routes = process.argv.slice(4);
const width = Number(process.env.SHOT_W ?? 1440);
const height = Number(process.env.SHOT_H ?? 900);
const targets =
  routes.length > 0
    ? routes
    : [
        "?demo=online#/overview",
        "?demo=idle#/overview",
        "?demo=session#/session",
        "?demo=idle#/session",
        "?demo=session#/display",
        "?demo=session&driver=staged#/display",
        "?demo=idle&driver=not-installed#/display",
        "?demo=session#/network",
        "?demo=session#/logs?source=agent",
        "?demo=idle#/settings",
      ];

const slug = (t) =>
  t
    .replace(/^\?/, "")
    .replace(/[#/?=&]+/g, "_")
    .replace(/^_+|_+$/g, "") || "root";

const browser = await chromium.launch(
  process.env.SHOT_BROWSER === "chromium"
    ? {}
    : { channel: process.env.SHOT_BROWSER ?? "msedge" },
);
const page = await browser.newPage({
  viewport: { width, height },
  deviceScaleFactor: 2,
  locale: "zh-CN",
});

const errors = [];
page.on("pageerror", (err) => errors.push(String(err)));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(msg.text());
});

await mkdir(outDir, { recursive: true });

for (const target of targets) {
  await page.goto(`${base}/${target}`, { waitUntil: "load" });
  await page.waitForTimeout(1400);
  const file = `${outDir}/${slug(target)}.png`;
  await page.screenshot({ path: file, fullPage: false });
  console.log(`shot ${file}`);
}

if (process.env.SHOT_ALL === "1") {
  for (const target of targets) {
    await page.goto(`${base}/${target}`, { waitUntil: "load" });
    await page.waitForTimeout(1200);
    await page.screenshot({
      path: `${outDir}/full-${slug(target)}.png`,
      fullPage: true,
    });
  }
}

await browser.close();

if (errors.length) {
  console.error("page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
}
