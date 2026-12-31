# srv 架构重构任务清单

面向 Cloudflare Workers 与 AnyDB Worker 的统一后端框架重构计划。支持单模式应用与多租户独立模式应用共用同一套模块与生成产物，支持站点增删改查、多域名绑定、在线勾选启用模块落库、跨节点无状态验证码、SHA-256 直传 S3 对象存储、原图坐标存库与 2x AVIF 反代裁剪、WebC 后端无关 `.api` 组件对接，不使用 Wrangler 工具链，通过 `@anydb.run/pg` 屏蔽双端 PostgreSQL 差异，不保留旧版向下兼容。所有 JS 代码均遵循 [JS 代码规范](../skill/js.md)，使用教程见 [中文教程](../doc/zh/README.md)，本地开发环境见 [sslops/docker](../sslops/docker/README.md)。

## 工作区目录结构

重构后 `srv/` 采用 Bun workspace 管理，各子目录均配置独立 `package.json` 且启用 `"type": "module"`：

```text
srv/
├── cli/         # @anydb.run/cli：独立可发布命令行（init、dev、gen、migrate、build、deploy、cert、host）
├── docker/
│   └── pg_rustfs/ # 本地 PG + RustFS + imgproxy + Nginx 2x AVIF 反代开发环境
├── lib/
│   ├── pg/      # @anydb.run/pg：跨平台 PostgreSQL 驱动（AnyDB Worker、Cloudflare Hyperdrive、本地 PG）
│   └── gen/     # @anydb.run/gen：PG AST 与 oxc-parser 代码生成器
├── mod/         # @anydb.run/mod：单包多子路径导出的业务模块集
└── sslops/      # 私有 SSLOps 证书管理与用户触发器 Worker 演示项目
```

除 `sslops/` 为私有项目外，`@anydb.run/pg`、`@anydb.run/gen`、`@anydb.run/cli` 与 `@anydb.run/mod` 均支持独立发布并声明 `"sideEffects": false` 配合摇树优化。

## 模块拆分与依赖关系

每个业务模块按单一职责拆分，无循环依赖，可按 `site_mod` 在线勾选组合：

- `device`（无依赖）：`base` 共享表 `agent` + `tenant` 隔离表 `device`、`device_env`
- `evt`（依赖 `device`）：`base` 共享表 `evt_kind` + `tenant` 隔离表 `evt`
- `captcha`（依赖 `device`）：`tenant` 隔离表 `captcha_issue`、`captcha_token`，跨节点无状态核验与 `captcha` 参数 `428` 守卫
- `file`（依赖 `evt`）：`tenant` 隔离表 `file_obj`、`file_ref`、`file_quota`，纯 WebCrypto S3 SigV4 预签名直传、SHA-256 秒传去重与配额触发器
- `avatar`（依赖 `evt`、`file`）：`tenant` 隔离表 `avatar(uid, hash, x, y, size, evt_id)`，存原图二进制 SHA-256 hash 与像素裁剪框，配合 2x AVIF 反代裁剪缓存
- `auth`（依赖 `evt`、`captcha`）：`tenant` 隔离表 `auth_user`、`auth_contact`、`auth_session`、`auth_code`，开发态发邮件 `console.log`，涉邮件路径声明 `captcha` 自动弹窗
- `site`（依赖 `evt`）：`base` 控制面表 `site`、`site_mod`、`site_host`、`site_login`，站点增删改查、多域名绑定、在线勾选模块与外部 PG 角色管理

## 核心设计约定

1. 哈希选型：Cloudflare Workers 与主流浏览器的 `crypto.subtle` 均不支持 SHA-3，统一采用硬件加速的 `SHA-256`（32 字节二进制存 PG `BYTEA`，43 字符 `base64url` 作对象键，与 S3 SigV4 `x-amz-content-sha256` 校验天然一致）。
2. 头像与图片处理：数据库仅存原图二进制 `hash` 与原图像素裁剪框 `[x, y, size]`（对齐 WebC `ImgCrop`），调整裁剪框不重传原图。Nginx + imgproxy 反向代理层按白名单宽度固定输出高清屏 2x 有损 AVIF（`/img/<hash>/<x>-<y>-<size>/<w>.avif`）并永久 `immutable` 缓存，不提供 DPI 参数。
3. WebC 后端无关拆分：核心 UI 组件（`Auth`、`UserConf`、`ImgCrop`、`Captcha`）保持无后端耦合，接口调用统一拆分到独立 `<组件名>.api` 组件（`Captcha.api`、`Auth.api`、`UserConf.api`、`Site.api`）。
4. 可配置模式与按站点勾选模块：`mod.js` 声明 `SCHEMA`、`BASE` 与 `SITE`；`base_schema.site_mod` 持久化每个站点在线勾选的模块集合，`schemaSync` 增量建表，`tenantUpgradeBatch` 仅升级各站点已启用模块。
5. 文件路由、参数注入与摇树：`@anydb.run/gen` 通过 `oxc-parser` 扫描 `route/` 导出函数参数，自动装配 `req`、`env`、`query`、`schema`、`base_schema`、`ip`、`device_id`、`env_id`、`uid`（未登录 `401`）、`uid_or_0`、`op_id`、`captcha`（未通关 `428`），输出静态扁平 `gen/router.js`。
6. 本地多域名 HTTPS：`@anydb.run/cli` 提供 `cert`（生成通配符证书并 `sudo` 安装/移除系统根证书）与 `host`（托管块 `sudo` 同步 `/etc/hosts`），配合 `dev --https` 与 `sslops/docker/` 在本地直接通过自定义域名调试。

## 任务清单

| 编号 | 状态 | 任务卡片 | 所属包 | 前置依赖 | 核心交付 |
| --- | --- | --- | --- | --- | --- |
| 01 | 已完成 | [工作区重构与驱动整理](done/01-workspace-and-pg.md) | `@anydb.run/pg` 与根工作区 | 无 | Bun workspace、`"sideEffects": false`、`await using`、`u128`/`JSONB`、`schemaAssert` |
| 02 | 已完成 | [拓扑解析与模块编排引擎](done/02-lib-gen-core.md) | `@anydb.run/gen` | 01 | PG AST 模式重写、`oxc-parser` 路由参数扫描、`gen/mod/*.js`、`gen/router.js` 摇树生成 |
| 03 | 已完成 | [审计视图触发器与双态事件编号](done/03-lib-gen-evt-and-sql.md) | `@anydb.run/gen` | 02 | `base_schema.evt_kind` 共享、参数化视图触发器、安全表白名单与双态事件编号 |
| 04 | 已完成 | [按表细粒度升级引擎与防漂移校验](done/04-table-upgrade-engine.md) | `@anydb.run/gen` | 02 | 三键 `table_upgrade`、`schemaSync` 增量同步、按 `site_mod` 差异化批量升级与防漂移校验 |
| 05 | 已完成 | [核心底座模块 device 与 evt](done/05-mod-device-and-evt.md) | `@anydb.run/mod` | 03、04 | `base`/`tenant` 表划分、环境变更留痕、参数惰性注入与 `evt` 日志查询 |
| 06 | 已完成 | [验证码模块与声明式保护](done/06-mod-captcha.md) | `@anydb.run/mod` | 05 | `captcha_issue`/`captcha_token`、WebC 兼容路由、跨节点核验、`428` 守卫与构建期内嵌 WASM |
| 07 | 进行中 | [文件直传与头像裁剪模块](ing/07-mod-file-and-avatar.md) | `@anydb.run/mod` | 05 | 代码与 mock S3 端到端已通过；待本机拉取 RustFS/imgproxy/Nginx 镜像完成实机反代缓存验收 |
| 08 | 已完成 | [认证模块与 WebC 组件适配](done/08-mod-auth-and-webc.md) | `@anydb.run/mod` | 06、07 | `auth_*` 表、邮件开发态日志、`ImgCrop` 坐标导出与 `Auth.api`/`UserConf.api`/`Site.api` |
| 09 | 进行中 | [网站业务模块重构与兼容验收](ing/09-mod-site.md) | `@anydb.run/mod` | 05 | 模块与 PG19 验收已通过；待核对 AnyDB PG 引擎系统目录差异（`pg_auth_members`/`pg_authid`/`pg_db_role_setting`） |
| 10 | 已完成 | [独立命令行与无 Wrangler 双端部署](done/10-cli-dev-and-deploy.md) | `@anydb.run/cli` | 03、04、05 | `cert`/`host` 本地多域名 HTTPS、`dev --https`、`--base-only`、批升参数与无 Wrangler 双端部署 |
| 11 | 进行中 | [SSLOps 演示应用与双端云端验收](ing/11-sslops-and-e2e.md) | `sslops` | 08、09、10 | 本地 `sslops` 与全流程端到端测试已通过；待公网 TLS 环境执行 Hyperdrive 与 AnyDB 云端验收 |
