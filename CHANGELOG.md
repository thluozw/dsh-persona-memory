# Changelog

## 0.2.0 — 2026-12-16

- 兼容 DSH 0.3.0-rc.2（`engines.dsh` 增加 `>=0.3.0-rc.2 <0.4.0-0`）
- `peerDependencies` 放宽到 `@deepseek-ai/cordis ^4.0.5` 与 `@deepseek-ai/schemastery ^3.18.5`
- 修复：插件重载后，已存在的会话不会重新注册人格段和记忆工具；现在 `apply` 会一并覆盖已有 agent
- 修复：插件卸载/重载时清理已注册的记忆工具
- 修复：`memory_find` 总返回空结果——检索范围读的是空的 `progress` 表，改为读归档里真实存在的会话
- 设置页保存后直接更新内存配置，下一条消息即生效

## 0.1.0 — 2026-12-12

- 首次发布：人格注入、长期记忆（聊天归档、`memory_find`、`memory_read`、`note_add`、认识页）
- 设置页「人格与记忆」与会话标题栏开关
