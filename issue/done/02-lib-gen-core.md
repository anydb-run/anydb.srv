# 拓扑解析与模块编排引擎

## 背景与目标

在 `srv/lib/gen` 实现纯 ESM JS 的模块扫描、模式重写、参数名驱动路由与依赖拓扑引擎 `@anydb.run/gen`。联合使用官方 PostgreSQL 解析器 WASM 与 `oxc-parser`（Rust 驱动的极速 JS 语法解析器，与 `site/webc/pkg/compile` 同源），输出无磁盘依赖的单模块可组合单元 `gen/mod/<模块名>.js`、静态模块注册表 `gen/mod_map.js`、总初始化脚本 `gen/init.js` 与极致摇树的扁平路由分发器 `gen/router.js`。

## 范围与接口设计

- 应用配置 `srv.conf.js` 解析：
  - `base_schema`：基础/控制模式名，默认 `'public'`，可自定义为如 `'app'` 或 `'srv_base'`，必须通过 `@anydb.run/pg` 的 `schemaAssert`。
  - 基础模式启用模块列表：支持本包子路径（如 `@anydb.run/mod/device`、`@anydb.run/mod/evt`、`@anydb.run/mod/site`）、第三方 npm 包与项目本地目录（如 `./mod/note`）。
  - 可选租户模块清单：声明允许站点在线勾选启用的模块集合（如 `@anydb.run/mod/device`、`@anydb.run/mod/evt`、`@anydb.run/mod/captcha`、`@anydb.run/mod/file`、`@anydb.run/mod/avatar`、`@anydb.run/mod/auth`、`./mod/note`）。单模式应用可留空，`base_schema` 与租户模式自然重合。
- SQL 解析器底座与模式重写：
  - 引入官方 PostgreSQL 解析器 WASM（如 `pgsql-parser` 或 `libpg-query` WASM），封装纯函数接口解析 SQL AST 并提取表名、列定义、外键 `REFERENCES` 目标、函数签名与写入目标表。
  - 表作用域约定：每张表明确归属 `base`（基础共享表，落在 `base_schema`）或 `tenant`（租户隔离表，落在目标子用户独立模式）。模块 SQL 源码（`ddl.sql`、`upgrade/`、`op/`、`trigger/`、`api/`）严禁写死模式名。
  - AST 自动重写：生成器根据表作用域将所有表、序列与函数引用编译为参数化 SQL 模板（基础表限定 `"<base_schema>"."对象名"`，租户表限定 `"<schema>"."对象名"`），并为生成的每个 PG 函数附带 `SET search_path = "<schema>", "<base_schema>", pg_catalog`。
- 基于 `oxc-parser` 的文件路由与参数名驱动中间件装配（参考 `/Users/z/rs/db/base0`）：
  - 扫描模块及应用下 `route/` 目录，文件路径直接映射为路由路径（例如 `route/auth/email/send.js` 映射为 `/auth/email/send`）。
  - 约定默认导出按 `POST` 处理，具名导出 `GET`、`POST`、`PUT`、`DELETE` 对应各自 HTTP 方法。
  - 通过 `oxc-parser` 静态提取路由导出函数的参数列表，识别保留参数并按需生成注入管线：
    - `req`：原始 `Request`。
    - `env`：Worker 环境变量与绑定。
    - `query`：当前请求复用的 PG 查询函数。
    - `schema`：当前站点模式名（经 `schemaAssert` 校验）。
    - `base_schema`：基础共享模式名。
    - `ip`：按可信代理规则解析的客户端真实 IP。
    - `device_id`、`env_id`：惰性触发 `device` 模块提取并按请求缓存，同请求共享一次查库。
    - `uid`：要求已登录，从 `auth_session` 提取当前用户编号，未登录直接短路返回 `401`。
    - `uid_or_0`：允许访客访问，未登录注入 `0`。
    - `op_id`：操作员编号，本人操作默认注入 `0`。
    - `captcha`：自动挂载一次性验证码原子查删守卫，未通过直接短路返回 `428`。
  - 非保留参数按位置顺序从请求体 JSON 数组解包传入，零对象包装开销。
- 单个模块内部扫描内容：
  - `dep.js`（可选）：导出依赖模块数组（字符串路径或包名列表）。
  - `init.js`（可选）：仅负责本模块自身的幂等初始化，接收 `(query, schema, base_schema)`。
  - `route/`（可选）：文件路由 JS 模块。
  - `pg/<表名>/`：扫描 `ddl.sql`、`upgrade/`（版本号脚本）、`op/`、`trigger/`、`api/`。
  - `pg/api/`（可选）：跨本模块多表的组合接口 SQL。
- 依赖拓扑与去重：
  - 合并模块级 `dep.js` 显式依赖与 `ddl.sql` 中 `REFERENCES` 外键引用的表级依赖（允许 `tenant` 表外键指向 `base` 表，严禁 `base` 表外键反向指向 `tenant` 表）。
  - 执行拓扑排序与环检测；若存在模块环、表级外键环或非法 `base -> tenant` 外键，报错打印完整路径。
  - 菱形依赖仅保留一次节点，并按最先满足全部前置依赖的确定性顺序排列。
- 产物输出与摇树优化：
  - 单模块编译单元 `gen/mod/<模块名>.js`：无磁盘依赖的纯 ESM JS 文件，导出模块名、依赖名数组、参数化 DDL、升级步骤、审计视图触发器与 `init.js` 引用。
  - 静态模块注册表 `gen/mod_map.js`：全字面量 `import` 组装已声明的可选租户模块，供线上按 `site_mod` 动态勾选组合初始化。
  - 应用级 `gen/init.js`：固定顺序确保 `base_schema.table_upgrade` 存在、按表拓扑序建表或逐版升级、部署审计命令视图与触发器及 SQL 函数、按模块拓扑序执行各模块幂等 `init.js`（每模块只执行一次）、同步全量事件名至 `base_schema.evt_kind`。
  - 扁平静态路由分发器 `gen/router.js`：全字面量 `import`、无动态 `import()`、无全局注册大对象、无 `class`。未在任何路由声明 `captcha` 时完全不引入验证码逻辑与 WASM；未声明 `uid` 时不引入会话查询；未启用 `site` 时不引入域名路由。可选租户模块路由自动附加极轻量的 `site_mod` 启用门禁，禁用模块对应路径返回 `404`。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：纯函数无 `class`，跨模块多值接口使用数组与导出下标常量，状态码与错误类型使用数字常量，禁用聚合导出，变量采用 `snake_case`（列表加 `_li` 后缀）。
- 实测验证所选 PG 解析器 WASM 对 `anydb_pgext` 定宽类型（`u8`、`u32`、`u64`、`u128`）与 `INSERT ... ON CONFLICT (col) DO SELECT RETURNING id` 语法的解析兼容性。
- 同一物理目录即使分别通过相对路径与包名引用，也要在拓扑图中归一化为同一节点避免重复初始化。
- 动态 SQL 拼接必须对 `schema` 与 `base_schema` 先经过 `schemaAssert` 与 `identQuote`。
- 命名保持清晰可读，不出现 `mig`、`trg` 等缩写。

## 验收标准

- 单测覆盖 `u8`/`u32`/`u64`/`u128` 建表与外键 AST 解析、无环依赖排序、菱形依赖去重与 `init.js` 单次执行。
- 单测覆盖 `oxc-parser` 对默认导出与具名方法导出保留参数的精准提取、非保留参数按位置解包与不支持解构参数语法时的清晰报错。
- 摇树构建验证：在未声明 `captcha` 参数的最小路由应用中，打包产物完全不包含 `captcha` 守卫代码与 `captcha.wasm`；在未声明 `uid` 参数时完全不包含会话查询代码。
- 单测覆盖非默认 `base_schema`（如 `srv_base`）下的 AST 模式重写结果、非法 `base -> tenant` 跨作用域外键拦截、单模块单元组合闭包计算与禁用模块 `404` 拦截。
