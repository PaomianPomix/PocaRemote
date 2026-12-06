// 虚拟屏驱动管理 UI 流程验证 + 截图（真实 dry-run 守护，不带 ?demo）。
// 通过 POST /api/driver/simulate 遍历 5 种驱动状态，断言状态短词/按钮/标签，
// 并验证安装/禁用确认条、操作进度条、下载源即时保存与设置页镜像校验。
// 用法：node scripts/driver-ui.mjs <baseUrl> <outDir>
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:47802";
const outDir = process.argv[3] ?? path.join(os.tmpdir(), "poca-console-driver-shots");
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
  deviceScaleFactor: 2,
});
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

const api = async (path, options = {}) => {
  const res = await page.request.fetch(`${base}${path}`, {
    method: options.method ?? "GET",
    data: options.body,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), json };
};

const mainText = () => page.locator("main").innerText();

async function waitForText(text, timeout = 6000) {
  const deadline = Date.now() + timeout;
  let body = "";
  while (Date.now() < deadline) {
    body = await mainText();
    if (body.includes(text)) return body;
    await page.waitForTimeout(120);
  }
  throw new Error(`未出现文案「${text}」；当前：${body.replace(/\s+/g, " ").slice(0, 200)}`);
}

const buttons = (name) => page.getByRole("button", { name, exact: true });

async function visibleButtonCount(name) {
  const loc = buttons(name);
  const total = await loc.count();
  let visible = 0;
  for (let i = 0; i < total; i += 1) {
    if (await loc.nth(i).isVisible()) visible += 1;
  }
  return visible;
}

async function driverCard() {
  // Bento 卡片标题（h2.card-title）内含可选的版本 meta，因此按名字前缀匹配而非 exact。
  const heading = page.getByRole("heading", { name: /虚拟屏驱动/ });
  if (!(await heading.count())) throw new Error("未找到「虚拟屏驱动」卡片");
  return page.locator("main section").filter({ has: heading }).first();
}

async function shootCard(file) {
  const card = await driverCard();
  await card.screenshot({ path: `${outDir}/${file}` });
}

async function simulate(state, packageMode) {
  const body = { state };
  if (packageMode) body.package = packageMode;
  const { status, json } = await api("/api/driver/simulate", {
    method: "POST",
    body,
  });
  if (status !== 200) {
    throw new Error(
      `simulate ${state} 失败：HTTP ${status} ${json?.error?.message ?? ""}`,
    );
  }
  return json?.driver ?? null;
}

async function waitOperationEnd(timeout = 12000) {
  const deadline = Date.now() + timeout;
  let operation = null;
  while (Date.now() < deadline) {
    const { json } = await api("/api/driver");
    operation = json?.driver?.operation ?? null;
    if (
      operation &&
      ["succeeded", "failed", "cancelled"].includes(operation.phase)
    ) {
      return operation;
    }
    await page.waitForTimeout(150);
  }
  return operation;
}

/** 抓操作进度条：出现即截图并返回 aria-valuenow / 阶段文案。 */
async function captureProgress(file, timeout = 7000) {
  const bar = page.locator('[role="progressbar"]');
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if ((await bar.count()) > 0 && (await bar.first().isVisible())) {
      const value = await bar.first().getAttribute("aria-valuenow");
      const text = (await mainText()).replace(/\s+/g, " ").slice(0, 240);
      await shootCard(file);
      return { visible: true, ariaValueNow: value, text };
    }
    await page.waitForTimeout(80);
  }
  return { visible: false };
}

const overflow = () =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

/* ---------- 0. 环境检查 ---------- */
await step("dry-run 守护与 /api/driver 可用", async () => {
  const state = await api("/api/state");
  if (state.status !== 200) throw new Error(`/api/state HTTP ${state.status}`);
  if (state.json?.console?.dryRun !== true) {
    throw new Error("需要 --dry-run 守护（console.dryRun != true）");
  }
  const driver = await api("/api/driver");
  if (driver.status !== 200 || !driver.json?.driver) {
    throw new Error(
      `/api/driver 不可用：HTTP ${driver.status} ${driver.json?.error?.message ?? ""}`,
    );
  }
  return {
    dryRun: true,
    state: driver.json.driver.state,
    version: driver.json.driver.version,
  };
});

await page.goto(`${base}/#/display`, { waitUntil: "load" });
await page.waitForTimeout(1800);
await step("显示页渲染驱动卡", async () => {
  await driverCard();
  const body = await mainText();
  return {
    hasStatusBlock: /未安装|已下载|已安装未启用|已启用|需更新/.test(body),
    overflow: await overflow(),
  };
});

/* ---------- 1. 五种状态遍历 ---------- */
const cases = [
  {
    state: "not-installed",
    package: "absent",
    label: "未安装",
    actions: ["下载并安装"],
    absent: ["安装", "启用", "禁用", "重新下载"],
  },
  {
    state: "staged",
    package: "cached",
    label: "已下载",
    tags: ["待安装"],
    actions: ["安装"],
    absent: ["下载并安装", "启用", "禁用"],
  },
  {
    state: "installed-disabled",
    package: "cached",
    label: "已安装未启用",
    actions: ["启用"],
    absent: ["安装", "禁用", "重新下载"],
  },
  {
    state: "installed-enabled",
    package: "cached",
    label: "已启用",
    actions: ["禁用", "重新下载"],
    absent: ["安装", "启用", "下载并安装"],
  },
  {
    state: "update-available",
    package: "cached",
    label: "需更新",
    tags: ["有新版本"],
    actions: ["禁用", "重新下载"],
    absent: ["安装", "启用"],
  },
];

for (const item of cases) {
  await step(`状态 ${item.state} → ${item.label}`, async () => {
    await simulate(item.state, item.package);
    await waitForText(item.label);
    const overflowNow = await overflow();
    if (overflowNow > 0) throw new Error(`overflow=${overflowNow}`);
    const buttonResults = {};
    for (const name of item.actions) {
      const count = await visibleButtonCount(name);
      buttonResults[name] = count;
      if (count !== 1) throw new Error(`按钮「${name}」可见数 ${count}，期望 1`);
    }
    const absentResults = {};
    for (const name of item.absent ?? []) {
      const count = await visibleButtonCount(name);
      absentResults[name] = count;
      if (count !== 0) throw new Error(`按钮「${name}」不应出现（${count}）`);
    }
    const body = await mainText();
    for (const tag of item.tags ?? []) {
      if (!body.includes(tag)) throw new Error(`缺少标签「${tag}」`);
    }
    await shootCard(`driver-${item.state}.png`);
    await page.screenshot({ path: `${outDir}/display-${item.state}.png` });
    return { buttons: buttonResults, absentButtons: absentResults, overflow: overflowNow };
  });
}

/* ---------- 2. 安装确认条 + 进度 ---------- */
await step("未安装：下载并安装确认条 → 进度 → 完成", async () => {
  await simulate("not-installed", "absent");
  await waitForText("未安装");
  await buttons("下载并安装").click();
  await waitForText("会请求管理员授权");
  await shootCard("driver-confirm-install.png");

  await buttons("确认安装").click();
  const progress = await captureProgress("driver-progress-install.png");
  if (!progress.visible) throw new Error("未捕获到安装进度条");
  const operation = await waitOperationEnd();
  if (operation?.phase !== "succeeded") {
    throw new Error(
      `安装未成功：${operation?.phase} ${operation?.error?.message ?? ""}`,
    );
  }
  const final = await api("/api/driver");
  const finalState = final.json?.driver?.state;
  if (!["installed-enabled", "installed-disabled"].includes(finalState)) {
    throw new Error(`安装后状态异常：${finalState}`);
  }
  await waitForText(finalState === "installed-enabled" ? "已启用" : "已安装未启用");
  await shootCard("driver-install-done.png");
  return {
    progressPercent: progress.ariaValueNow,
    progressText: progress.text,
    finalState,
    operationPhase: operation?.phase,
  };
});

/* ---------- 3. 禁用确认条 + 进度 ---------- */
await step("已启用：禁用确认条 → 进度 → 已安装未启用", async () => {
  await simulate("installed-enabled", "cached");
  await waitForText("已启用");
  await buttons("禁用").click();
  await waitForText("虚拟显示器会从桌面移除");
  await shootCard("driver-confirm-disable.png");

  await buttons("确认禁用").click();
  const progress = await captureProgress("driver-progress-disable.png");
  const operation = await waitOperationEnd();
  if (operation?.phase !== "succeeded") {
    throw new Error(
      `禁用未成功：${operation?.phase} ${operation?.error?.message ?? ""}`,
    );
  }
  await waitForText("已安装未启用");
  await shootCard("driver-disabled.png");
  return {
    progressObserved: progress.visible,
    progressPercent: progress.visible ? progress.ariaValueNow : null,
    operationPhase: operation?.phase,
  };
});

/* ---------- 4. 显示页下载源即时保存 ---------- */
await step("显示页下载源：镜像 → 立即 PUT /api/settings", async () => {
  await simulate("installed-enabled", "cached");
  await waitForText("已启用");
  await buttons("镜像").click();
  await page.waitForTimeout(900);
  const settings = await api("/api/settings");
  if (settings.json?.driverSource !== "mirror") {
    throw new Error(`driverSource=${settings.json?.driverSource}，期望 mirror`);
  }
  await waitForText("gh-proxy.com");
  await shootCard("driver-source-mirror.png");
  await buttons("自动").click();
  await page.waitForTimeout(700);
  const restored = await api("/api/settings");
  if (restored.json?.driverSource !== "auto") {
    throw new Error(`driverSource 未恢复 auto：${restored.json?.driverSource}`);
  }
  return {
    savedSource: settings.json?.driverSource,
    mirrorName: settings.json?.driverMirror ?? "gh-proxy.com",
  };
});

/* ---------- 5. 设置页下载源卡 ---------- */
await step("设置页：驱动下载源卡 + 镜像前缀校验 + 保存", async () => {
  // dry-run 空状态目录下 serverUrl 为 null，先补一个合法值，否则现有表单校验会禁用保存。
  const seed = await api("/api/settings", {
    method: "PUT",
    body: { serverUrl: "https://console.example" },
  });
  if (seed.status !== 200) {
    throw new Error(
      `预置 serverUrl 失败：HTTP ${seed.status} ${seed.json?.error?.message ?? ""}`,
    );
  }
  await page.goto(`${base}/#/settings`, { waitUntil: "load" });
  await waitForText("虚拟屏驱动下载源");
  await page.waitForTimeout(1200);
  const heading = page.getByRole("heading", {
    name: "虚拟屏驱动下载源",
    exact: true,
  });
  if (!(await heading.count())) throw new Error("缺少驱动下载源卡");
  await page.screenshot({ path: `${outDir}/settings-driver-source.png` });

  await buttons("镜像").click();
  const mirrorInput = page.getByLabel(/自定义镜像前缀/);
  if (!(await mirrorInput.count())) throw new Error("缺少自定义镜像前缀输入");
  await mirrorInput.fill("ftp://mirror.example");
  await page.waitForTimeout(300);
  const body = await page.locator("main").innerText();
  if (!body.includes("http/https 前缀")) {
    throw new Error("缺少镜像前缀校验错误");
  }
  const save = buttons("保存");
  if (!(await save.isDisabled())) throw new Error("镜像非法时保存未禁用");
  await page.screenshot({ path: `${outDir}/settings-driver-source-invalid.png` });

  await mirrorInput.fill("https://gh-proxy.com/");
  await page.waitForTimeout(200);
  if (await save.isDisabled()) throw new Error("镜像合法时保存仍禁用");
  await save.click();
  await page.waitForTimeout(1500);
  const saved = await api("/api/settings");
  if (saved.json?.driverSource !== "mirror") {
    throw new Error(`保存后 driverSource=${saved.json?.driverSource}`);
  }
  if (saved.json?.driverMirror !== "https://gh-proxy.com/") {
    throw new Error(`保存后 driverMirror=${saved.json?.driverMirror}`);
  }
  const savedBody = await page.locator("main").innerText();
  await page.screenshot({ path: `${outDir}/settings-driver-source-saved.png` });

  // 复原：清空自定义前缀 + 自动
  await buttons("自动").click();
  await buttons("镜像").click();
  await mirrorInput.fill("");
  await buttons("自动").click();
  await buttons("保存").click();
  await page.waitForTimeout(1200);
  const restored = await api("/api/settings");
  if (restored.json?.driverSource !== "auto") {
    throw new Error(`复原后 driverSource=${restored.json?.driverSource}`);
  }
  return {
    savedSource: saved.json?.driverSource,
    savedMirror: saved.json?.driverMirror,
    restoredSource: restored.json?.driverSource,
    hasSavedTag: savedBody.includes("已保存"),
  };
});

/* ---------- 6. 复位 dry-run 驱动状态 ---------- */
await step("复位 dry-run 驱动状态为 installed-enabled", async () => {
  await simulate("installed-enabled", "cached");
  const settings = await api("/api/settings");
  if (settings.json?.driverSource !== "auto") {
    await api("/api/settings", {
      method: "PUT",
      body: { driverSource: "auto", driverMirror: null },
    });
  }
  return { settingsSource: "auto", driverState: "installed-enabled" };
});

const report = { base, outDir, steps, errors };
await writeFile(
  `${outDir}/driver-ui-report.json`,
  `${JSON.stringify(report, null, 2)}\n`,
  "utf8",
);
console.log(JSON.stringify(report, null, 2));
await browser.close();
process.exitCode = steps.some((s) => !s.ok) ? 1 : 0;
