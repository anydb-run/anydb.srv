# 演示应用与双端云端验收

## 背景与目标

搭建私有演示项目 `srv/sslops/`，依托 `sslops/docker/`（PostgreSQL + RustFS + imgproxy + Nginx 2x AVIF 反代），完整走通「平台用户注册登录（涉邮件弹验证码、`console.log` 输出验证码）-> 头像直传 RustFS 与坐标裁剪（2x AVIF 反代显示）-> 增删改查站点、绑定多域名、勾选模块 -> 通过本地 HTTPS 域名访问自己站点 -> 在自己站点独立注册登录与裁剪头像」的递归多站点闭环，同时承载多云 DNS 凭据管理、域名证书签发续期、部署 Worker 模板与触发器管理观测，并保留真实云端部署验收清单。

## 范围与接口设计

- 演示项目结构 `srv/sslops/`（`"private": true`）：
  - `mod.js`：声明主模式 `site`，基础模式启用 `device`、`evt`、`captcha`、`smtp`、`auth`、`file`、`logo` 与邮件测试模块，`SELF` 追加 `site` 与 `sslops`，子站可选模块为 `sslops`。
  - 核心业务模块 `srv/sslops/mod/sslops/`：`dep.js` 依赖 `@anydb.run/mod/evt`，构成菱形依赖；含 `pg/ssl_dns`、`pg/ssl_cert`、`pg/ssl_worker` 三张业务表，`op/` 写入函数与 `api/` 查询函数全部通过 `-- @audit` 与 `evt` 审计视图登记，`route/sslops/` 提供完整 JSON 数组接口。
  - DNS 凭据管理：`dns/list`、`dns/save`、`dns/test`、`dns/rm`，支持 Cloudflare、华为云、阿里云、腾讯云，密钥经 WebCrypto AES-256-GCM 信封加密落库，列表仅回显脱敏提示 `key_hint`，连通性校验实际调用 `@anydb.run/dns-*` 驱动。
  - 证书管理：`cert/list`、`cert/add`、`cert/renew`、`cert/rm`，支持 ACME DNS-01 与 Cloudflare SaaS 两种模式，展示签发阶段、证书版本、到期时间与最近错误，手动续期通过 `@anydb.run/trigger` 发射 `sys/cert/<domain>` 事件且事件载荷绝不含私钥。
  - 部署 Worker：`worker/tpl`、`worker/list`、`worker/deploy`、`worker/rm`，内置腾讯云 CDN/EdgeOne、阿里云 CDN/ESA、Cloudflare SaaS 与自定义 Webhook 四个模板，支持在线编辑脚本与环境变量，经 `@anydb.run/deploy-anydb/client` 绑定 `secret_key_li` 并经 `/api/v1/worker/secret` 写入加密密钥。
  - 触发器管理与观测：`trigger/list`、`trigger/save`、`trigger/rm` 可视化创建/启停/删除订阅 `sys/cert/` 的 `trigger_rule`，`trigger/error` 查看 `trigger_error` 死信列表，`trigger/test` 发送模拟 `cert.renewed` 测试事件，`trigger/replay` 一键重放失败任务。
  - 统一 Worker 入口（`srv/sslops/worker.js`，兼容 Cloudflare Worker 与 AnyDB Worker，仅读取 `env.PG`、对象存储与 SSLOps 控制面配置）：
    - `GET /health`：执行数据库连通性与最大 `u64`（`18446744073709551615`）往返校验；异常返回 `503` 且不暴露连接细节。
    - 其余路由全由 `gen/router.js` 分发，按 `Host` 判定走 `base_schema`（平台）还是命中 `site_host` 的租户模式，复用同一个 `env.PG` 零新连接执行。
- 端到端完整演示场景：
  1. 启动环境：运行 `sslops/docker/up.sh`，首次本地调试运行 `anydb-srv cert init && anydb-srv cert trust`，启动 `anydb-srv dev --https`。
  2. 平台用户流程：在平台域名访问演示页，注册账号（触发验证码弹窗，终端查看 `console.log` 打印的邮件验证码）、登录、找回密码（同样触发验证码）、在 `UserConf` 上传头像原图直传 RustFS 并裁剪，页面加载 `/img/<hash>/<x>-<y>-<size>/128.avif` 显示 256×256 有损 AVIF 头像；再次拖动裁剪框仅更新坐标不重传原图。
  3. 站点管理流程：平台用户在 `Site` 控制台创建站点 A（绑定 `a.anydb.local`、`a-alt.anydb.local`，勾选 `auth`、`sslops`）与站点 B（绑定 `b.anydb.local`，仅勾选 `sslops`）；测试修改站点名称、停用/启用、在线为站点 B 追加勾选 `auth` 增量建表。
  4. 自定义域名访问与二次注册登录：执行 `anydb-srv host sync` 同步域名至 `/etc/hosts`，通过 `https://a.anydb.local` 访问站点 A，独立注册新终端用户、登录、上传并裁剪站点 A 头像，验证与平台用户及站点 B 数据、`device_env` 与 `evt` 日志彻底隔离。
  5. SSLOps 控制台流程：配置 DNS 凭据并执行连通性校验 -> 接入域名并手动触发续期 -> 部署含加密密钥的 CDN 同步 Worker -> 模拟测试事件并验证成功 `ack`、故障退避落 `trigger_error` 与一键重放恢复。
  6. 差异化批量升级与清理：执行 `1 -> 2` 升级验证跳过已最新与单站失败断点续升；测试删除站点 B 并验证模式与 `table_upgrade` 记录被彻底清理。
- 本地自动化门禁（`srv/test.sh`）：
  - 隔离 Docker PG 串联测试：`cli gen`、`cli migrate`、SHA-256 直传与秒传、2x AVIF 反代缓存、双域名单连接并发隔离、按 `site_mod` 差异化批升、静态 `evt_id.prod.js` 固化与摇树体积检查。
  - 覆盖 `sslops/test/sslops.test.js` 的 DNS 脱敏校验、证书续期事件、四模板 Worker 部署、触发器 `ack`/`retry`/`trigger_error` 重放与双端构建零 `node:` 检查。
  - 验证通过后确认旧演示模块及其路由、SQL 与测试已清理完毕。

## 真实云端部署验收清单

- [ ] 准备公网可达、强制校验证书 TLS 且已安装 `anydb_pgext` 扩展的测试库与支持 SigV4 的对象存储及图片裁剪反代，配置最小权限业务账号与迁移账号。
- [ ] 分别配置原生 PG 与 AnyDB PG 的 `PG_URL` 与 `ANYDB_PG_URL`，通过 `cli deploy cf` 将 Hyperdrive 绑定为 `PG`，用同一份 `sslops` Worker 入口验证非默认 `base_schema` 迁移、动态建站、按 `site_mod` 模块门禁、跨节点无状态验证码、多域名并发复用 Hyperdrive 连接池切模式、S3 直传与最大 `u64`（`18446744073709551615`）。
- [ ] 通过 `cli deploy anydb` 将同一份 `sslops` Worker 部署到 AnyDB 原生运行时，验证进程内 `PG` 绑定读写（含动态建站、验证码、`evt` 日志写入与 `device_env` 快照追加）及多域名切模式零新连接隔离正常。
- [ ] 测试 Hyperdrive 连接池复用、密码轮换和撤权。拒绝连接或数据库不可达时返回 `503`，响应与日志不包含连接串或密码明文。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：演示项目所有 JS 文件采用 `"type": "module"`、`import.meta.dirname`、纯函数与数组接口，禁用 `class` 与聚合导出。
- `sslops` Worker 不得包含区分 Cloudflare 与 AnyDB 运行时的业务分支，也不得包含写死平台/租户模式切换的临时 hack。

## 验收标准

- 本地 `./test.sh` 全流程通过，覆盖 `pg_rustfs` 直传、2x AVIF 裁剪缓存、平台与子站两层注册登录、站点增删改查与多域名切换、模块勾选与追加、批量升级断点续升、SSLOps DNS/证书/Worker/触发器闭环与摇树体积验证。
- 真实云端验证清单全部勾销，三条部署链路均通过 `GET /health`、跨节点验证码、多域名隔离与 `503` 脱敏核查。

## 当前进展

已完成 `srv/sslops/` 后端重构与旧演示模块清理，包含 `/health` 异常脱敏 `503`、多云 DNS 凭据管理、ACME/Cloudflare SaaS 证书续期与 `sys/cert/<domain>` 事件发射、四套部署 Worker 模板与加密密钥绑定、`trigger_rule` 与 `trigger_error` 死信观测/测试/重放，以及 `srv/test.sh` 全流程端到端测试。剩余待验收项为上方 4 条真实云端 Hyperdrive 与 AnyDB TLS 部署清单。
