# 部署同一个 Worker

在 srv 目录执行 `bun i --frozen-lockfile`。三个脚本都构建根目录的 `worker.js`，应用只读取 `env.PG`。部署通过平台 API 完成，无需安装 Wrangler。

先在部署环境设置 `WORKER_NAME` 和 `SRV_API`。前者使用小写字母、数字和连字符，例如 `srv-test`。后者是公开的 HTTPS 管理站点，例如 `https://admin.example.com`，不带路径、查询参数或凭据。Cloudflare 用普通文本绑定传入此地址，AnyDB 在打包时写入模块。两种方式都不能用来传管理令牌。

## Cloudflare

设置 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`，授予目标账号的 Worker 脚本和 Hyperdrive 配置读写权限。用独立业务账号提供支持 TLS、能被 Hyperdrive 访问的数据库连接串。使用 `postgres://` 或 `postgresql://`，显式填写用户名、密码和数据库名。特殊字符需要 URL 编码，端口默认 5432，唯一可选查询参数是 `sslmode=require`。

- 连接 PostgreSQL 时设置 `PG_URL`，执行 `./deploy.cf.pg.js`。
- 连接 AnyDB 的 PostgreSQL 协议端口时设置 `ANYDB_PG_URL`，执行 `./deploy.cf.anydb.js`。

若需要同时保留两个目标，请使用不同的 Worker 名称。两个命令都会按当前 Worker 的 `PG` 绑定更新 Hyperdrive 的源库和凭据。共享同一配置的其他 Worker 也会受影响。没有绑定时，脚本先查找 `<WORKER_NAME>-pg`，同名配置唯一时复用，未找到时创建。默认关闭查询缓存，设置 `PG_CACHE=1` 后再部署即可开启。

脚本先构建并读取绑定，再更新 Hyperdrive，最后上传 Worker。上传失败后可以用相同配置重新执行，已生效的源库更新不会自动回滚。脚本保留其他绑定，不配置域名、路由或触发器。接口说明见 [Hyperdrive 配置替换](https://developers.cloudflare.com/api/hyperdrive/methods/replace/) 和 [Worker 上传元数据](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/)。

## AnyDB 原生运行时

设置 `ANYDB_URL`、`ANYDB_DEPLOY_TOKEN`、`ANYDB_TENANT_ID` 和 `ANYDB_DB_NAME`，执行 `./deploy.anydb.js`。

`ANYDB_URL` 指向部署服务，使用 HTTPS，本机回环地址也可使用 HTTP。脚本向 `/api/v1/worker/deploy` 上传模块。租户 ID 用十进制字符串传入，支持完整的正 u64 范围。数据库名是该租户内的逻辑名称。只读 `PG` 绑定在进程内访问数据库，无需提供个人数据库密码。

## 验证

`bun test test/ops.test.js` 使用模拟平台响应和本机临时端口，不会发布 Worker。实际部署后通过已配置的访问地址请求 `GET /health`，确认数据库连通性。
