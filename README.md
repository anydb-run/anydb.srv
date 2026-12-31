# anydb.srv

面向 AnyDB Worker、Cloudflare Workers 与本地 Node/Bun 运行时的跨平台后端工作区。所有核心模块使用标准 Node API，可发布包统一放在 `pkg/` 目录下，支持摇树优化、可配置 PostgreSQL 模式、基于 `evt` 表的统一审计、多域名租户路由、无状态验证码、直传对象存储与无 Wrangler 双端部署。

## 工作区结构

- `pkg/pg/`：`@anydb.run/pg` 统一数据库驱动，适配 AnyDB Worker、Cloudflare Hyperdrive 与本地 Node/Bun
- `pkg/gen/`：`@anydb.run/gen` 基于 `pgsql-parser` 与 `oxc-parser` 的代码生成与逐表升级引擎
- `pkg/build/`：`@anydb.run/build` 基于 `rolldown` 的双目标打包器
- `pkg/watch/`：`@anydb.run/watch` 零第三方依赖的跨平台目录监控（按平台动态 `await import`）与子进程热重启
- `pkg/serve/`：`@anydb.run/serve` 零第三方依赖的 Node HTTP/HTTPS Fetch 桥接服务
- `pkg/kill/`：`@anydb.run/kill` 按项目根目录 PID 文件清理旧进程并等待释放端口
- `pkg/hook/`：`@anydb.run/hook` 独立的 Git 预提交钩子与 `oxlint`、`oxfmt`、`knip` 检查工具包
- `pkg/deploy/cloudflare/`：`@anydb.run/deploy-cloudflare` 无 Wrangler 的 Cloudflare Workers 与 Hyperdrive 部署
- `pkg/deploy/anydb/`：`@anydb.run/deploy-anydb` AnyDB Worker 打包与部署客户端
- `pkg/cli/`：`@anydb.run/cli` 命令行工具（`init` 自动安装依赖、`gen`、`migrate`、`dev`、`build`、`deploy`、`cert`、`host`、`check`、`hook`）
- `pkg/mod/`：`@anydb.run/mod` 内置业务模块（`evt`、`device`、`captcha`、`file`、`avatar`、`auth`、`site`）与前端无关的 `webc/*.api.js` 适配器
- `sslops/`：由 `anydb-srv init` 脚手架初始化的多租户 SSLOps 证书管理与用户触发器 Worker 演示项目（内置 `conf/`、`sh/`、`docker/`、`mod/sslops/` 与 `mod/mail/`）
- `doc/zh/`：中文教程文档
- `issue/`：任务规划与验收记录（见 `issue/README.md`）

## 快速开始

```sh
./sslops/docker/up.sh
./sslops/sh/gen.js
./sslops/sh/migrate.js
./sslops/dev.js
```

本地多域名 HTTPS 开发：

```sh
node pkg/cli/bin/anydb-srv.js cert init
node pkg/cli/bin/anydb-srv.js cert trust
node pkg/cli/bin/anydb-srv.js host add platform.anydb.local a.anydb.local b.anydb.local
./sslops/dev.js --https
```

## 构建、部署与检查

```sh
./sslops/sh/build.js
./sslops/sh/deploy/cloudflare.js
./sslops/sh/deploy/anydb.js
./sh/check.js
./sh/fix.js
```

代码检查统一使用 `oxlint`、`oxfmt` 与 `knip`；安装依赖时自动配置 Git pre-commit 钩子。

## 测试

```sh
./test.sh
```

`./test.sh` 先执行各独立包单元测试，再启动临时 PostgreSQL 19 容器运行 `pkg/pg`、`pkg/gen`、`pkg/mod` 与 `sslops` 端到端测试，并在退出时清理容器。
