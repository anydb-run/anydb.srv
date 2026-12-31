# 快速上手

使用 Bun 安装命令行工具，创建项目并启动本地开发服务。

## 安装

先安装 [Bun](https://bun.sh/)，再全局安装命令行：

```sh
bun i -g @anydb.run/cli
```

## 初始化项目

在空目录中初始化配置文件与本地环境：

```sh
anydb-srv init
```

命令会从脚手架模板生成 `.gitignore`、`package.json`、`mod.js`、`conf/dev.js`、`conf/cloudflare.js`、`conf/anydb.js`、`knip.config.js`、`docker/`、`sh/`（含 `sh/lib/`）与 `worker.js`。

## 配置文件

`mod.js` 声明基础模式与启用模块：

```js
export const SCHEMA = 'app',
  BASE = [
    '@anydb.run/mod/device',
    '@anydb.run/mod/evt',
    '@anydb.run/mod/site'
  ],
  SITE = [
    '@anydb.run/mod/device',
    '@anydb.run/mod/evt',
    '@anydb.run/mod/captcha',
    '@anydb.run/mod/auth',
    './mod/item'
  ]
```

- `SCHEMA`：基础共享模式名，默认 `public`，可改为任意合法小写标识符
- `BASE`：基础模式默认启用的模块清单，支持包名子路径、第三方包或相对路径
- `SITE`：供站点在线勾选启用的可选模块清单，单站点应用可留空

## 启动本地依赖与服务

使用自带编排启动本地 PostgreSQL、RustFS 与图片裁剪反代：

```sh
./docker/up.sh
```

然后启动开发服务：

```sh
anydb-srv dev
```

`dev` 会先执行代码生成，再通过 `Bun.serve` 监听本地端口，并把本地数据库连接注入 `env.PG`。

调试多域名子站点时，先生成并信任本地通配符根证书，再同步域名并启用 HTTPS：

```sh
anydb-srv cert init
anydb-srv cert trust
anydb-srv host sync
anydb-srv dev --https
```

`cert trust` 与 `host sync` 需要显式调用 `sudo`；根证书只需信任一次，新增 `*.anydb.local` 子域名无需重复信任。

## 编写第一个路由

在 `route/hello.js` 中导出默认箭头函数：

```js
// 默认导出对应 POST /hello
export default (name) => '你好，' + name
```

发送请求验证：

```sh
curl -X POST http://127.0.0.1:4720/hello \
  -H 'content-type: application/json' \
  -d '["世界"]'
```

返回结果为 `"你好，世界"`。

需要处理 `GET` 请求时，具名导出 `GET` 即可：

```js
// 具名导出对应 GET /hello
export const GET = () => 'ok'
```
