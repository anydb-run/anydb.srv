# 构建与双端部署

命令行直接调用 Cloudflare API 与 AnyDB 部署接口，不依赖 Wrangler 或相关开发工具链。

同一份 Worker 入口同时支持 Cloudflare Workers 与 AnyDB Worker。

## 构建产物

执行本地构建并查看摇树体积：

```sh
anydb-srv build
```

打包时用 `gen/evt_id.prod.js` 替换开发态事件编号。只有引用 `captcha` 时才打包 `captcha.wasm`。

## 平台入口

应用统一导入 `@anydb.run/pg/sql` 和 `@anydb.run/mod/device/ip`。构建工具按目标选择实现。

- Cloudflare Workers 启用 `workerd`，通过 Hyperdrive 访问数据库，从 `CF-Connecting-IP` 读取客户端地址。[Wrangler 默认支持该条件](https://developers.cloudflare.com/workers/wrangler/bundling/#conditional-exports)。自定义构建只指定 `worker` 时需改用 `workerd`。
- AnyDB Worker 同时启用 `anydb` 和 `workerd`。`anydb` 优先，使用进程内数据库绑定，从代理请求头读取客户端地址。
- Node 和 Bun 使用 `default`，无需指定平台条件。

TCP、TLS 和 STARTTLS 分别从 `@anydb.run/connect/tcp`、`@anydb.run/connect/tls` 和 `@anydb.run/connect/starttls` 导入。移除旧路径中的 `cf/` 或 `node/` 即可。`workerd` 使用 `cloudflare:sockets`，默认实现使用 Node 网络接口。

## 部署流水线

部署命令依次完成以下阶段：

- 校验环境变量（`deploy cf` 默认读取 `conf/cloudflare.js`，`deploy anydb` 默认读取 `conf/anydb.js`，可用 `--env` 覆盖）、`mod.js`、连接串与 Worker 名称，脱敏处理错误与日志
- 连接目标 PostgreSQL 执行分级迁移（大规模站点可加 `--base-only` 将租户批升拆开执行）
- 从目标库 `base_schema.evt_kind` 导出纯静态 `gen/evt_id.prod.js`
- 执行目标平台打包，确保产物不含运行时事件查表代码
- 上传 Worker 脚本、静态 WASM 与平台绑定

## 部署到 Cloudflare Workers

先准备必要环境变量：

- `WORKER_NAME`：小写字母、数字与连字符
- `SRV_API`：公开管理站点 HTTPS 地址，不含路径、查询参数或凭据
- `CLOUDFLARE_ACCOUNT_ID`：Cloudflare 账号标识
- `CLOUDFLARE_API_TOKEN`：具备 Worker 脚本与 Hyperdrive 配置读写权限的令牌
- `PG_URL` 或 `ANYDB_PG_URL`：支持 TLS 的 PostgreSQL 连接串，可选唯一查询参数 `sslmode=require`
- `PG_CACHE`：设为 `1` 开启 Hyperdrive 查询缓存，默认关闭

执行部署：

```sh
anydb-srv deploy cf
```

脚本会查找并复用或创建 `<WORKER_NAME>-pg` Hyperdrive 配置，绑定为 `PG`，并保留脚本上已有的其余外部绑定。

## 部署到 AnyDB 原生运行时

先准备必要环境变量：

- `WORKER_NAME`：Worker 名称
- `SRV_API`：公开管理站点 HTTPS 地址
- `ANYDB_URL`：部署服务地址，HTTPS 或本机回环 HTTP
- `ANYDB_DEPLOY_TOKEN`：部署令牌
- `ANYDB_TENANT_ID`：十进制字符串租户编号，按精确 `u64` 序列化
- `ANYDB_DB_NAME`：租户内逻辑数据库名

执行部署：

```sh
anydb-srv deploy anydb
```

AnyDB 运行时在进程内注入 `env.PG` 绑定，读写权限按业务需要配置。

## 健康检查与异常脱敏

部署后请求 `GET /health` 验证数据库连通性与最大 `u64`（`18446744073709551615`）往返。

数据库不可达或拒连时统一返回 `503`，响应与日志不输出密码、令牌或连接串。

迁移连接与 Worker 运行时连接可分别配置，运行账号保持最小权限。
