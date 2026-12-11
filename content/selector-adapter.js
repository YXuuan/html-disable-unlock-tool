/**
 * content/selector-adapter.js —— 站点适配层（整个扩展里唯一允许出现选择器知识的地方）
 *
 * 【为什么需要这一层】
 * 直接靠"鼠标事件打到谁"来判定悬停目标，在这类需求上必然失效：
 *   1) disabled 的表单控件在 Chromium 里不派发鼠标事件；
 *   2) 更常见的 pointer-events:none 连命中测试都不参与，document.elementFromPoint
 *      永远返回它的父级，光标底下"看起来是按钮"的元素根本不可见。
 * 所以这里改用「候选元素空间索引 + 坐标矩形命中」：自己维护一份"当前处于禁用态"的元素
 * 列表，鼠标移动时用矩形包含关系反查，pointer-events:none 也能被识别。
 *
 * 【抗版本漂移约定】
 * - 判定条件只依赖 Web 标准属性（disabled / readonly / aria-disabled / inert）、
 *   :disabled 伪类（覆盖 disabled fieldset 的后代）与计算样式（pointer-events），
 *   不依赖任何站点私有类名，因此站点改版不会影响判定正确性，最多影响索引重建的性能；
 * - 所有"什么算被禁用"的知识都收敛在本文件，改判定只需改这一处。
 *
 * 【已知边界】不进入 Shadow DOM（querySelectorAll 不下钻 shadow root）；
 * 封闭 shadow 或纯 canvas 绘制的控件无法识别，见 README「做不了什么」。
 */
(function () {
  'use strict';

  const RK = (window.__RK__ = window.__RK__ || {});
  if (RK.registry) return; // 防重复注入（manifest 注入 + scripting 兜底注入可能同时发生）

  const CONFIG = {
    // 视为"可交互目标"的元素：原生控件 + ARIA role 自定义控件
    INTERACTIVE_SELECTOR: [
      'button',
      'input',
      'textarea',
      'select',
      'option',
      '[role="button"]',
      '[role="textbox"]',
      '[role="searchbox"]',
      '[role="combobox"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="switch"]',
      '[role="menuitem"]',
      '[role="menuitemcheckbox"]',
      '[role="option"]',
      '[role="tab"]',
      '[role="slider"]',
      '[role="spinbutton"]',
      '[contenteditable="true"]',
    ].join(','),

    // 属性层面已声明被禁用的元素（快通道，避免对全站交互元素逐个求计算样式）
    ATTR_SELECTOR: '[disabled],[readonly],[aria-disabled="true"],[aria-readonly="true"],[inert]',

    // 候选上限：极端页面（几千个禁用项）下保证单帧开销可控
    MAX_CANDIDATES: 1200,

    // DOM 变更后重建索引的防抖时间
    REBUILD_DEBOUNCE: 250,

    // 自身打补丁/还原时，短时间内不重建索引（避免自己改属性触发自己重建）
    SUPPRESS_WINDOW: 220,
  };

  RK.CONFIG = CONFIG;

  /** 当前候选元素列表（只存元素引用，矩形在命中时才求，避免滚动后坐标失效） */
  let candidates = [];
  /** 元素 -> 阻断原因（'disabled' / 'readonly' / 'aria-disabled' / 'inert' / 'pointer-events'） */
  const reasons = new WeakMap();

  let observer = null;
  let rebuildTimer = 0;
  let running = false;
  let suppressUntil = 0;
  let autoPatch = null;

  /* ---------------------------------------------------------------- 基础判定 */

  /** 元素是否真实占据布局（display:none / 未挂载的元素不应成为目标） */
  function isRendered(el) {
    if (!el.isConnected) return false;
    if (!el.getClientRects().length) return false;
    if (el.tagName === 'INPUT' && el.type === 'hidden') return false;
    return true;
  }

  /**
   * 判定单个元素的"被限制原因"。
   * 返回 null 表示不处理（不是本扩展的目标）。
   */
  function blockedReasonOf(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.hasAttribute('data-rk-unlocked')) return null; // 已由我们解除
    // fieldset 只作为"祖先阻断"处理：直接解除它会把其下所有控件一起放开，
    // 超出"仅处理悬停目标"的边界，因此不把它列进悬停候选。
    if (el.tagName === 'FIELDSET') return null;

    if ('disabled' in el && el.disabled === true) return 'disabled';
    // 祖先 fieldset 带 disabled 时，子控件的 disabled 属性为 false 但语义上仍是禁用态：
    // :disabled 伪类的匹配能覆盖这种情况（解除时由 unlock-core 处理那个 fieldset）。
    if (typeof el.matches === 'function' && el.matches(':disabled')) return 'disabled-ancestor';
    if ('readOnly' in el && el.readOnly === true) return 'readonly';
    if (el.getAttribute('aria-disabled') === 'true') return 'aria-disabled';
    if (el.getAttribute('aria-readonly') === 'true') return 'aria-readonly';
    if (el.hasAttribute('inert')) return 'inert';

    // 样式层限制：pointer-events:none 既拦点击也拦命中测试，必须单独识别
    const cs = getComputedStyle(el);
    if (cs.pointerEvents === 'none') return 'pointer-events';
    if (cs.visibility === 'hidden') return null; // 不可见的不算目标
    return null;
  }

  RK.adapter = {
    CONFIG,
    blockedReasonOf,
    isRendered,
    reasonOf(el) {
      return reasons.get(el) || null;
    },
  };

  /* ------------------------------------------------------------ 候选索引构建 */

  function collect() {
    const list = [];
    const seen = new Set();

    const push = (el) => {
      if (!el || el.nodeType !== 1 || seen.has(el)) return;
      if (list.length >= CONFIG.MAX_CANDIDATES) return;
      // 跳过扩展自己的 UI（Shadow DOM 宿主带 data-rk-ui）
      if (el.closest && el.closest('[data-rk-ui]')) return;
      if (!isRendered(el)) return;
      const reason = blockedReasonOf(el);
      if (!reason) return;
      seen.add(el);
      reasons.set(el, reason);
      list.push(el);
    };

    // 1) 属性声明式禁用：范围小、命中率高，先跑
    let attrHits;
    try {
      attrHits = document.querySelectorAll(CONFIG.ATTR_SELECTOR);
    } catch (_) {
      attrHits = [];
    }
    for (const el of attrHits) push(el);

    // 2) 交互元素：属性上看不出来、但语义/样式上已被禁用的控件
    //    典型两类：
    //      - disabled fieldset 的后代：input.disabled 仍是 false，只有 :disabled 为真
    //      - 纯 CSS 禁用：类名 + pointer-events:none，没有任何 disabled 属性
    let interactive;
    try {
      interactive = document.querySelectorAll(CONFIG.INTERACTIVE_SELECTOR);
    } catch (_) {
      interactive = [];
    }
    for (const el of interactive) {
      if (seen.has(el)) continue;
      if (list.length >= CONFIG.MAX_CANDIDATES) break;
      if (!isRendered(el)) continue;
      const reason = blockedReasonOf(el);
      if (!reason) continue;
      seen.add(el);
      reasons.set(el, reason);
      list.push(el);
    }

    return list;
  }

  function rebuild() {
    candidates = collect();
    if (autoPatch) {
      for (const el of candidates) {
        if (!el.hasAttribute('data-rk-unlocked')) autoPatch(el);
      }
    }
    return candidates;
  }

  function scheduleRebuild(delay) {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      rebuildTimer = 0;
      if (running) rebuild();
    }, typeof delay === 'number' ? delay : CONFIG.REBUILD_DEBOUNCE);
  }

  /* -------------------------------------------------------------- 坐标命中测试 */

  /**
   * 找光标坐标下最贴切的候选元素。
   * @param {number} x clientX
   * @param {number} y clientY
   * @returns {Element|null}
   */
  function findAt(x, y) {
    if (!candidates.length) return null;

    let hit = null;
    try {
      hit = document.elementFromPoint(x, y);
    } catch (_) {
      hit = null;
    }

    let best = null;
    let bestArea = Infinity;

    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (!el.isConnected || el.hasAttribute('data-rk-unlocked')) continue;

      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;

      // 遮挡校验：光标处的实际命中元素必须与候选元素存在包含关系，
      // 否则说明中间隔着弹层/遮罩，不该"隔着别人"解除下面的元素。
      // pointer-events:none 的候选：命中元素通常是它的父级，el.contains(hit) 为假、
      // hit.contains(el) 为真，因此这条校验不会误杀它。
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) continue;

      const area = r.width * r.height;
      if (area < bestArea) {
        bestArea = area;
        best = el;
      }
    }

    if (best) return best;

    // 兜底：索引存在滞后窗口（元素刚被还原、或刚插入 DOM 还没等到重建）。
    // 此时直接用光标真正命中的元素做一次判定，避免"必须再动一下鼠标才生效"。
    // 注意这里只走"属性/伪类"判定能覆盖的场景：pointer-events:none 的元素
    // 不会成为 hit，仍然依赖上面的矩形索引。
    if (hit && typeof hit.closest === 'function' && !hit.closest('[data-rk-ui]')) {
      const cand = hit.closest(CONFIG.INTERACTIVE_SELECTOR);
      if (cand && blockedReasonOf(cand)) return cand;
    }

    return null;
  }

  /* ---------------------------------------------------------------- 生命周期 */

  function start() {
    if (running) return;
    running = true;
    rebuild();
    try {
      observer = new MutationObserver((records) => {
        // 自身打补丁会改 disabled / readonly / aria-disabled，属于预期噪声，跳过
        if (Date.now() < suppressUntil) {
          scheduleRebuild(CONFIG.SUPPRESS_WINDOW);
          return;
        }
        for (const rec of records) {
          if (rec.type === 'attributes' && rec.target && rec.target.nodeType === 1) {
            if (rec.target.closest && rec.target.closest('[data-rk-ui]')) continue;
          }
          scheduleRebuild();
          return;
        }
      });
      // 刻意不监听 style：悬停打补丁会写内联样式，监听 style 会形成自我触发风暴
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled', 'readonly', 'aria-disabled', 'aria-readonly', 'inert', 'class'],
      });
    } catch (err) {
      console.warn('[解除限制] MutationObserver 启动失败', err);
    }
  }

  function stop() {
    running = false;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    clearTimeout(rebuildTimer);
    rebuildTimer = 0;
    candidates = [];
  }

  /** 打补丁/还原期间抑制索引重建（由 unlock-core 调用） */
  function suppress() {
    suppressUntil = Date.now() + CONFIG.SUPPRESS_WINDOW;
  }

  RK.registry = {
    start,
    stop,
    rebuild,
    scheduleRebuild,
    suppress,
    findAt,
    all() {
      return candidates.slice();
    },
    get isRunning() {
      return running;
    },
    /** 整页模式下，对新出现的候选元素自动补丁 */
    setAutoPatch(fn) {
      autoPatch = typeof fn === 'function' ? fn : null;
    },
  };
})();
