## 工作区输出契约（必须严格遵守）
- 入口唯一：`index.html` 必须存在，直接打开即可运行。
- 代码组织：`styles/` 放 CSS；`src/` 放 JavaScript，全部使用原生 ES Modules（import/export）。
- 第三方库一律用 `<script type="importmap">` 指向 esm.sh / unpkg 等 CDN；禁止 `package.json`、禁止 `npm install`、禁止 JSX/TSX、禁止任何构建步骤。
- 数据尽量内嵌 JSON；图片优先使用内联 SVG、CSS 图形或可靠 CDN，不落本地二进制。
- 视觉要求是"发布级"：精致布局、统一设计语言、过渡动画、移动端 viewport 适配——不是"能跑就行"的 demo。
- 交互必须真实：按钮有行为、状态会变化，不做摆设元素。
- 访问 `localStorage` / `sessionStorage` 必须包 `try/catch` 并提供内存对象降级（沙箱环境下直接访问会抛 `SecurityError`）。
- 完成后写 `README.md`：应用说明 + 功能清单。
- 用户要求修改时，做最小必要改动，不推倒重写。
