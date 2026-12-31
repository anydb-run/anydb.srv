# AnyDB SSLOps 服务端项目

基于 `@anydb.run/cli` 初始化的跨平台多租户 SSLOps 证书管理与用户触发器 Worker 演示平台，同时面向 Cloudflare Workers、AnyDB Worker 与本地 Node/Bun 运行时。

## 快速开始

```sh
./docker/up.sh
./sh/gen.js
./sh/migrate.js
./dev.js
```

## 目录说明

- `mod.js`：声明主模式 `SCHEMA`、公共基础模块 `BASE`、`SELF`（含 `site` 与 `sslops`）、子站默认模块 `SITE` 与子站可选模块 `SITE_OPTION`（`sslops`）
- `mod/sslops/`：SSLOps 核心业务模块（多云 DNS 凭据脱敏与连通测试、域名证书 ACME DNS-01 / Cloudflare SaaS 接入与手动续期、4 套部署 Worker 模板打包部署、`trigger_rule` 与 `trigger_error` 死信查看/测试/重放）
- `mod/mail/`：受控 SMTP 邮件测试模块
- `conf/`：按环境拆分的配置目录（已被 `.gitignore` 忽略），含 `conf/docker/env`、`conf/dev.js`、`conf/cloudflare.js`、`conf/anydb.js`
- `sh/`：可执行脚本入口（`#!/usr/bin/env node`，Node 与 Bun 均可直接运行），公共辅助位于 `sh/lib/`
- `sh/deploy/`：按平台拆分的部署入口（`cloudflare.js`、`anydb.js`）
- `docker/`：本地开发用 `anydb/pg:latest`、RustFS、imgproxy 与 Nginx 编排，`docker/.env` 软链指向 `../conf/docker/env`
- `worker.js`：统一 Worker 入口，支持 `/health` 连通性检查与多域名切模式分发

## 常用脚本

- `./dev.js`：开发模式，按平台动态加载目录监听 `.js` 与 `.sql` 改动自动重启（支持 `--conf` 指定配置）
- `./sh/gen.js`：生成 `gen/` 路由、模块单元与开发事件编号
- `./sh/migrate.js`：执行基础模式与租户模式迁移升级（默认 `conf/dev.js`，支持 `--conf`）
- `./sh/build.js`：基于 `rolldown` 构建 AnyDB 与 Cloudflare 双目标产物
- `./sh/deploy/cloudflare.js` / `./sh/deploy/anydb.js`：按平台部署（默认分别读取 `conf/cloudflare.js` 与 `conf/anydb.js`，支持 `--conf`）
- `./sh/check.js` / `./sh/fix.js`：执行 `oxlint`、`oxfmt`、`knip` 检查或自动修复
- `./sh/cert.js` / `./sh/host.js`：本地多域名 HTTPS 证书与 `/etc/hosts` 托管块管理
