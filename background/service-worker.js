/**
 * background/service-worker.js —— MV3 Service Worker（Edge / Chrome 通用）
 *
 * 【架构决策】
 * 1. 「总开关」用 chrome.storage.local 存储：SW 随时会被回收，不能把状态放在模块作用域的
 *    变量里当缓存；storage.local 是唯一可靠的真源。状态变更后内容脚本通过
 *    chrome.storage.onChanged 自行感知，因此不需要遍历所有标签页广播（省一次 tabs 权限
 *    扫描，也不会在几百个标签页上触发注入尝试）。
 * 2. 「整页解除」是天然按标签页隔离的临时状态，放 chrome.storage.session：不进磁盘、
 *    浏览器关闭即清空，且默认只对扩展可信上下文可见（内容脚本读不到，必须走消息）。
 * 3. 内容脚本用 manifest 声明式注入（<all_urls>），无需 host_permissions；
 *    只有"用户点了图标但页面是扩展安装前打开的、内容脚本尚未注入"时才用
 *    chrome.scripting 兜底补注入（此时 activeTab 已授予临时权限）。
 * 4. 图标状态切换 = action.setIcon 两套 PNG + setTitle 文案 + 角标 ON，
 *    三重信号，用户在任何主题下都能分辨当前是开还是关。
 */

const ICONS = {
  on: {
    16: 'icons/icon-on-16.png',
    32: 'icons/icon-on-32.png',
    48: 'icons/icon-on-48.png',
    128: 'icons/icon-on-128.png',
  },
  off: {
    16: 'icons/icon-off-16.png',
    32: 'icons/icon-off-32.png',
    48: 'icons/icon-off-48.png',
    128: 'icons/icon-off-128.png',
  },
};

// 兜底注入时的文件顺序必须与 manifest 的 content_scripts.js 完全一致：
// 适配层 -> 解除/还原 -> 提示 -> 入口（入口依赖前三个挂到 window.__RK__ 上的模块）
const CONTENT_FILES = [
  'content/selector-adapter.js',
  'content/unlock-core.js',
  'content/hud.js',
  'content/main.js',
];

const MENU_PAGE_UNLOCK = 'rk-page-unlock';
const MENU_PAGE_RESTORE = 'rk-page-restore';

/* ------------------------------------------------------------------ 状态读写 */

async function readEnabled() {
  const { enabled } = await chrome.storage.local.get({ enabled: false });
  return enabled === true;
}

async function writeEnabled(value) {
  await chrome.storage.local.set({ enabled: value === true });
}

async function readPageWideMap() {
  const { pageWide } = await chrome.storage.session.get({ pageWide: {} });
  return pageWide && typeof pageWide === 'object' ? pageWide : {};
}

/**
 * 注意这里刻意"只读不清理"：整页状态的失效由 tabs.onUpdated（导航开始）负责。
 * 如果放在 RK_HELLO 里清理，会遇到这样一条竞态 ——
 * 点图标 -> 设置 pageWide=true -> 页面是安装前打开的、没有内容脚本 ->
 * scripting 兜底注入 -> 新脚本握手 HELLO -> 把刚设置的 pageWide 清掉。
 * 结果就是"整页解除了，但后台认为没解除"，下次点击行为全乱。
 */
async function isPageWide(tabId) {
  const map = await readPageWideMap();
  return map[String(tabId)] === true;
}

async function setPageWide(tabId, on) {
  const map = await readPageWideMap();
  if (on) map[String(tabId)] = true;
  else delete map[String(tabId)];
  await chrome.storage.session.set({ pageWide: map });
}

async function clearPageWide(tabId) {
  await setPageWide(tabId, false);
}

/* -------------------------------------------------------------- 工具栏图标同步 */

/**
 * 设置工具栏图标。
 * 主路径是 action.setIcon({path})，但在某些环境（无浏览器 UI 的 headless 运行、
 * 个别 Edge/Chromium 版本）读扩展资源会以 "Failed to fetch" 失败。
 * 此时退化为：在扩展内 fetch PNG -> OffscreenCanvas 解码 -> 以 imageData 设置，
 * 效果等价（SW 被回收后缓存失效，会重新解码一次，代价可忽略）。
 */
const iconDataCache = new Map();

async function decodeIcon(key, relPath) {
  if (iconDataCache.has(key)) return iconDataCache.get(key);
  const res = await fetch(chrome.runtime.getURL(relPath));
  if (!res.ok) throw new Error('icon fetch ' + res.status);
  const bitmap = await createImageBitmap(await res.blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) throw new Error('no 2d context');
  ctx2d.drawImage(bitmap, 0, 0);
  const data = ctx2d.getImageData(0, 0, bitmap.width, bitmap.height);
  iconDataCache.set(key, data);
  return data;
}

async function setActionIcon(enabled) {
  const key = enabled ? 'on' : 'off';
  try {
    await chrome.action.setIcon({ path: enabled ? ICONS.on : ICONS.off });
    return;
  } catch (_) {
    /* 走降级路径 */
  }
  try {
    const data = await decodeIcon(key, (enabled ? ICONS.on : ICONS.off)[32]);
    if (data) await chrome.action.setIcon({ imageData: data });
  } catch (err) {
    console.warn('[解除限制] 图标设置失败（不影响功能）', err);
  }
}

async function syncAction(enabled) {
  // 图标、标题、角标分开 try：任何一项失败都不该拖垮其余状态显示
  try {
    await chrome.action.setTitle({
      title: enabled ? '解除限制：已开启（点击关闭）' : '解除限制：已关闭（点击开启）',
    });
    await chrome.action.setBadgeText({ text: enabled ? 'ON' : '' });
    if (enabled) {
      await chrome.action.setBadgeBackgroundColor({ color: '#2f6feb' });
      try {
        await chrome.action.setBadgeTextColor({ color: '#ffffff' });
      } catch (_) {
        /* 老版本没有该 API，角标用默认前景色即可 */
      }
    }
  } catch (err) {
    console.warn('[解除限制] 标题/角标同步失败', err);
  }
  await setActionIcon(enabled);
}

/* ------------------------------------------------------------------ 消息投递 */

/**
 * 给标签页发消息；若内容脚本尚未注入（安装前就打开的页面），补注入主框架后重试一次。
 * 注意：scripting.executeScript 在这里只注入主框架 —— allFrames 需要 host_permissions，
 * 而本扩展刻意不申请，避免"读取所有网站数据"的过宽授权。
 */
async function deliver(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (_) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_FILES });
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
      // 受限页面（edge://、扩展商店、PDF 阅读器等）无法注入，静默跳过
      return null;
    }
  }
}

async function pushState(tabId) {
  const enabled = await readEnabled();
  const pageWide = enabled ? await isPageWide(tabId) : false;
  return deliver(tabId, { type: 'RK_STATE', payload: { enabled, pageWide } });
}

/* ------------------------------------------------------------------ 开关动作 */

async function setEnabled(next) {
  const enabled = next === true;
  await writeEnabled(enabled);
  await syncAction(enabled);
  if (!enabled) {
    // 关闭总开关时一并清空所有标签页的整页状态；
    // 内容脚本收到 storage 变更后会自行调用 restoreAll() 还原页面。
    await chrome.storage.session.set({ pageWide: {} });
  }
  return enabled;
}

async function toggleEnabled() {
  return setEnabled(!(await readEnabled()));
}

async function togglePageWide(tabId) {
  // 整页解除隐含"总开关开启"，避免出现"整页已解除但图标显示关闭"的矛盾状态
  if (!(await readEnabled())) await setEnabled(true);
  const next = !(await isPageWide(tabId));
  await setPageWide(tabId, next);
  await deliver(tabId, { type: 'RK_SET_PAGE_WIDE', payload: { on: next } });
  return next;
}

/* ------------------------------------------------------------------ 事件绑定 */

// 图标/角标由 storage 驱动，而不是由"点击回调"驱动：
// 无论入口是工具栏、快捷键、右键菜单还是别处写入 storage，图标都不会跑偏，
// 也不会出现"状态改了但图标没变"这类只在某条路径上才出现的幽灵 bug。
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.enabled) return;
  syncAction(changes.enabled.newValue === true);
});

chrome.action.onClicked.addListener(async (tab) => {
  const enabled = await toggleEnabled();
  // 当前页若是安装前打开的旧页面，借这次点击（已获 activeTab）把状态同步进去
  if (tab && tab.id != null) {
    if (enabled) await pushState(tab.id);
    else await deliver(tab.id, { type: 'RK_STATE', payload: { enabled: false, pageWide: false } });
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-page-unlock') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null) return;
  await togglePageWide(tab.id);
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || tab.id == null) return;
  if (info.menuItemId === MENU_PAGE_UNLOCK) {
    if (!(await isPageWide(tab.id))) await togglePageWide(tab.id);
  } else if (info.menuItemId === MENU_PAGE_RESTORE) {
    if (await isPageWide(tab.id)) await togglePageWide(tab.id);
    else await deliver(tab.id, { type: 'RK_SET_PAGE_WIDE', payload: { on: false } });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return;

  switch (message.type) {
    // 内容脚本刚装载：握手 + 领取当前状态
    case 'RK_HELLO': {
      (async () => {
        const tabId = sender.tab?.id;
        const enabled = await readEnabled();
        sendResponse({
          enabled,
          pageWide: tabId != null ? enabled && (await isPageWide(tabId)) : false,
        });
      })();
      return true; // 异步响应
    }

    case 'RK_GET_STATE': {
      (async () => {
        const tabId = sender.tab?.id;
        const enabled = await readEnabled();
        sendResponse({ enabled, pageWide: tabId != null ? enabled && (await isPageWide(tabId)) : false });
      })();
      return true;
    }

    default:
      return false;
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: MENU_PAGE_UNLOCK,
    title: '整页解除限制（本页）',
    contexts: ['page', 'editable', 'selection'],
  });
  chrome.contextMenus.create({
    id: MENU_PAGE_RESTORE,
    title: '恢复本页限制',
    contexts: ['page', 'editable', 'selection'],
  });
  await syncAction(await readEnabled());
});

chrome.runtime.onStartup.addListener(async () => {
  await syncAction(await readEnabled());
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearPageWide(tabId).catch(() => {});
});

// 导航一开始就清掉整页状态：新文档里的内容脚本会以"仅悬停"的默认模式重新开始，
// 避免用户跳转到新页面后惊讶地发现整页仍是解禁状态。
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') clearPageWide(tabId).catch(() => {});
});

// 顶层初始化：SW 被回收后重新拉起时，图标必须和 storage 里的真源一致，
// 否则会出现"状态是开的但图标是灰的"这类经典 MV3 幽灵状态。
// 这里不用顶层 await：module worker 里 TLA 虽可行，但 SW 启动阶段不值得冒这个险，
// 用 then 串起来同样安全（失败也不影响后续事件）。
readEnabled()
  .then(syncAction)
  .catch(() => {});
