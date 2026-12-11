/**
 * content/unlock-core.js —— 解除 / 还原（本扩展唯一会修改页面 DOM 的地方）
 *
 * 【设计原则：可逆 + 精确】
 * 每处理一个元素，先把它被改动的每一项（属性、内联样式及其优先级、祖先阻断）快照进记录，
 * 还原时逐项写回原值，而不是"删掉 disabled 就完事"。原因：
 *   - 站点可能在 disabled 属性上带值（<button disabled="disabled">），直接 remove 后
 *     还原成空串会悄悄改掉原始标记；
 *   - 站点可能已经写了内联 pointer-events: none，我们必须记住它原来的值和 !important
 *     优先级，否则鼠标移开后就还原成默认值，页面行为被我们永久污染；
 *   - 组件库常用 aria-disabled="true" + 语义类名控制样式，属性删掉会导致视觉状态错乱，
 *     所以只把 true 改成 false，保留属性本身。
 *
 * 【为什么用内联 !important】
 * 内联的 !important 声明在 CSS 层叠中优先级高于作者样式表里的 !important 规则，
 * 是唯一能稳定压过站点样式表的写法；这也是"纯 CSS 禁用（pointer-events:none）"
 * 能被解除的关键。
 *
 * 【行为边界】只改属性与样式，不 dispatch 任何事件、不点按钮、不提交表单，
 * 页面自身的业务逻辑（校验、loading、权限判断）完全不被触发。
 */
(function () {
  'use strict';

  const RK = (window.__RK__ = window.__RK__ || {});
  if (RK.unlock) return;

  /** el -> 快照记录 */
  const records = new WeakMap();
  /** 当前处于"已解除"状态的元素集合（整页模式需要遍历还原） */
  const patched = new Set();

  let busy = false;

  // 是否给被解除的元素画一个虚框提示。关掉它则完全不产生视觉差异。
  const HIGHLIGHT = true;

  function isTextEntry(el) {
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      return !['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color'].includes(t);
    }
    return el.isContentEditable === true;
  }

  /* ------------------------------------------------------------------ 快照原语 */

  function takeAttr(el, name) {
    const rec = { el, name, value: el.getAttribute(name) };
    el.removeAttribute(name);
    return rec;
  }

  function putAttr(rec) {
    if (!rec) return;
    if (rec.value === null || rec.value === undefined) rec.el.removeAttribute(rec.name);
    else rec.el.setAttribute(rec.name, rec.value);
  }

  function overrideStyle(el, prop, value) {
    const rec = {
      el,
      prop,
      value: el.style.getPropertyValue(prop),
      priority: el.style.getPropertyPriority(prop),
    };
    el.style.setProperty(prop, value, 'important');
    return rec;
  }

  function revertStyle(rec) {
    if (!rec) return;
    if (rec.value) rec.el.style.setProperty(rec.prop, rec.value, rec.priority || '');
    else rec.el.style.removeProperty(rec.prop);
  }

  /* -------------------------------------------------------------------- 解除 */

  /**
   * 解除单个元素的限制。
   * @param {Element} el 目标元素（必须是非 fieldset 的可交互元素）
   * @returns {boolean} 是否本次发生了修改
   */
  function apply(el) {
    if (!el || el.nodeType !== 1) return false;
    if (records.has(el)) return false;

    const rec = { attrs: [], styles: [], blockers: [] };
    busy = true;
    if (RK.registry) RK.registry.suppress();

    try {
      // 1) 元素自身的属性级限制
      if ('disabled' in el && el.disabled === true) rec.attrs.push(takeAttr(el, 'disabled'));
      if ('readOnly' in el && el.readOnly === true) rec.attrs.push(takeAttr(el, 'readonly'));

      if (el.getAttribute('aria-disabled') === 'true') {
        rec.attrs.push({ el, name: 'aria-disabled', value: 'true' });
        el.setAttribute('aria-disabled', 'false');
      }
      if (el.getAttribute('aria-readonly') === 'true') {
        rec.attrs.push({ el, name: 'aria-readonly', value: 'true' });
        el.setAttribute('aria-readonly', 'false');
      }
      if (el.hasAttribute('inert')) rec.attrs.push(takeAttr(el, 'inert'));

      // 2) 祖先阻断：disabled 的 fieldset 会让整棵子树不可交互，只能从祖先解；
      //    inert 同理。这是唯一会触及非目标元素的地方，且严格限于"直接阻断者"。
      let node = el.parentElement;
      let depth = 0;
      while (node && node !== document.documentElement && depth < 20) {
        if (node.hasAttribute && node.hasAttribute('inert')) {
          rec.blockers.push(takeAttr(node, 'inert'));
        } else if (node.tagName === 'FIELDSET' && node.disabled === true) {
          rec.blockers.push(takeAttr(node, 'disabled'));
        }
        node = node.parentElement;
        depth += 1;
      }

      // 3) 样式层限制。pointer-events 是可继承属性，在本元素上显式声明 auto 即可
      //    重新参与命中测试（无需改动祖先）。
      rec.styles.push(overrideStyle(el, 'pointer-events', 'auto'));
      rec.styles.push(overrideStyle(el, 'cursor', isTextEntry(el) ? 'text' : 'pointer'));
      if (HIGHLIGHT) {
        rec.styles.push(overrideStyle(el, 'outline', '2px dashed rgba(47, 111, 235, 0.95)'));
        rec.styles.push(overrideStyle(el, 'outline-offset', '1px'));
      }

      el.setAttribute('data-rk-unlocked', '');
      records.set(el, rec);
      patched.add(el);
    } finally {
      busy = false;
    }
    return true;
  }

  /* -------------------------------------------------------------------- 还原 */

  /** 把单个元素恢复到"我们动手之前"的状态 */
  function restore(el) {
    const rec = records.get(el);
    if (!rec) return false;

    busy = true;
    if (RK.registry) RK.registry.suppress();

    try {
      for (let i = rec.styles.length - 1; i >= 0; i -= 1) revertStyle(rec.styles[i]);
      for (let i = rec.attrs.length - 1; i >= 0; i -= 1) putAttr(rec.attrs[i]);
      for (let i = rec.blockers.length - 1; i >= 0; i -= 1) putAttr(rec.blockers[i]);
      el.removeAttribute('data-rk-unlocked');
    } finally {
      busy = false;
    }

    records.delete(el);
    patched.delete(el);

    // 还原后这个元素重新具备"候选资格"，让索引尽快把它的新状态收回来，
    // 否则在下一个重建周期之前，快速来回悬停会有一小段识别不到的空窗。
    if (RK.registry) RK.registry.scheduleRebuild((RK.CONFIG && RK.CONFIG.SUPPRESS_WINDOW) + 60);
    return true;
  }

  /** 还原所有（关闭总开关 / 退出整页模式 / 页面卸载前） */
  function restoreAll() {
    const list = Array.from(patched);
    let n = 0;
    for (const el of list) {
      if (restore(el)) n += 1;
    }
    patched.clear();
    return n;
  }

  /** 清理已经脱离文档的残留引用（SPA 反复渲染时防止集合无限增长） */
  function prune() {
    if (patched.size < 200) return;
    for (const el of Array.from(patched)) {
      if (!el.isConnected) {
        records.delete(el);
        patched.delete(el);
      }
    }
  }

  RK.unlock = {
    apply: (el) => {
      prune();
      return apply(el);
    },
    restore,
    restoreAll,
    isPatched(el) {
      return records.has(el);
    },
    get count() {
      return patched.size;
    },
    get busy() {
      return busy;
    },
    elements() {
      return Array.from(patched);
    },
  };
})();
