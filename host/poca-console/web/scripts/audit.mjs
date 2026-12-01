// 布局审计：不靠肉眼也能确认结构、栅格、溢出与令牌是否落地。
// 用法：node scripts/audit.mjs <url>
//       AUDIT_W=1280 AUDIT_H=800 node scripts/audit.mjs <url>   # 自定义视口
import { chromium } from "playwright";

const url = process.argv[2] ?? "http://127.0.0.1:5173/?demo=session#/overview";
const width = Number(process.env.AUDIT_W ?? 1440);
const height = Number(process.env.AUDIT_H ?? 900);
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width, height }, locale: "zh-CN" });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});

await page.goto(url, { waitUntil: "load" });
await page.waitForTimeout(1500);

const report = await page.evaluate(() => {
  const round = (n) => Math.round(n * 10) / 10;
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height) };
  };
  const styles = (el) => (el ? getComputedStyle(el) : null);

  const body = styles(document.body);
  const sidebar = document.querySelector("aside");
  const header = document.querySelector("header");
  const main = document.querySelector("main");
  const content = main?.firstElementChild;

  const cards = [...document.querySelectorAll("section")].map((el) => {
    const head = el.querySelector("h2");
    return {
      title: head?.textContent?.trim() ?? "(no title)",
      box: rect(el),
      radius: styles(el)?.borderRadius,
      bg: styles(el)?.backgroundColor,
      border: styles(el)?.borderColor,
    };
  });

  const radii = new Map();
  for (const el of document.querySelectorAll("main *")) {
    const r = styles(el)?.borderRadius;
    if (!r || r === "0px") continue;
    radii.set(r, (radii.get(r) ?? 0) + 1);
  }

  const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  const offenders = [...document.querySelectorAll("main *")]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
    })
    .slice(0, 8)
    .map((el) => ({
      tag: el.tagName,
      cls: String(el.className).slice(0, 60),
      box: rect(el),
    }));

  const fonts = [...document.querySelectorAll("h1,h2,h3,span,td")].slice(0, 200).map((el) => {
    const s = styles(el);
    return { size: s.fontSize, weight: s.fontWeight };
  });
  const fontHistogram = {};
  for (const f of fonts) {
    const key = `${f.size}/${f.weight}`;
    fontHistogram[key] = (fontHistogram[key] ?? 0) + 1;
  }

  const stats = [...document.querySelectorAll("main .rounded-card")].slice(0, 4).map((el) => rect(el));

  return {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    bodyBg: body.backgroundColor,
    bodyFont: body.fontFamily,
    bodyFontSize: body.fontSize,
    sidebar: rect(sidebar),
    header: rect(header),
    main: rect(main),
    content: rect(content),
    overflowX,
    offenders,
    cards,
    radii: [...radii.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10),
    fontHistogram,
    stats,
    mainScroll: main ? { scrollH: main.scrollHeight, clientH: main.clientHeight } : null,
  };
});

console.log(JSON.stringify({ ...report, errors }, null, 2));
await browser.close();
