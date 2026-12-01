// 校验：日志 tail 的容错解码。
// 背景：Sunshine 的 socket 错误文本来自 boost::system::error_code::message()，中文 Windows 下
// 是 ANSI(GBK) 字节（如「由于目标计算机积极拒绝，无法连接。」），日志文件整体按 UTF-8 读会得到
// 一串 U+FFFD。readTail 逐行做「严格 UTF-8 → 整行 GB18030/GBK 回退」，这里断言该行为与边界。
// 用法（cwd = daemon/）：node scripts/check-log-encoding.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const util = await import(pathToFileURL('lib/util.mjs').href);

let failures = 0;
const check = (ok, name, detail) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

// 「由于目标计算机积极拒绝，无法连接。」的 GBK 字节，取自真实 sunshine.log。
const GBK_DENIED = Buffer.from([
  0xd3, 0xc9, 0xd3, 0xda, 0xc4, 0xbf, 0xb1, 0xea, 0xbc, 0xc6, 0xcb, 0xe3, 0xbb, 0xfa, 0xbb, 0xfd,
  0xbc, 0xab, 0xbe, 0xdc, 0xbe, 0xf8, 0xa3, 0xac, 0xce, 0xde, 0xb7, 0xa8, 0xc1, 0xac, 0xbd, 0xd3,
  0xa1, 0xa3,
]);
const DENIED_TEXT = '由于目标计算机积极拒绝，无法连接。';
const hasReplacement = (text) => text.includes('\uFFFD');

// ---- 1) 单行解码 ----
check(util.decodeLogBytes(GBK_DENIED) === DENIED_TEXT, 'GBK 行按 ANSI 回退解码', util.decodeLogBytes(GBK_DENIED));
check(util.decodeLogBytes(Buffer.from('中文 UTF-8 行', 'utf8')) === '中文 UTF-8 行', '合法 UTF-8 行不被改动');
check(util.decodeLogBytes(Buffer.from('plain ascii', 'utf8')) === 'plain ascii', '纯 ASCII 行保持原样');
check(util.decodeLogBytes(Buffer.alloc(0)) === '', '空字节行解码为空串');

// ---- 2) 文件 tail：GBK / UTF-8 / 空行混排 ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-log-encoding-'));
const tryCleanup = () => fs.rmSync(root, { recursive: true, force: true });

try {
  const mixed = path.join(root, 'sunshine.log');
  fs.writeFileSync(
    mixed,
    Buffer.concat([
      Buffer.from('[2026-11-23 23:28:40.410]: Error: Couldn\'t receive data from udp socket: ', 'utf8'),
      GBK_DENIED,
      Buffer.from('\r\n', 'utf8'),
      Buffer.from('[2026-11-23 23:28:41.000]: Info: 中文日志行保持 UTF-8\n', 'utf8'),
      Buffer.from('\n', 'utf8'),
      Buffer.from('[2026-11-23 23:28:42.000]: Info: CLIENT DISCONNECTED\n', 'utf8'),
    ]),
  );
  const lines = await util.readTail(mixed, 10);
  check(lines.length === 3, '混排文件按行返回，跳过空行', `lines=${lines.length}`);
  check(lines[0].endsWith(DENIED_TEXT), 'GBK 错误行在 tail 里解出中文', JSON.stringify(lines[0]));
  check(!hasReplacement(lines.join('')), '混排 tail 不含 U+FFFD 替换符');
  check(lines[1].includes('中文日志行保持 UTF-8'), 'UTF-8 中文行原样保留');
  check(lines[2].endsWith('CLIENT DISCONNECTED'), 'ASCII 行原样保留');

  const tail2 = await util.readTail(mixed, 2);
  check(tail2.length === 2 && tail2[1] === lines[2], 'lines 参数只取最后 N 行');
  check((await util.readTail(mixed, 0)).length === 0, 'lines=0 返回空数组');

  // 截断：maxBytes 落在多字节字符中间时，被截断的首行必须整行丢弃，后续完整行保留。
  const utf8File = path.join(root, 'utf8.log');
  const body = `${'A'.repeat(20)}\n中文行\ntail-complete\n`;
  fs.writeFileSync(utf8File, body, 'utf8');
  const size = Buffer.byteLength(body);
  const start = 22; // 落在「中」的 3 字节（21..23）中间
  const truncated = await util.readTail(utf8File, 10, size - start);
  check(
    truncated.length === 1 && truncated[0] === 'tail-complete',
    'maxBytes 截断半行时丢弃首行、保留完整行',
    JSON.stringify(truncated),
  );

  // ---- 3) 真实 sunshine.log（可选，存在才校验）----
  const realPath = path.join(process.env.LOCALAPPDATA ?? '', 'PocaRemote', 'AccountHost', 'sunshine.log');
  if (fs.existsSync(realPath)) {
    const realBytes = fs.readFileSync(realPath);
    const real = await util.readTail(realPath, 300);
    const bad = real.filter((line) => hasReplacement(line));
    check(real.length > 0, '真实 sunshine.log 可读出 tail', `lines=${real.length}`);
    check(bad.length === 0, '真实 sunshine.log tail 不含 U+FFFD', `bad=${bad.length}`);
    if (realBytes.includes(GBK_DENIED)) {
      const denied = real.find((line) => line.includes('udp socket'));
      check(
        Boolean(denied) && denied.includes(DENIED_TEXT),
        '真实日志里的 ANSI 错误行解出中文',
        JSON.stringify(denied ?? null),
      );
    } else {
      console.log('SKIP  真实日志里没有 GBK 字节样本（本机未出现该错误）');
    }
  } else {
    console.log(`SKIP  真实 sunshine.log 不存在：${realPath}`);
  }
} finally {
  tryCleanup();
}

process.exitCode = failures ? 1 : 0;
