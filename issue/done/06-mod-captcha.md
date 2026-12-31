# 验证码模块与声明式保护

## 背景与目标

在 `srv/mod/captcha/` 落地跨 Worker 节点无状态的人机验证码模块，复用 `/Users/z/rs/i/captcha/dist.js` 同步输出至 `srv/mod/captcha/runtime/` 的 `captcha.wasm` 与 `rule.js`，协议上与 WebC `Captcha.api`（`/Users/z/rs/any/site/webc/ui/Captcha/js/api.js`）完全兼容，并通过 `oxc-parser` 支持任意路由以参数名 `captcha` 声明式接入一次性校验守卫。

## 范围与接口设计

- 运行时资产：
  - `srv/mod/captcha/runtime/captcha.wasm` 与 `rule.js`：由 `/Users/z/rs/i/captcha/dist.js` 基于相对路径同步生成（固定 14616 字节二进制题包、21～1504 字节答包 v4、5250ms～70000ms 计时窗口）。
  - 依赖声明：`srv/mod/captcha/dep.js` 导出 `['../device']`，通关令牌与 `device_id` 绑定防止跨设备重放。
- 数据表设计（全部属 `tenant` 作用域，列入静态审计白名单避免泄露一次性密文）：
  - `pg/captcha_issue/ddl.sql`（待核验题目表，支持跨 Worker 实例无状态核验）：
    - `id BYTEA PRIMARY KEY`（16 字节随机题号）。
    - `entropy BYTEA NOT NULL`（32 字节四个 64 位随机种子，供任意节点重放 `wasm.issue` 重建 `ticket`）。
    - `issued_ms u64 NOT NULL`（由 PG `FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint::u64` 生成，确保所有 Worker 节点共享同一时钟域）。
    - `device_id u64 NOT NULL DEFAULT 0::u64`。
    - 索引：`captcha_issue_ms_idx ON captcha_issue (issued_ms)`，供限额清理过期题号。
  - `pg/captcha_token/ddl.sql`（一次性通关令牌表）：
    - `token BYTEA PRIMARY KEY`（32 字节随机令牌）。
    - `device_id u64 NOT NULL DEFAULT 0::u64`。
    - `expire_ts u64 NOT NULL`（Unix 秒，默认有效期 `120` 秒）。
    - 索引：`captcha_token_expire_idx ON captcha_token (expire_ts)`，供限额清理过期令牌。
- 兼容 WebC `Captcha.api` 的内置路由：
  - `route/captcha.js`（`POST /captcha`）：
    - 惰性提取 `device_id`；生成 16 字节 `id` 与 32 字节 `entropy`（按 4 个小端 `u64` 传入 `wasm.issue`），调用 `take_field` 读取 14600 字节素材拼接成 14616 字节二进制响应。
    - 将 `(id, entropy, issued_ms, device_id)` 写入 `schema.captcha_issue` 并顺带按 `LIMIT` 删除少量过期记录。
    - 返回 `200`、`Content-Type: application/octet-stream`、`Cache-Control: no-store`。
  - `route/captcha/verify.js`（`POST /captcha/verify`）：
    - 严格校验 `Content-Type: application/octet-stream`、无 `Content-Encoding`、字节长度位于 `MIN_ANSWER_SIZE..MAX_ANSWER_SIZE`（缺失或超限分别返回 `415`、`411`、`400`、`413`）。
    - 对 `schema.captcha_issue` 执行原子查删：`DELETE FROM "<schema>".captcha_issue WHERE id = $1 AND device_id = $2 RETURNING entropy, issued_ms, FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint::u64 AS now_ms`；未命中返回 `422`。
    - 在当前 Worker 实例的 WASM 中用取出的 `entropy` 重建 `ticket`，写入答包并调用 `wasm.verify(ticket, packet.length, now_ms - issued_ms)`；失败返回 `422`。
    - 校验通过后生成 32 字节随机 `token` 写入 `schema.captcha_token`（有效期 `120` 秒），设置 `cap=<base64url>; HttpOnly; SameSite=Lax; Path=/; Max-Age=120` Cookie（并附加 `X-Captcha-Token` 响应头兼容非浏览器客户端），返回 `204`。
- 声明式路径保护（对接任务 02 的 `oxc-parser` 守卫）：
  - 任意路由函数参数包含 `captcha` 时，编译期自动挂载校验守卫。
  - 从 `cap` Cookie 或 `X-Captcha-Token` 请求头读取 32 字节令牌（格式非法直接短路 `428`）。
  - 执行原子查删：`DELETE FROM "<schema>".captcha_token WHERE token = $1 AND device_id = $2 AND expire_ts >= $3 RETURNING 1`，同时写入过期 `cap` Cookie 清理浏览器残留。
  - 未命中立即短路返回 `428`（Precondition Required），命中则向路由注入 `true` 继续执行业务逻辑。
- 跨运行时 WASM 加载：
  - Cloudflare Workers 与 AnyDB Worker 支持静态 `import wasm from './runtime/captcha.wasm'` 编译期绑定，Bun 本地开发兼容文件加载，确保零运行时外网下载。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：纯函数无 `class`，多值接口使用数组与导出下标常量，状态码用数字常量，禁用聚合导出。
- 严禁在 Worker 内存 `Map` 中保存待核验题号或时钟读数；发题与核验的时间差必须来自同一个 PostgreSQL 的 `clock_timestamp()`，保证多实例水平扩展行为一致。
- 每次发题或验证只按小批量顺带清理过期记录（如 `LIMIT 64`），避免高并发下全表扫描阻塞主路径。
- 当应用所有路由均未声明 `captcha` 参数且未启用 `captcha` 模块时，摇树打包必须完全排除 `captcha.wasm` 与相关 JS 代码。

## 验收标准

- 在 Bun 中创建两个独立的 `WebAssembly.Instance` 分别模拟发题节点与核验节点，验证跨实例重放核验通过、合法答包返回 `204` 并签发 `cap` Cookie。
- 验证同一题号二次提交返回 `422`（原子防重放），过快（小于 `MIN_ELAPSED_MS`）与超时（大于等于 `TTL_MS`）答包均返回 `422`。
- 验证受 `captcha` 参数保护的路由：无令牌或错误令牌返回 `428`，携带有效令牌首次请求通过并消耗令牌，二次重放返回 `428`。
- 验证与 WebC `Captcha` 组件（`POST /captcha`、`POST /captcha/verify`）协议联调零改动通过。
- 验证未声明 `captcha` 参数的最小构建产物不包含 `captcha.wasm`。
