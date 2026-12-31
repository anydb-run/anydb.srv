# 审计视图触发器与双态事件编号

## 背景与目标

基于任务 02 的 SQL AST 解析、作用域重写与拓扑结果，在 `@anydb.run/gen` 中实现参考 `/Users/z/rs/db/base0` 的审计视图模式代码生成、显式模式限定的 JS 调用封装生成，以及「全局共享 `base_schema.evt_kind`、开发态导入查库、线上部署静态固化」的双态事件 ID 机制，保证一份静态打包的 `evt_id.prod.js` 在单模式与多租户全部子用户模式下通用无冲突。

## 范围与接口设计

- 审计合规静态校验：
  - 遍历所有模块的 `op/`、`trigger/`、`api/` SQL AST，提取 `INSERT`、`UPDATE`、`DELETE`、`TRUNCATE` 目标表。
  - 底层基础设施表与短期安全凭据表列入静态审计白名单，允许按模块职责直接读写且不进入 `evt` 审计日志（避免递归写入或泄露一次性密文）：
    - 基础设施表：`table_upgrade`、`agent`、`device`、`device_env`、`evt_kind`、`evt`。
    - 短期安全凭据表：`captcha_issue`、`captcha_token`、`auth_code`。
  - 业务写入表（含 `file_obj`、`file_ref`、`file_quota`、`avatar`、`auth_user`、`auth_contact`、`auth_session`、`site`、`site_mod`、`site_host`、`site_login` 等）均属受审计范围，禁止在 `api/` 或 `trigger/` 中绕过 `op/` 直接裸写。
  - 业务写入 `op/` 函数须声明接收 `evt_id u64` 参数并写入对应业务表外键列（或显式标注无需业务表外键的纯日志动作）。
- 参数化审计命令视图与触发器生成：
  - 为每个 `pg/<表名>/op/<动作>.sql` 自动生成目标模式参数化的审计命令视图（例如 `"<schema>".evt_cmd_<模块>_<表名>_<动作>`）与 `INSTEAD OF INSERT` 触发器 SQL。
  - 触发器执行链路：读取传入的 `kind_id`、`uid`、`op_id`、`env_id` 与载荷 `JSONB`，先向 `"<schema>".evt`（其中 `kind_id` 外键指向 `"<base_schema>".evt_kind(id)`）插入一条记录并通过 `RETURNING id` 取得 `evt_id`，再在同一事务内调用对应 `"<schema>".op_...` 函数传入 `evt_id` 与业务参数写入业务表。
  - 对未启用事件或参数不匹配的写入在生成阶段直接报错。
- 显式模式限定的现代 JS 调用封装生成：
  - 解析 `api/*.sql` 与审计命令视图的 PG AST 参数类型与返回值类型（标量、单行 `OUT` 参数或 `RETURNS TABLE` 集合）。
  - 为每个模块生成调用封装 JS 文件（输出至 `gen/`），底层统一使用 `@anydb.run/pg/sql` 并经 `schemaAssert` + `identQuote` 构造显式 `"<schema>".对象名` SQL，零 `SET search_path` 会话依赖与额外往返。
  - 每个生成函数统一接受 `(query, schema, ...业务参数)`（单模式应用默认传入 `base_schema`），同时导出按规范使用 `.bind` 绑定 `query` 与 `schema` 的纯函数组合辅助工具，禁止生成 `class`。
  - 自动生成 `u64`/`u128` 列解析声明（如 `['id', BigInt]`），防止精度丢失。
- 双态事件 ID 机制（全局 `base_schema.evt_kind` 保证多模式编号一致）：
  - 事件命名约定：默认按 `<模块名>.<表名>.<动作>` 自动收集全量事件名（涵盖基础模式与所有可选租户模块），去重后按字典序排序。
  - 开发态产物 `gen/evt_id.dev.js`：模块导入时连接本地开发 PG（使用顶层 `await` 与 `await using`），向 `"<base_schema>".evt_kind` 幂等写入并查询真实 `id`，导出对应数字/BigInt 常量。
  - 部署态静态生成器：在迁移与 `init.js` 完成后连接目标 PG，向 `"<base_schema>".evt_kind` 幂等写入并查出全部 `id`，输出纯静态常量 JS 文件 `gen/evt_id.prod.js`（仅包含 `export const EVT_... = ...` 常量定义，不含任何数据库连接或查询代码）。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：生成的所有 JS 代码均平铺位置参数、返回标量或数组（多列行直接按数组顺序返回并导出列下标常量）、用 `.bind` 偏应用绑定 `query`/`schema`、禁用 `class` 与聚合导出，变量用 `snake_case`，常量用 `UPPER_SNAKE_CASE`。
- 事件载荷 `val` 统一采用 `JSONB`，在生成的 `INSTEAD OF INSERT` 触发器中通过 `jsonb_build_object(...)` 构建，严禁记录密码、令牌、验证码明文。
- 业务与封装代码统一从约定导入点引入事件 ID，由构建配置决定解析到 `evt_id.dev.js` 还是 `evt_id.prod.js`，业务源码零环境分支判断。
- 命名清晰直观，严禁将 `trigger` 缩写为 `trg`。

## 验收标准

- 静态校验单测精准拦截 `api/` 绕过 `op/` 裸写业务表以及 `op/` 缺少 `evt_id` 外键关联的情况，同时放行白名单中的基础设施表与短期安全凭据表。
- 在真实 PG 上创建独立 `base_schema` 与两个子用户模式，验证两者共用同一份静态 `evt_id.prod.js` 写入各自 `evt` 表与业务表，业务表 `evt_id` 外键准确且零串库，事务回滚时同时回滚。
- 验证 `gen/evt_id.dev.js` 在模块导入时自动写入并读出 `base_schema.evt_kind` 正确事件 ID，重复导入幂等。
- 验证 `gen/evt_id.prod.js` 为纯静态常量文件，不含任何 `evt_kind` 查询语句或数据库导入。
