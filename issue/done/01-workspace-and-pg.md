# 工作区重构与驱动整理

## 背景与目标

将 `srv/` 改造为 Bun workspace，为 `cli/`、`lib/pg/`、`lib/gen/`、`mod/` 与 `demo/` 建立独立 `package.json`（均为 `"type": "module"`）。不保留旧版向下兼容代码，在迁移窗口明确旧目录清理清单。同时按 [JS 代码规范](../../skill/js.md) 整理 `@anydb.run/pg`，补齐现代资源释放协议、模式标识符安全守卫与摇树声明，并核验双端 `u128`、`JSONB` 及单连接跨多模式并发安全复用能力。

## 范围与接口设计

- 根工作区 `srv/package.json`：声明 `workspaces` 包含 `cli`、`lib/pg`、`lib/gen`、`mod`、`demo`，统一管理工作区测试与构建脚本。
- 各子包 `package.json` 配置（可发布包统一声明 `"sideEffects": false` 配合摇树优化）：
  - `srv/lib/pg/package.json`：保留 `@anydb.run/pg` 独立发布元数据、`"sideEffects": false` 与条件导出（`anydb`、`workerd`、`worker`、`bun`、`node`）。
  - `srv/lib/gen/package.json`：新增 `@anydb.run/gen`，配置独立发布元数据、`"sideEffects": false` 与按模块子路径导出（禁用聚合导出）。
  - `srv/cli/package.json`：新增 `@anydb.run/cli`，配置 `bin` 可执行入口、`"sideEffects": false` 与独立发布元数据。
  - `srv/mod/package.json`：新增 `@anydb.run/mod`，声明 `"sideEffects": false`，采用单包多子路径 `exports` 导出各独立业务模块。
  - `srv/demo/package.json`：设为 `"private": true`，通过 workspace 引用上述包。
- 旧代码清理清单与顺序：
  - `srv/lib/ops/`：能力迁入 `srv/cli/` 后彻底删除。
  - `srv/lib/site/` 与 `srv/src/site.js`：按新表级目录约定迁入 `srv/mod/site/` 后彻底删除。
  - `srv/src/`、`srv/web/`、`srv/worker.js` 及根目录 `dev.js`、`build.js`、`bundle.js`、`deploy.anydb.js`、`deploy.cf.pg.js`、`deploy.cf.anydb.js`：迁入 `srv/cli/` 与 `srv/demo/` 后彻底删除，不保留兼容壳或转发文件。
- `@anydb.run/pg` 现代语法、模式工具与类型整理：
  - 保留进程内 AnyDB 绑定、Cloudflare Hyperdrive 与本地 PG 的统一 `[query, end]` 接口，不破坏既有行为。
  - 补齐 `Symbol.asyncDispose` 支持，使连接与查询句柄可在新代码中直接使用 `await using` 自动释放。
  - 新增公共模式标识符守卫与引号工具函数（例如 `schemaAssert` 与 `identQuote`）：仅允许 `/^[a-z][a-z0-9_]{0,62}$/`，并禁止 PG 保留前缀 `pg_`，彻底阻止动态模式名注入；所有生成器、迁移引擎与路由层统一复用。
  - 明确单连接/单绑定跨多模式并发执行约定：AnyDB 进程内 `env.PG` 与 Cloudflare Hyperdrive 事务池均不得依赖会话级 `SET search_path`，统一由调用方传入显式限定模式名的 SQL 实现无状态安全复用。
  - 核验 `u64`、`u128`（供 `agent.hash`、`device.env_hash` 使用）以及 `JSONB`（供 `evt.val` 使用）在三端的参数绑定与结果解码一致性。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：使用 `import.meta.dirname`、`export default` 或逐项 `export const`、禁用 `class` 与聚合导出，新接口采用数组参数/返回值并导出下标常量。
- 涉及大整数 `u64` 与 `u128` 传输时，SQL 查询显式使用 `::text` 与类型转换防止 JS 浮点数精度丢失，确保 `BigInt` 与十进制字符串往返无损。
- AnyDB 进程内构建条件 `anydb` 必须仍可摇树排除所有网络驱动与 Node 内置模块。
- 旧代码清理应跟随对应模块迁移同步完成，避免仓库中长期共存两套实现。

## 验收标准

- 在 `srv/` 执行 `bun i` 正确解析全部 workspace 包的相互引用与子路径导出。
- `@anydb.run/pg` 原有单元测试、协议测试、真实 PG 测试与 `bun run size` 体积检查全部通过。
- 新增测试覆盖 `await using` 资源自动释放、`u128` 边界值往返（含 `0` 与最大 128 位无符号整数）、`JSONB` 嵌套数据读写、`schemaAssert` 非法输入拦截（含大写、连字符、引号、超长及 `pg_` 前缀）。
- 新增测试验证同一条 PG 连接或绑定并发交替查询两个独立模式（显式限定表名）时互不干扰、零串库。
- 迁移结束后确认旧目录与根目录废弃脚本已全部删除，无残留引用。
