# 多站点模式与批量升级

一个数据库可以同时服务单个站点与大量子站点。

每个子站点拥有独立的 PostgreSQL 模式，并可在数据库中单独勾选要启用的模块。

## 基础表与租户表

表按作用域分为两类：

- `base` 作用域：落在配置文件指定的 `base_schema`，存放 `table_upgrade`、`evt_kind`、`agent`、`site`、`site_mod`、`site_host` 与 `site_login`
- `tenant` 作用域：落在每个子站点独立模式，存放 `device`、`device_env`、`captcha_issue`、`captcha_token`、`evt`、`auth_*` 与业务表

外键只允许从 `tenant` 指向 `base`，生成器会拦截反向外键。

单站点应用让基础模式与租户模式重合，业务代码保持一致。

## 站点管理与在线勾选模块

平台控制面提供站点增删改查、域名绑定与模块开关接口：

- `site` 记录站点归属用户、模式名与启停状态
- `site_host` 保存归一化域名到站点的映射，同一站点可以绑定多个域名
- `site_mod` 持久化每个站点在线勾选启用的模块
- 建站时接收用户勾选的模块列表，生成器工具函数自动补齐依赖闭包并写入 `site_mod`
- 调用无磁盘依赖的 `schemaSync(query, schema, base_schema, mod_name_li, mod_map)` 创建所需表、视图与触发器
- 后续在线追加勾选新模块时，更新 `site_mod` 并再次执行 `schemaSync`，已存在且版本最新的表保持原样，新模块自动增量建表
- 取消勾选时把 `enabled` 置为 `false` 并保留数据表，路由门禁对禁用模块路径返回 `404`

彻底销毁站点时执行 `DROP SCHEMA "<schema>" CASCADE`，并删除 `table_upgrade` 中对应记录。

## 本地自定义域名调试

在控制台创建站点并绑定 `*.anydb.local` 域名后，执行命令同步本地 hosts 并启动 HTTPS：

```sh
anydb-srv host sync
anydb-srv dev --https
```

`host sync` 只维护 `/etc/hosts` 中 `# BEGIN anydb-srv` 与 `# END anydb-srv` 之间的托管块，不改动其余记录。

访问自建站点域名时，若该站点勾选了 `auth` 与 `avatar`，访客可在该域名下独立注册、登录与裁剪头像，数据与平台账号相互隔离。

## 按域名复用同一条连接

Cloudflare Hyperdrive 事务池会复用和重置会话，AnyDB Worker 进程内 `env.PG` 没有 TCP 会话状态。

框架不使用会话级 `SET search_path`。

生成器在编译阶段用官方 PostgreSQL 解析器重写 SQL AST：

- 基础共享表重写为 `"<base_schema>"."表名"`
- 租户隔离表重写为 `"<schema>"."表名"`
- 每个生成的 PG 函数附带 `SET search_path = "<schema>", "<base_schema>", pg_catalog`

运行时模式名先经 `schemaAssert` 校验（只允许小写字母、数字与下划线，禁止 `pg_` 前缀）。

Worker 收到请求后从 `Host` 读取域名，通过带容量上限与短 TTL 的内存缓存查询 `site_host`、`site` 与 `site_mod`，得到 `[schema_name, status, enabled_mod_set]`。

随后直接复用同一个 `env.PG` 并发执行不同站点的请求，零新建连接、零额外往返。

## 跨站点差异化批量升级

先升级 `base_schema` 并同步 `evt_kind`，再联合 `site`、`site_mod` 与 `table_upgrade` 筛选存在落后表的站点：

```sh
# 默认先升基础模式，再并发升级各站点已启用模块
anydb-srv migrate

# 先单独升级基础模式
anydb-srv migrate --base-only

# 单独批量升级租户模式并指定并发度
anydb-srv migrate --tenants --concurrency 16

# 单独同步指定站点模式
anydb-srv migrate --schema site_42
```

每个站点升级前获取 PG 咨询锁避免并发冲突。

未勾选的模块不会建表或升级，已全部最新的站点直接跳过。

单个站点某张表失败只回滚该步事务并记录 `[schema_name, mod_name, table_name, from_version, to_version, err]`，其余站点继续执行，修复后重跑自动续升。
