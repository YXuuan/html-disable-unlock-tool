/**
 * content/main.js —— 入口：悬停调度、状态同步、整页模式、消息处理
 *
 * 【默认行为：只处理"当前悬停的那一个元素"】
 * pointermove 用 rAF 合并，一帧最多做一次命中测试；光标离开目标立刻按快照还原。
 * 所以页面在任意时刻最多只有 1 个元素处于被解除状态（整页模式除外，见下）。
 *
 * 【整页解除的触发方式（必须显式）】
 *   1) 右键菜单「整页解除限制（本页）」
 *   2) 快捷键 Alt+Shift+X（chrome://extensions/shortcuts 可改）
 * 二者都需要用户主动操作，不存在"自动整页解除"的路径；再次触发同一开关即整体还原。
 *
 * 【绝不主动触发页面逻辑】本文件不调用 click()/submit()/dispatchEvent()，
 * 也不调用表单的 focus 之外的任何方法，解除后是否点击完全由用户自己决定。
 */
(function () {
  'use strict';

  // 防重复注入：manifest 注入与 scripting 兜底注入可能落在同一个文档上
  if (window.__RK_BOOTED__) return;
  window.__RK_BOOTED__ = true;

  const RK = window.__RK__;
  if (!RK || !RK.registry || !RK.unlock || !RK.hud) {
    console.warn('[解除限制] 模块缺失，检查 manifest 中 js 的加载顺序');
    return;
  }

  const S = {
    enabled: false,
    pageWide: false,
    current: null,
    x: 0,
    y: 0,
    raf: false,
    synced: false,
  };

  function toast(text, tone) {
    RK.hud.toast(text, tone);
  }

  /* -------------------------------------------------------------- 悬停解除逻辑 */

  function restoreCurrent() {
    if (S.current && RK.unlock.isPatched(S.current)) RK.unlock.restore(S.current);
    S.current = null;
  }

  function flush() {
    S.raf = false;
    if (!S.enabled || S.pageWide) return;

    // 快路径：光标仍落在当前目标的矩形内 -> 什么都不切换。
    // 这一步不能省。元素一旦被打上 data-rk-unlocked 就会退出候选索引，
    // 如果每次移动都重新走命中测试，就会得到"找不到 -> 以为离开了 -> 还原 ->
    // 下一次移动又打上"的抖动（实测表现为被解除的元素闪一下又恢复）。
    if (S.current && S.current.isConnected) {
      const r = S.current.getBoundingClientRect();
      if (S.x >= r.left && S.x <= r.right && S.y >= r.top && S.y <= r.bottom) {
        // 站点可能在重渲染时把 disabled 写回来，这里补一次
        if (!RK.unlock.isPatched(S.current)) RK.unlock.apply(S.current);
        return;
      }
    }

    const el = RK.registry.findAt(S.x, S.y);
    if (el === S.current) return;

    restoreCurrent();
    if (el) {
      RK.unlock.apply(el);
      S.current = el;
    }
  }

  function schedule() {
    if (S.raf) return;
    S.raf = true;
    requestAnimationFrame(flush);
  }

  function onPointerMove(e) {
    S.x = e.clientX;
    S.y = e.clientY;
    if (!S.enabled || S.pageWide) return;
    schedule();
  }

  // capture 阶段挂在 window 上：站点即使 stopPropagation 也拦不掉我们的观察
  window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  window.addEventListener('mousemove', onPointerMove, { capture: true, passive: true });

  // 滚动/缩放后目标元素位置变了，按最后的坐标重新判一次
  window.addEventListener(
    'scroll',
    () => {
      if (S.enabled && !S.pageWide) schedule();
    },
    { capture: true, passive: true }
  );
  window.addEventListener('resize', () => {
    if (S.enabled && !S.pageWide) schedule();
  });

  // 光标移出文档 / 页面失焦：立刻还原，避免"残留一个被解禁的按钮"
  document.addEventListener('mouseleave', restoreCurrent, true);
  window.addEventListener('blur', restoreCurrent);

  /* ---------------------------------------------------------------- 状态切换 */

  function reapplyAll() {
    RK.registry.rebuild();
    let n = 0;
    for (const el of RK.registry.all()) {
      if (RK.unlock.apply(el)) n += 1;
    }
    return n;
  }

  function setPageWide(on, opts) {
    const next = !!on;
    if (next === S.pageWide) return;
    const silent = !!(opts && opts.silent);

    if (next) {
      restoreCurrent();
      RK.registry.start();
      const n = reapplyAll();
      S.pageWide = true;
      // 整页模式下持续跟踪新出现的元素（SPA 换页、懒加载列表）
      RK.registry.setAutoPatch((el) => {
        RK.unlock.apply(el);
      });
      if (!silent) {
        toast(`整页解除：已处理 ${n} 个元素 · 再按 Alt+Shift+X 恢复`, 'on', 3000);
      }
    } else {
      RK.registry.setAutoPatch(null);
      const n = RK.unlock.restoreAll();
      S.pageWide = false;
      if (!silent) {
        toast(n ? `已恢复整页限制（${n} 个元素）` : '已恢复整页限制', 'off');
      }
    }
  }

  function setHoverEnabled(on) {
    const next = !!on;
    if (next === S.enabled) return;
    S.enabled = next;

    if (next) {
      RK.registry.start();
    } else {
      restoreCurrent();
      if (S.pageWide) setPageWide(false, { silent: true });
      RK.unlock.restoreAll();
      RK.registry.stop();
    }
  }

  /**
   * SW 是唯一真源，内容脚本只负责照着做。
   * @param {{enabled?: boolean, pageWide?: boolean}} payload
   * @param {{silent?: boolean}} [opts]
   */
  function applyState(payload, opts) {
    const p = payload || {};
    const enabled = p.enabled === true;
    const pageWide = enabled && p.pageWide === true;

    const wasEnabled = S.enabled;
    const firstSync = !S.synced;
    S.synced = true;

    setHoverEnabled(enabled);
    if (pageWide !== S.pageWide) setPageWide(pageWide, { silent: true });

    const silent = (opts && opts.silent) || firstSync;
    if (silent) return;
    if (enabled && !wasEnabled) toast('解除限制：已开启 · 悬停被禁用的元素即可解锁', 'on', 2800);
    else if (!enabled && wasEnabled) toast('解除限制：已关闭，页面已还原', 'off');
  }

  /* ---------------------------------------------------------------- 消息通道 */

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return false;

    switch (msg.type) {
      case 'RK_STATE':
        applyState(msg.payload);
        sendResponse({ ok: true, enabled: S.enabled, pageWide: S.pageWide });
        return false;

      case 'RK_SET_PAGE_WIDE': {
        const on = !!(msg.payload && msg.payload.on);
        if (on && !S.enabled) setHoverEnabled(true);
        setPageWide(on);
        sendResponse({ ok: true, pageWide: S.pageWide, count: RK.unlock.count });
        return false;
      }

      case 'RK_PING':
        sendResponse({ ok: true, url: location.href, pageWide: S.pageWide });
        return false;

      default:
        return false;
    }
  });

  // 总开关走 storage 广播（SW 不遍历标签页），这里被动跟随
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.enabled) return;
    const enabled = changes.enabled.newValue === true;
    applyState({ enabled, pageWide: enabled ? S.pageWide : false });
  });

  /* ------------------------------------------------------------------ 启动 */

  function hello() {
    try {
      chrome.runtime.sendMessage({ type: 'RK_HELLO', top: window.top === window.self }, (res) => {
        // 读一次 lastError，避免扩展重载后控制台刷 "Unchecked runtime.lastError"
        const err = chrome.runtime.lastError;
        if (err || !res) return;
        applyState(res, { silent: true });
      });
    } catch (_) {
      // 扩展被更新/卸载后 context 失效，属正常情况
    }
  }

  // bfcache 返回：DOM 被浏览器恢复，但我们的状态变量还在，需要按状态重新对齐
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    if (S.pageWide) reapplyAll();
    else if (S.enabled) {
      RK.registry.start();
      RK.registry.scheduleRebuild(0);
    }
  });

  RK.registry.setAutoPatch(null);
  hello();
})();
