/**
 * dev/e2e.mjs —— 端到端验收脚本（不属于扩展运行时，加载扩展时不会被使用）
 *
 * 它做三件事：
 *   1. 起一个只读本地静态服务，托管 dev/fixture.html；
 *   2. 用本机 Edge 以「加载解压缩扩展」方式启动，真实派发鼠标移动；
 *   3. 断言"解除 -> 还原"的每一项，并检查绝不自动点击、不污染非目标元素。
 *
 * 用法（在扩展根目录）：
 *   npm i -D playwright      # 只装驱动，不需要下载浏览器（走本机 Edge）
 *   node dev/e2e.mjs
 *
 * 想用 Chrome 跑：把 channel 改成 'chrome'，或删掉 channel 让 Playwright 用它自带的 Chromium
 * （此时需要先 npx playwright install chromium）。
 */
import { chromium } from 'playwright';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 默认验当前目录的扩展；也可以传一个扩展目录进来
const EXT = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(HERE, '..');
const FIXTURE = path.join(HERE, 'fixture.html');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------- 静态服务 */

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url.startsWith('/fixture.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(FIXTURE));
    return;
  }
  res.writeHead(404).end('not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${server.address().port}/fixture.html`;

/* ---------------------------------------------------------------- 启动浏览器 */

const userDataDir = path.join(os.tmpdir(), 'rk-e2e-profile-' + Date.now());
fs.mkdirSync(userDataDir, { recursive: true });

const ctx = await chromium.launchPersistentContext(userDataDir, {
  channel: 'msedge',
  headless: true,
  viewport: { width: 900, height: 900 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});

let sw = ctx.serviceWorkers()[0];
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 20000 });

const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
await page.goto(URL_);
await sleep(500);

/* ---------------------------------------------------------------- 断言工具 */

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  « ' + extra + ' »' : ''}`);
}

const attr = (sel, name) =>
  page.evaluate(([s, n]) => { const el = document.querySelector(s); return el ? el.getAttribute(n) : '__missing__'; }, [sel, name]);
const prop = (sel, name) =>
  page.evaluate(([s, n]) => { const el = document.querySelector(s); return el ? el[n] : '__missing__'; }, [sel, name]);
const cssVal = (sel, p) =>
  page.evaluate(([s, k]) => { const el = document.querySelector(s); return el ? getComputedStyle(el)[k] : '__missing__'; }, [sel, p]);

async function hover(id) {
  const box = await page.locator('#' + id).boundingBox();
  await page.mouse.move(3, 3, { steps: 2 });   // 先移开，避免零位移被浏览器合并
  await sleep(80);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
  await sleep(160);
  return box;
}
async function leave() {
  await page.mouse.move(3, 3, { steps: 3 });
  await sleep(180);
}

/* -------------------------------------------------------------- 关闭状态下 */

await hover('b1');
check('关闭时不产生任何改动', (await attr('#b1', 'disabled')) === '' && (await attr('#b1', 'data-rk-unlocked')) === null);

/* ------------------------------------------------------------------ 开启 */

await sw.evaluate(() => chrome.storage.local.set({ enabled: true }));
await sleep(300);

await hover('b1');
check('悬停 disabled 按钮 -> disabled 移除', (await attr('#b1', 'disabled')) === null);
await leave();
check('离开 -> disabled 还原', (await attr('#b1', 'disabled')) !== null);

const ibox = await hover('i1');
check('悬停 readonly 输入框 -> 可编辑', (await prop('#i1', 'readOnly')) === false);
// 悬停只解除限制、不给焦点：要通过点击让用户自己进焦点，再输入
await page.mouse.click(ibox.x + 18, ibox.y + ibox.height / 2);
await sleep(120);
await page.keyboard.press('End');
await page.keyboard.type('-EDIT');
await sleep(80);
check('解除后点击可聚焦并真的输入文字', (await prop('#i1', 'value')).endsWith('-EDIT'), String(await prop('#i1', 'value')));
await leave();
check('离开 -> 恢复只读，且输入值不被回滚', (await prop('#i1', 'readOnly')) === true && (await prop('#i1', 'value')).endsWith('-EDIT'));

await hover('b2');
check('悬停纯 CSS 禁用（pointer-events:none，无 disabled 属性）-> 解除', (await cssVal('#b2', 'pointerEvents')) === 'auto');
await leave();
check('离开 -> pointer-events 回到 none', (await cssVal('#b2', 'pointerEvents')) === 'none');

await hover('wrap');
check('悬停 aria-disabled 容器 -> 改为 false', (await attr('#wrap', 'aria-disabled')) === 'false');
await leave();
check('离开 -> aria-disabled 还原为 true', (await attr('#wrap', 'aria-disabled')) === 'true');

await hover('i3');
check('disabled fieldset 内的输入框 -> 解除（祖先阻断被临时移除）', (await prop('#fs', 'disabled')) === false);
await leave();
check('离开 -> fieldset 恢复 disabled', (await prop('#fs', 'disabled')) === true);

await hover('s1');
check('悬停 disabled select -> 解除', (await prop('#s1', 'disabled')) === false);
await hover('t1');
check('悬停 readonly textarea -> 解除', (await prop('#t1', 'readOnly')) === false);

/* ---------------------------------------------------------- 抖动与边界行为 */

const box = await page.locator('#b1').boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
await page.mouse.move(cx, cy, { steps: 4 });
await sleep(150);
for (let i = 0; i < 12; i += 1) {
  await page.mouse.move(cx + (i % 3) - 1, cy + (i % 2), { steps: 1 });
  await sleep(45);
}
check('原地抖动 12 次仍保持解除（无抖动闪烁）', (await attr('#b1', 'data-rk-unlocked')) !== null);

check('非目标：普通按钮未被改动', (await attr('#free', 'data-rk-unlocked')) === null);
check('非目标：pointer-events:none 的普通 div 未被改动', (await attr('#restricted', 'data-rk-unlocked')) === null);
check('全程未触发任何 click（不自动点击）', (await page.evaluate(() => window.__clicks || 0)) === 0);

/* 解除后由用户点击才执行页面原逻辑 */
await hover('b4');
await page.mouse.down();
await page.mouse.up();
await sleep(150);
check('用户点击解除后的按钮 -> 执行原本的 onclick', (await page.evaluate(() => window.__clicks || 0)) === 1);

/* -------------------------------------------------------------- 整页模式 */

const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id);
await sw.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'RK_SET_PAGE_WIDE', payload: { on: true } }), tabId);
await sleep(500);
const unlockedCount = await page.evaluate(() => document.querySelectorAll('[data-rk-unlocked]').length);
check('整页解除：一次处理多个元素', unlockedCount >= 6, 'count=' + unlockedCount);
check('整页解除：fieldset / aria 容器同样生效', (await prop('#fs', 'disabled')) === false && (await attr('#wrap', 'aria-disabled')) === 'false');

await sw.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'RK_SET_PAGE_WIDE', payload: { on: false } }), tabId);
await sleep(500);
check('整页恢复：全部还原', (await page.evaluate(() => document.querySelectorAll('[data-rk-unlocked]').length)) === 0);
check('整页恢复：disabled 属性回来', (await attr('#b1', 'disabled')) !== null);
check('整页恢复：内联样式不留声明', ((await attr('#b2', 'style')) || '').trim() === '');
check('整页恢复：pointer-events 回到 none', (await cssVal('#b2', 'pointerEvents')) === 'none');

/* -------------------------------------------------------------- 关闭开关 */

await sw.evaluate(() => chrome.storage.local.set({ enabled: false }));
await sleep(300);
await hover('b1');
check('关闭后悬停不再解除', (await attr('#b1', 'disabled')) !== null);
check('关闭后标题文案同步', (await sw.evaluate(() => chrome.action.getTitle({}))).includes('已关闭'));

/* ------------------------------------------------------------------ 收尾 */

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await ctx.close();
server.close();
fs.rmSync(userDataDir, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
