# Flink 流处理交互学习手册

面向流计算工程师的 Apache Flink 交互式学习手册：六个章节（带阅读进度与搜索）和两个可调参数的实验室（窗口与水位线、Watermark 步进）。

零构建、纯 HTML / CSS / JavaScript（ES Modules），不依赖任何框架、CDN、字体或图表库。

## 如何运行

ES Modules 需要通过 HTTP 访问（直接双击 `index.html` 以 `file://` 打开会被浏览器拦截）：

```bash
cd files
python3 -m http.server 8080
# 浏览器打开 http://localhost:8080
```

## 文件结构

```
files/
├── index.html          # 页面结构：顶栏、Hero、章节网格、实验室、阅读面板
├── styles/main.css     # 全部样式（按区块分段注释）
├── src/
│   ├── data.js         # 章节内容（标题、关键词、正文、代码）—— 改内容只动这里
│   ├── lab-logic.js    # 实验室的纯逻辑：窗口分配、Watermark 推进、迟到判定（无 DOM）
│   ├── lab.js          # 实验室界面：读取控件 -> 调用 lab-logic -> 画 SVG
│   ├── flow.js         # Hero 区的数据流动画图（内联 SVG）
│   ├── storage.js      # 阅读进度的安全存储（localStorage 不可用时退回内存）
│   └── app.js          # 入口：导航、搜索、卡片、阅读面板与进度
└── README.md
```

## 如何新增一章

打开 `src/data.js`，在 `chapters` 数组末尾追加一个对象：

```js
{
  id: 'my-chapter',              // 唯一标识，用于保存进度
  title: '章节标题',
  keywords: ['Flink', '关键词'],  // 用于搜索
  summary: '卡片上的两行简介。',
  minutes: 5,                    // 预计阅读时间
  takeaway: '一句话要点。',
  paragraphs: ['段落 1 ……', '段落 2 ……'],
  code: { language: 'java', caption: '代码说明', source: 'Java 代码' },
}
```

卡片、搜索、阅读面板、"已完成 x / N" 总进度都会自动更新，无需修改其他文件。

## 修改实验参数

- 事件生成、到达顺序打乱、Watermark 计算都在 `src/lab-logic.js`，函数都有注释，并可在 Node 中直接运行验证。
- 实验的滑块范围与默认值在 `index.html` 的 `<input>` 上，调整 `min` / `max` / `value` 即可。

## 运行环境说明

页面可能被嵌在沙箱 iframe 中，此时 `localStorage` 不可访问；`src/storage.js` 已对此做了兜底，进度会改为仅保存在内存中，页面功能不受影响。
