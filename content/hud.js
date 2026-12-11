/**
 * content/hud.js —— 模式提示（Shadow DOM 隔离）
 *
 * 【为什么用 Shadow DOM】
 * 直接往页面塞 div 会被站点样式污染（reset、!important、全局 .toast 规则），
 * 也会被站点脚本 querySelector 到。挂一个带 data-rk-ui 的宿主 + open shadow root，
 * 样式与结构全部隔离，且适配层会主动跳过 [data-rk-ui] 子树。
 *
 * 宿主本身 pointer-events:none，永远不拦截页面的鼠标事件。
 */
(function () {
  'use strict';

  const RK = (window.__RK__ = window.__RK__ || {});
  if (RK.hud) return;

  let host = null;
  let root = null;
  let timer = 0;

  const CSS = `
    :host { all: initial; }
    .box {
      display: flex;
      align-items: center;
      gap: 8px;
      max-width: 320px;
      padding: 9px 13px;
      border-radius: 10px;
      background: #ffffff;
      color: #1f2937;
      font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
      box-shadow: 0 6px 24px rgba(15, 23, 42, .18), 0 0 0 1px rgba(15, 23, 42, .08);
      opacity: 0;
      transform: translateY(6px);
      transition: opacity .18s ease, transform .18s ease;
    }
    .box.show { opacity: 1; transform: translateY(0); }
    .dot {
      flex: none;
      width: 8px; height: 8px;
      border-radius: 50%;
      background: #2f6feb;
    }
    .box[data-tone="off"] .dot { background: #9aa4b2; }
    .box[data-tone="warn"] .dot { background: #e5484d; }
    .txt { white-space: normal; word-break: break-word; }
  `;

  function ensure() {
    if (host && host.isConnected) return true;
    try {
      host = document.createElement('div');
      host.id = 'rk-hud-host';
      host.setAttribute('data-rk-ui', '');
      // 全部 !important，防止站点全局规则把浮层顶掉
      host.style.cssText = [
        'all: initial',
        'position: fixed',
        'right: 16px',
        'bottom: 16px',
        'z-index: 2147483647',
        'pointer-events: none',
        'display: block',
        'contain: layout style',
      ]
        .map((d) => `${d} !important`)
        .join(';');

      root = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = CSS;
      const box = document.createElement('div');
      box.className = 'box';
      box.innerHTML = '<span class="dot"></span><span class="txt"></span>';
      root.append(style, box);

      (document.body || document.documentElement).appendChild(host);
      return true;
    } catch (err) {
      host = null;
      root = null;
      return false;
    }
  }

  function hide() {
    if (!root) return;
    const box = root.querySelector('.box');
    if (box) box.classList.remove('show');
  }

  /**
   * @param {string} text 提示文案
   * @param {'info'|'on'|'off'|'warn'} tone 语气（影响圆点颜色）
   * @param {number} [duration] 毫秒
   */
  function toast(text, tone, duration) {
    if (!ensure()) return;
    const box = root.querySelector('.box');
    const txt = root.querySelector('.txt');
    if (!box || !txt) return;

    txt.textContent = text;
    box.dataset.tone = tone || 'info';
    // 强制一次重排，保证连续提示也有淡入动画
    void box.offsetWidth;
    box.classList.add('show');

    clearTimeout(timer);
    timer = setTimeout(hide, typeof duration === 'number' ? duration : 2400);
  }

  RK.hud = { toast, hide };
})();
