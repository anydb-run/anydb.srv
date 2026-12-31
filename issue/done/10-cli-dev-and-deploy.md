# 独立命令行与无 Wrangler 双端部署

## 背景与目标

将原 `srv/lib/ops/` 与根目录 `dev.js`、`build.js`、`bundle.js`、`deploy.*.js` 整合重构为独立可发布的命令行工具 `srv/cli/`（`@anydb.run/cli`）。在代码生成、按 `site_mod` 差异化批升与无 Wrangler 双端部署的基础上，新增本地多域名 HTTPS 开发工具（`cert` 与 `host` 子命令），方便开发态直接通过自定义域名访问自建站点并调试 Cookie、CORS 与头像反代。

## 范围与接口设计

- 包结构 `srv/cli/package.json`：
  - `"name": "@anydb.run/cli"`，`"type": "module"`，`"sideEffects": false`，配置 `bin` 可执行命令入口（如 `anydb-srv`），入口脚本首行带 `#!/usr/bin/env bun` 且具备可执行权限。
- 核心子命令（均读取应用根目录 `srv.conf.js`）：
  - `init`：初始化项目 `.env.local`、本地 PG 与 RustFS 配置、`srv.conf.js` 与基础 Worker 脚手架。
  - `gen`：调用 `@anydb.run/gen` 读取 `srv.conf.js`，协同 PG AST 与 `oxc-parser` 输出 `gen/init.js`、单模块单元 `gen/mod/*.js`、`gen/mod_map.js`、扁平静态路由 `gen/router.js` 与开发态 `gen/evt_id.dev.js`。
  - `migrate`：默认先升级 `base_schema` 并同步 `evt_kind`，再联合 `site`、`site_mod` 与 `table_upgrade` 仅升级各站点已启用模块对应的落后表；支持 `--base-only`、`--tenants`、`--schema <name>`、`--concurrency <n>`。
  - `cert`（本地私有根证书与通配符证书管理）：
    - `cert init`：使用 `openssl` 在 `~/.anydb-srv/cert/`（或配置目录）生成私有根 CA（`ca.pem` / `ca.key`）与签发覆盖 `*.anydb.local`、`anydb.local`、`localhost`、`127.0.0.1` 的通配符服务证书（`dev.pem` / `dev.key`）。
    - `cert trust`：显式调用一次 `sudo` 将本地根 CA 安装到系统信任库（macOS 使用 `security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain`，Linux 使用 `update-ca-certificates`），单次信任后新建任意 `*.anydb.local` 子站点域名免重复信任。
    - `cert untrust`：显式调用 `sudo` 移除已安装的本地根 CA。
  - `host`（本地 `/etc/hosts` 托管块管理）：
    - 仅读写 `# BEGIN anydb-srv` 与 `# END anydb-srv` 之间的托管内容，绝不改动用户其余 `/etc/hosts` 记录。
    - `host add <domain...>`：校验合法域名后通过 `sudo` 幂等写入 `127.0.0.1 <domain>`。
    - `host rm <domain...>`：从托管块移除指定域名。
    - `host sync`：连接本地 PG 查询 `base_schema.site_host` 中的全部域名，通过 `sudo` 一次性原子同步至托管块。
    - `host clean`：清空并移除整个托管块。
  - `dev`：先运行 `gen`，再启动 `Bun.serve` 本地开发服务并注入本地 `env.PG` 与对象存储配置；支持 `--https` 参数自动加载 `cert init` 生成的通配符证书监听 HTTPS（如 `443` 或自定义端口），直接以自定义域名访问平台与子站点。
  - `build`：通过 `Bun.build` 按目标平台打包（`anydb` 使用 `conditions: ['anydb', 'workerd']`；`cf` 使用 `conditions: ['workerd']` 与 `external: ['cloudflare:sockets']`），替换 `evt_id.prod.js`，处理 `captcha.wasm` 等静态资产并输出摇树体积断言。
  - `deploy`：支持 `cf`（Cloudflare Worker + Hyperdrive）与 `anydb`（AnyDB 原生 Worker），严格按五步流水线执行：校验与脱敏 -> `migrate`（支持 `--base-only` 拆分） -> 从 `base_schema.evt_kind` 导出 `gen/evt_id.prod.js` -> `build` -> 上传脚本、WASM 与绑定（AnyDB 支持配置 `PG` 绑定读写权限）。
- 清理旧文件：迁入完成后删除原 `srv/lib/ops/` 与根目录 `dev.js`、`build.js`、`bundle.js`、`deploy.anydb.js`、`deploy.cf.pg.js`、`deploy.cf.anydb.js`。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：使用 `import.meta.dirname`、纯函数与数组接口/下标常量，禁用 `class` 与聚合导出。
- 涉及 `sudo` 的操作仅允许在用户显式执行 `cert trust`、`cert untrust`、`host add/rm/sync/clean` 时触发，`dev` 与 `gen` 等日常命令绝不自动提权。
- 域名与证书参数写入系统前必须严格正则校验（拒绝换行、空格、控制字符与非法通配符），防止向 `/etc/hosts` 注入恶意条目。
- 部署失败时明确报出失败步骤与 `[schema_name, mod_name, table_name]`，绝不在日志中泄露密钥或连接串。

## 验收标准

- 离线单测覆盖 `init`、`gen`、`migrate`、`cert`、`host`、`dev`、`build`、`deploy` 子命令。
- 针对临时副本文件单测 `/etc/hosts` 托管块 `add`/`rm`/`sync`/`clean` 幂等性，验证块外原有内容分毫不差且非法域名被拦截。
- 验证 `cert init` 生成的通配符证书 SAN 包含 `*.anydb.local`、`anydb.local`、`localhost`、`127.0.0.1` 且通过 `openssl verify`。
- 验证 Cloudflare Hyperdrive 与 AnyDB 部署请求体格式、WASM 表单、静态事件编号固化与摇树体积检查全绿。
