# 网页禁用元素解除 · Web Unlock Tool

> Microsoft Edge / Chrome（Manifest V3）扩展：**鼠标悬停即解除**网页控件的
> `disabled` / `readonly` / `aria-disabled` / `pointer-events: none` 限制，让按钮可点、
> 输入框可编辑。不自动点击、不提交表单、不改动无关元素、不干预页面业务逻辑。

[![Release](https://img.shields.io/github/v/release/YXuuan/html-disable-unlock-tool?label=release)](https://github.com/YXuuan/html-disable-unlock-tool/releases)
[![License](https://img.shields.io/github/license/YXuuan/html-disable-unlock-tool)](LICENSE)
![Manifest](https://img.shields.io/badge/manifest-v3-blue)
![Platform](https://img.shields.io/badge/platform-Edge%20%7C%20Chrome-lightgrey)

![效果演示](docs/demo.png)

*图示：悬停到「纯 CSS 禁用」的按钮上，元素即时解除限制并显示蓝色虚线框提示（右下角为状态提示浮层）。*

---

## 功能

| 能力 | 说明 |
| --- | --- |
| 悬停解除 | 鼠标落在被禁用元素上即时解除，移开立刻还原（带原值快照，逐项写回） |
| 覆盖类型 | `disabled` 按钮/输入框/下拉/`option`、`readonly` 输入框与文本域、`aria-disabled` / `aria-readonly`、`inert`、`pointer-events: none` 的纯 CSS 禁用、`disabled fieldset` 内的控件 |
| 整页模式 | 右键菜单「整页解除限制（本页）」或快捷键 `Alt+Shift+X`，一次性处理当前页全部可识别控件，再触发即整体还原 |
| 状态可见 | 工具栏图标两套（灰锁/蓝开锁）+ 标题文案 + `ON` 角标，三重状态信号 |
| 零侵入 | 全程不派发 `click` / `submit` / `dispatchEvent`，页面原有校验、loading、权限判断完全不被触发 |

## 安装

### 方式一：下载 Release（推荐）

1. 到 [Releases](https://github.com/YXuuan/html-disable-unlock-tool/releases/latest) 下载 `html-disable-unlock-tool-v1.0.0.zip`；
2. 解压到任意**不会被删除**的目录（扩展会被浏览器长期引用该路径）；
3. 打开 `edge://extensions/`（Chrome 为 `chrome://extensions/`），开启「开发人员模式」；
4. 点「加载解压缩的扩展」，选择解压后**含 `manifest.json` 的那一层**目录。

### 方式二：从源码加载

```bash
git clone https://github.com/YXuuan/html-disable-unlock-tool.git
```

同上第 3、4 步，选择仓库根目录即可（`dev/`、`tools/` 不参与运行）。

## 使用

| 操作 | 效果 |
| --- | --- |
| 点击工具栏图标 | 开 / 关悬停解除模式，图标、标题、角标同步变化 |
| 开启后悬停被禁用元素 | 该元素解除限制，蓝色虚线框标识；移开立即还原 |
| 右键 →「整页解除限制（本页）」 | 一次处理当前页所有可识别控件 |
| 右键 →「恢复本页限制」 | 整体还原 |
| `Alt+Shift+X` | 整页解除 / 恢复（开关式，可在 `edge://extensions/shortcuts` 改键） |

整页模式**只有上述显式入口**，不存在自动全页解除路径；页面导航时自动清空，不跨页残留。

## 工作原理

### 1. 用坐标矩形索引识别悬停目标，而不是事件冒泡

最直觉的 `e.target.closest('button')` 在这类需求上必然失效：

- `disabled` 表单控件在 Chromium 中**不派发鼠标事件**，事件落到父元素；
- `pointer-events: none` 的元素**不参与命中测试**，`elementFromPoint` 永远返回它的父级。

因此 `content/selector-adapter.js` 自行维护「当前处于禁用态」的元素索引，鼠标移动时用
**矩形包含关系**反查目标，并叠加遮挡校验（光标真正命中的元素须与候选存在包含关系），
避免「隔着遮罩解除下面的按钮」。索引由 `MutationObserver` 防抖重建，矩形在命中时才求，
滚动无需重建。

### 2. 解除是「快照 + 逐项还原」

- 记录属性原值（`disabled="disabled"` 这类带值写法不会被还原成空串）；
- 记录内联样式的**原值与 `!important` 优先级**，还原时写回而非删除（站点自己写了
  `style="pointer-events:none"` 时，删掉等于永久污染页面）；
- `aria-disabled` 只从 `true` 改为 `false`，保留属性本身 —— 组件库常以
  `[aria-disabled="true"]` 控制样式，删属性会导致视觉状态错乱。

样式覆盖一律使用**内联 `!important`**：在 CSS 层叠中它是唯一能稳定压过作者样式表
`!important` 规则的写法。

### 3. 状态真源与图标同步

| 状态 | 位置 | 理由 |
| --- | --- | --- |
| 总开关 | `chrome.storage.local` | Service Worker 随时被回收，模块变量不可作真源；内容脚本经 `storage.onChanged` 被动跟随 |
| 整页状态 | `chrome.storage.session`（按 tabId） | 临时、按页隔离、不落盘、导航即清 |
| 单元素原状 | 内容脚本 `WeakMap` | 随文档消亡，无跨页残留 |

图标与标题由 `storage` 变更驱动，而非写在点击回调里 —— 任何入口都不会让图标与真实状态跑偏。

## 项目结构

```
manifest.json                  MV3 清单：权限、action、命令、内容脚本装配顺序
background/service-worker.js   状态真源 + 图标同步 + 消息中枢 + 命令与右键菜单
content/selector-adapter.js    适配层：禁用判定、候选索引、坐标命中
content/unlock-core.js         解除与还原：属性/样式快照，逐项写回
content/hud.js                 模式提示浮层（Shadow DOM 隔离）
content/main.js                入口：悬停调度、状态同步、整页模式、消息处理
icons/                         开 / 关两套 16·32·48·128 图标
dev/                           验收脚本与测试夹具（不参与扩展运行）
tools/make_icons.py            图标生成脚本
```

`content_scripts.js` 的加载顺序不可调换（适配层 → 解除/还原 → 提示 → 入口），
`service-worker.js` 中兜底注入的 `CONTENT_FILES` 必须与之一致。

## 验收

手动清单见文末「快速自检」。自动化脚本需要本机 Edge 与 Node：

```bash
npm i -D playwright     # 只装驱动，不下载浏览器（脚本使用 channel: 'msedge'）
node dev/e2e.mjs        # 也可指定目录：node dev/e2e.mjs ./build
```

脚本自起本地静态服务托管 `dev/fixture.html`，用 Edge 真实加载扩展并派发鼠标移动。
**当前实现实测 27/27 通过**，覆盖：

- `disabled` 按钮、`readonly` input/textarea、`disabled` select
- 纯 CSS 禁用（`pointer-events:none` + 类名，无 `disabled` 属性）
- `aria-disabled` 容器、`disabled fieldset` 内控件
- 原地抖动 12 次不闪烁、移开立即还原
- 非目标元素零改动、全程零 click、用户点击才执行原 `onclick`
- 整页解除 / 还原（内联样式无残留）

### 快速自检

1. 加载扩展，图标为灰色、无角标；
2. 点图标 → 变蓝 + `ON`；悬停禁用按钮 → 出现虚线框且可点；移开恢复；
3. 悬停 `readonly` 输入框 → 可输入；移开后恢复只读，**已输入内容不会被回滚**；
4. 右键整页解除 → 全页解锁；再点恢复 → 全部还原；
5. 关闭开关 → 页面回到原状；刷新页面 → 整页状态不残留。

## 能力边界

- **不进入 Shadow DOM**：`querySelectorAll` 不下钻 shadow root，Web Components 内部控件无法识别；
- **纯 canvas / 自绘控件无解**：没有 DOM 元素即谈不上解除；
- **不解除服务端校验**：前端放开了，后端该拒绝的仍会拒绝；
- **`disabled fieldset` 有连带效果**：解除它会让其下所有控件同时可用（否则目标根本无法交互），
  这是唯一触及非目标元素之处，移开即整体还原；
- 受限页面不可用：`edge://`、扩展商店、PDF 阅读器内部等，浏览器禁止注入。

## 合规说明

- 仅处理用户**已在本机页面上看到**的元素，不读取 Cookie、不接触账号凭据；
- 无任何网络请求，所有逻辑在本地执行，不上传页面数据；
- 不批量构造请求、不绕过付费墙、不做验证码或风控绕过、不自动提交表单；
- 权限最小化：仅 `storage` / `activeTab` / `scripting` / `contextMenus`，
  刻意不申请 `host_permissions`（内容脚本经 manifest `matches` 声明式注入）。

> 用于绕过他人系统的访问控制（例如强行提交本不该提交的操作）不属于本工具的正当用途。

## 版本记录

### v1.0.0

- 悬停解除：`disabled` / `readonly` / `aria-disabled` / `aria-readonly` / `inert` /
  `pointer-events: none` / `disabled fieldset` 后代
- 整页解除与整体还原（右键菜单 + `Alt+Shift+X`）
- 状态快照与原值精确还原，内联样式零残留
- 图标 / 标题 / 角标三重状态指示，由 `storage` 变更驱动
- 内容脚本缺失时自动补注入（activeTab 授权范围内）

## License

[MIT](LICENSE)
