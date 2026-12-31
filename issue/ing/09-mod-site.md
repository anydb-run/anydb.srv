# 网站业务模块重构与兼容验收

## 背景与目标

将原 `srv/lib/site/` 与 `srv/src/site.js` 彻底按新架构迁入 `srv/mod/site/`，升级为支持「站点增删改查、单站多域名绑定、在线勾选启用模块落库、按域名复用同一连接切换模式」以及「按需签发独立 PG 直连角色」的标准控制面模块。同时合并原 `02-postgres.md` 中仍适用于新架构的 PostgreSQL 角色、权限与触发器兼容验收项。

## 范围与接口设计

- 模块依赖：`srv/mod/site/dep.js` 导出 `['../evt']`，形成 `device -> evt -> site` 清晰依赖链。
- 控制面表（全部为 `base` 作用域，落在 `base_schema`）：
  - `pg/site/`：维护站点记录，含 `id u64 PRIMARY KEY`、`owner_id u64 NOT NULL`、`name TEXT NOT NULL DEFAULT ''`、`schema_name TEXT NOT NULL UNIQUE`（经 `schemaAssert` 校验）、`status u8 NOT NULL DEFAULT 1`（`1` 启用、`0` 停用）、`evt_id u64 NOT NULL REFERENCES evt(id)`。
  - `pg/site_mod/`：维护每个站点在线勾选启用的模块集合，列 `(site_id u64 NOT NULL REFERENCES site(id) ON DELETE CASCADE, mod_name TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT true, evt_id u64 NOT NULL REFERENCES evt(id), PRIMARY KEY (site_id, mod_name))`。
  - `pg/site_host/`：维护归一化域名 `host`（唯一覆盖索引）到 `site_id` 的映射及 `evt_id u64 NOT NULL REFERENCES evt(id)`，支持单站绑定与解绑多个域名。
  - `pg/site_login/`：按需登记外部直连签发的 PG 登录角色名、所属站点与 `role_oid`（不保存明文密码），含 `evt_id u64 NOT NULL REFERENCES evt(id)`。
- 站点增删改查与多域名路由（全部声明 `uid` 并校验 `owner_id = uid`）：
  - `route/site/list.js`：列出当前用户站点及其绑定域名列表、已启用模块列表。
  - `route/site/create.js`：创建站点（自动分配唯一 `schema_name`）、写入初始域名（`site_host`）与勾选模块（`site_mod`，经依赖闭包补齐前置模块如 `device`/`evt`/`captcha`/`file`），调用无磁盘依赖的 `schemaSync(query, schema_name, base_schema, mod_name_li, mod_map)` 初始化所选模块。
  - `route/site/update.js`：修改站点名称、启停状态，变更即时失效域名缓存。
  - `route/site/mod.js`：在线新增勾选或取消勾选模块；新增时更新 `site_mod` 并调用 `schemaSync` 增量建表；取消时将 `enabled` 置为 `false` 并保留数据表，主动失效域名缓存。
  - `route/site/host/add.js`、`route/site/host/rm.js`：为同一站点绑定或解绑多个自定义域名，校验域名格式与唯一性，即时失效域名缓存。
  - `route/site/rm.js`：彻底删除站点（`DROP SCHEMA "<schema_name>" CASCADE`、清理 `table_upgrade` 对应 `schema_name` 行并删除 `site` 记录，主动失效域名缓存）。
- Worker 按域名切模式与模块门禁路由（`src/hostRoute.js`）：
  - 接收 `(query, base_schema, request, opt_li)`，提取并归一化请求 `Host`（去端口、转小写、校验合法字符）。
  - 通过带容量上限与短 TTL 的内存 `Map` 缓存查询 `base_schema.site_host`、`base_schema.site` 与 `base_schema.site_mod`，缓存项为 `[schema_name, status, enabled_mod_set]`。
  - 命中的 `schema_name` 再次执行 `schemaAssert`，校验站点启用后直接复用同一个 `env.PG` 绑定执行业务路由，并检查目标路由所属模块是否存在于 `enabled_mod_set`，未启用返回 `404`。
  - 平台主域名未匹配租户 `site_host` 时路由至 `base_schema`，供平台用户登录与管理自己的站点。
- 站内示例表与升级演示（`tenant` 作用域）：保留并按表级目录拆分 `app_user`、`app_user_email` 的 `ddl.sql` 与 `upgrade/2.js`。
- 清理旧代码：完成迁移后彻底删除原 `srv/lib/site/` 与 `srv/src/site.js`。
- 原 `02-postgres.md` 合并验收项（只在 PG 层核对与修复，业务模块不复制权限副本）：
  - 外部直连角色与隔离：每站只读组 `_ro` 与读写组 `_rw`、多登录角色签发、模式隔离、默认 `search_path = "<schema>", "<base_schema>"`（仅对 `base_schema.evt_kind` 与 `base_schema.agent` 授予受控最小权限）、未来表默认授权、密码重置、旧连接断开（`pg_terminate_backend`）、同名新角色 OID 校验防护。
  - 触发器语义：`INSTEAD OF INSERT` 审计视图触发器及表级触发器覆盖模式访问、目标表与引用表权限、函数执行权、组继承、行改写与权限撤销。
  - 已知差异追踪与核对清单：

| 范围 | 当前差异行为 | 后续验收目标 |
| --- | --- | --- |
| `pg_auth_members` | 成员关系 OID 由角色与成员编号计算存在碰撞，暂不支持 `WITH ADMIN OPTION` | 独立持久化成员关系编号，区分多个授权人，验证转授与级联撤销 |
| `pg_authid`、`pg_shadow` | 普通账号查询返回空结果，管理员也无法看到口令校验值 | 对照原生权限检查，普通账号应返回 `42501`，管理员可见范围单独评估 |
| `pg_db_role_setting` | 支持按库设置默认角色与 `search_path`，尚不支持按库保存超时 | 验证同一用户在两库的配置相互独立，`RESET` 不修改全局配置 |

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：模块接口禁用对象，多值返回采用数组并导出下标常量，无 `class`，禁止在 `evt.val` 或日志中输出密码与连接串。
- 所有写操作均校验 `owner_id = uid`，防止跨用户越权修改或删除他人站点与域名。
- 域名缓存必须设置上限防止恶意随机 `Host` 导致内存膨胀。

## 验收标准

- 验证完整站点生命周期：创建站点并绑定多个域名 -> 修改名称与停用 -> 恢复启用 -> 在线追加勾选 `auth`、`avatar` 增量建表 -> 取消勾选后路由即时返回 `404` -> 删除站点后模式与 `table_upgrade` 记录均已清理。
- 验证跨用户越权增删改查他人站点与域名被拒绝。
- Docker 原生 PostgreSQL 与空白 AnyDB PG 实例通过角色隔离、授权、密码重置、断连与 OID 防护测试，PG 目录差异项完成复核。
- 每次站点、域名、模块勾选与角色变更均产生唯一 `evt` 记录且绑定 `evt_id` 外键。

## 当前进展

已完成 `srv/mod/site` 全部代码迁移、旧 `srv/lib/site` 与 `srv/src/site.js` 清理，并通过 Docker PG19 完整生命周期、跨用户越权拦截、多域名缓存门禁、外部读写角色隔离与密码重置断连测试。剩余待验收项为 AnyDB PG 引擎系统目录差异复核（`pg_auth_members`、`pg_authid`、`pg_db_role_setting`）。
