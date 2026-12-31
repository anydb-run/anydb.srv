# 核心底座模块 device 与 evt

## 背景与目标

参考 `/Users/z/rs/db/base0/mod/iam` 与 `/Users/z/rs/db/base0/mod/audit` 的存储对齐与变更留痕设计，建立单包多子路径导出的 `srv/mod/`（`@anydb.run/mod`），落地两个核心底座模块：`device` 与 `evt`。结合多模式分层约定，将全局可复用的字典表放入 `base` 作用域共享省空间且保证事件编号一致，将设备凭据、环境快照与操作日志放入 `tenant` 作用域按子用户完全隔离，并对接任务 02 的 `oxc-parser` 参数注入契约。

## 范围与接口设计

- 包结构与子路径导出 `srv/mod/package.json`：
  - `"name": "@anydb.run/mod"`，`"type": "module"`，`"sideEffects": false`，通过 `exports` 按子路径导出 `./device`、`./evt`、`./captcha`、`./auth`、`./site` 的约定文件，避免多包发布负担。
- 模块 `srv/mod/device`（无前置业务依赖，独立处于拓扑最底层）：
  - `pg/agent/ddl.sql`（`base` 作用域，跨租户全局共享 User-Agent 字典表，16 字节 `u128` 置前优化行对齐）：
    - 列：`hash u128 NOT NULL`、`id u64 NOT NULL PRIMARY KEY`、`val TEXT NOT NULL`。
    - 索引：`UNIQUE INDEX agent_hash_uidx ON agent (hash) INCLUDE (id)`，支持按 128 位哈希覆盖索引查询与原子 `ON CONFLICT (hash) DO SELECT RETURNING id`。
  - `pg/device/ddl.sql`（`tenant` 作用域，客户端设备凭据表）：
    - 列：`id u64 NOT NULL PRIMARY KEY`、`env_hash u128 NOT NULL DEFAULT 0::u128`、`env_id u64 NOT NULL DEFAULT 0::u64`、`token BYTEA NOT NULL`（32 字节随机值，置于长期 `HttpOnly` Cookie）。
    - 索引：`UNIQUE INDEX device_token_uidx ON device (token) INCLUDE (id, env_id, env_hash)`，热路径走索引覆盖扫描。
  - `pg/device_env/ddl.sql`（`tenant` 作用域，设备环境变更留痕表）：
    - 列：`env_hash u128 NOT NULL`、`id u64 NOT NULL PRIMARY KEY`、`device_id u64 NOT NULL REFERENCES device(id)`、`agent_id u64 NOT NULL REFERENCES agent(id)`（跨模式指向 `base_schema.agent(id)`）、`ts u64 NOT NULL`、`ip INET`、`tz TEXT NOT NULL DEFAULT ''`、`lang TEXT NOT NULL DEFAULT ''`。
    - 索引：按 `(device_id, ts DESC, id DESC)` 建立查询索引，方便按设备追溯环境变更历史。
  - `src/` 环境提取与惰性注入纯函数：
    - 统一接收 `(query, schema, base_schema, request, opt_li)`，无会话级 `SET search_path` 依赖。
    - 解析客户端 IP（按可信代理开关顺序读取 `CF-Connecting-IP`、`X-Real-IP`、`X-Forwarded-For`）、时区、语言与 User-Agent（截断超长 UA，如 1024 字节）。
    - 计算 `ua_hash` 与 `(ip, tz, lang, ua_hash)` 聚合 `env_hash`。
    - 比对 `device.env_hash`：完全一致时零写入直接返回 `[device_id, env_id, set_cookie]`；不一致时幂等入库 `base_schema.agent`（按需），向目标 `schema.device_env` 追加新记录并更新 `schema.device`。
    - 缺失或无效 Cookie 时生成 32 字节随机 `token` 注册新设备，并在返回值 `set_cookie` 槽位给出待写入响应头的 `HttpOnly; SameSite=Lax; Path=/` Cookie 串。
    - 对接 `oxc-parser` 生成的路由分发器：仅当路由参数声明 `device_id`、`env_id`、`uid` 或 `captcha` 时才按需调用提取，结果按单次请求缓存复用，未声明时不触发任何数据库查询。
- 模块 `srv/mod/evt`（`dep.js` 导出依赖 `['../device']`）：
  - `pg/evt_kind/ddl.sql`（`base` 作用域，全局唯一事件名称字典表）：
    - 列：`id u64 NOT NULL PRIMARY KEY`、`val TEXT NOT NULL`。
    - 索引：`UNIQUE INDEX evt_kind_val_uidx ON evt_kind (val) INCLUDE (id)`，保证全平台所有子用户模式共享同一套事件编号。
  - `pg/evt/ddl.sql`（`tenant` 作用域，核心操作日志表）：
    - 列：`id u64 NOT NULL PRIMARY KEY`、`kind_id u64 NOT NULL REFERENCES evt_kind(id)`（指向 `base_schema.evt_kind(id)`）、`uid u64 NOT NULL DEFAULT 0::u64`、`op_id u64 NOT NULL DEFAULT 0::u64`、`env_id u64 REFERENCES device_env(id)`（系统内部任务为 `NULL`）、`ts u64 NOT NULL`、`val JSONB NOT NULL DEFAULT '{}'::jsonb`。
    - 索引：时间范围 `(ts ASC, id ASC)`、用户时间线 `(uid, ts DESC, id DESC)`、事件类型 `(kind_id, ts DESC, id DESC)`、操作员部分索引 `(op_id, ts DESC, id DESC) WHERE op_id > 0`、环境追溯部分索引 `(env_id, ts DESC, id DESC) WHERE env_id IS NOT NULL`。
  - `pg/evt/api/`：提供接受 `(query, schema, base_schema, ...)` 的按 `uid`、`op_id`、`kind_id`、`env_id` 与时间范围分页查询接口，关联 `schema.device_env` 与 `base_schema.agent` 还原当时 IP 与 UA。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：模块接口与返回值全部采用数组并导出下标常量，无 `class`，无聚合导出，命名简洁可读。
- `agent`、`device`、`device_env`、`evt_kind`、`evt` 属于底座基础设施表，明确声明于生成器的底层白名单中，避免审计视图自身递归触发事件写入。
- 单模式应用下 `schema` 与 `base_schema` 指向同一模式，表结构与查询路径零分支变化。
- `evt.val` 使用 `JSONB` 保证日志直接可读可检索，严禁写入密码、令牌等敏感凭据。
- `device` 模块与 `evt` 模块之间严禁反向依赖，保持 `device -> evt` 单向拓扑无环。

## 验收标准

- 通过 `@anydb.run/gen` 完成 `device` 与 `evt` 拓扑解析与跨模式模板生成，无循环依赖。
- 在真实 PG 上验证同一设备相同环境连续请求仅产生 1 条 `device_env` 记录（后续请求零写入）。
- 验证更换 IP、UA、时区或语言后自动追加新 `device_env` 并更新 `device.env_id`，旧 `evt` 记录仍精确指向变更前的环境快照。
- 验证两个独立子用户模式收到相同 UA 请求时共享 `base_schema.agent` 单行记录，而 `device`、`device_env` 与 `evt` 完全隔离；删除其中一个子用户模式不影响另一个子用户。
- 验证路由未声明 `device_id`/`env_id` 时零查库，声明时单请求内只提取一次并正确附带 `Set-Cookie`。
