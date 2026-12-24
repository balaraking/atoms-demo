# 预置演示项目

本目录下每个子目录是一个可整体导入的演示项目（由 `python -m app.seed export <pid> --dest backend/seed` 生成）：

```
<project_id>/
├── project.json    # project 行 + messages（含 events_json 回放帧）+ versions 行
├── workspace/      # 生成物文件（零构建，可直接预览）
└── snapshots/v{n}/ # 各版本快照（Versions 面板的回滚用）
```

应用**首次启动且库中没有任何项目**时自动导入全部种子；之后不再打扰。
种子会随仓库公开：导出时已抹掉本机绝对路径，只导出修复完成、开箱无报错的成品。
