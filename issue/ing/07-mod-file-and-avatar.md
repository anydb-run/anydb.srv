# 文件直传与头像裁剪模块

## 背景与目标

在 `srv/mod/file/` 与 `srv/mod/avatar/` 落地内容寻址对象存储直传与无损原图坐标裁剪能力，配合 `sslops/docker/` 提供的 RustFS + imgproxy + Nginx 2x AVIF 反代缓存层。

哈希算法选型说明：Cloudflare Workers 与主流浏览器的标准 `crypto.subtle` 均不支持 SHA-3（仅支持 `SHA-256`、`SHA-384`、`SHA-512`）。本框架统一采用 `SHA-256`：硬件加速零依赖、32 字节二进制存储于 PostgreSQL `BYTEA`、编码为 43 字符 `base64url` 作为对象存储文件名（浏览器原生 `Uint8Array.prototype.toBase64({ alphabet: 'base64url', omitPadding: true })`），并直接对齐 AWS S3 SigV4 `x-amz-content-sha256` 签名校验，单次哈希同时实现内容寻址去重与防篡改直传。

## 范围与接口设计

- 模块 `srv/mod/file/`（`dep.js` 导出 `['../evt']`）：
  - `pg/file_obj/ddl.sql`（`tenant` 作用域，去重物理对象表）：
    - `hash BYTEA PRIMARY KEY`（32 字节 SHA-256 二进制）。
    - `size u64 NOT NULL`（对象字节大小）。
    - `mime TEXT NOT NULL`（校验后的内容类型）。
    - `status u8 NOT NULL`（`0` 待上传，`1` 已确认落盘）。
    - `evt_id u64 NOT NULL REFERENCES evt(id)`。
  - `pg/file_ref/ddl.sql`（`tenant` 作用域，用户文件引用表）：
    - `id u64 PRIMARY KEY`、`uid u64 NOT NULL`、`hash BYTEA NOT NULL REFERENCES file_obj(hash)`、`size u64 NOT NULL`、`evt_id u64 NOT NULL REFERENCES evt(id)`。
    - 索引：`(uid, id DESC)` 与 `(hash)`。
  - `pg/file_quota/ddl.sql`（`tenant` 作用域，用户存储配额表）：
    - `uid u64 PRIMARY KEY`、`used_bytes u64 NOT NULL DEFAULT 0::u64`、`evt_id u64 NOT NULL REFERENCES evt(id)`。
    - 表级触发器（`pg/file_ref/trigger/`）：在新增或删除 `file_ref` 时自动原子累加或扣减 `file_quota.used_bytes`。
  - 纯 WebCrypto S3 SigV4 预签名直传（`src/s3Sign.js`，零第三方 SDK，兼容 Workers 与 Bun）：
    - `route/file/presign.js`（注入 `uid`、`evt` 相关上下文）：接收 `[hash_b64url, size, mime]`，校验大小上限、MIME 白名单与用户配额；若 `file_obj` 已存在且 `status = 1` 直接返回秒传状态 `[1, hash_b64url]`；否则生成绑定 `x-amz-content-sha256`（由 `hash` 转十六进制）、`Content-Type` 与过期时间（如 `300` 秒）的 S3 SigV4 预签名 `PUT` 地址，返回 `[0, upload_url, hash_b64url]`。
    - `route/file/confirm.js`（注入 `uid`）：向对象存储发送签名 `HEAD /<bucket>/<hash_b64url>` 验证文件确已落盘且 `Content-Length` 与声明一致，更新 `file_obj.status = 1` 并写入 `file_ref`（触发配额更新），记录 `evt`。
- 模块 `srv/mod/avatar/`（`dep.js` 导出 `['../evt', '../file']`）：
  - `pg/avatar/ddl.sql`（`tenant` 作用域，用户头像记录表）：
    - `uid u64 PRIMARY KEY`（当前头像归属用户）。
    - `hash BYTEA NOT NULL REFERENCES file_obj(hash)`（原图 32 字节二进制 SHA-256，不存裁剪后的衍生图）。
    - `x u32 NOT NULL`、`y u32 NOT NULL`、`size u32 NOT NULL`（原图像素坐标系下的正方形裁剪框，与 WebC `ImgCrop/geometry.js` 完全一致）。
    - `evt_id u64 NOT NULL REFERENCES evt(id)`。
  - 路由与反代地址约定：
    - `route/avatar/set.js`（注入 `uid`）：接收 `[hash_b64url, x, y, size]`，校验 `file_obj` 已落盘且为合法图片、`size >= 256`（高清屏 2x 最小预算）、裁剪框非负且不越界，写入/更新 `avatar` 表并记录 `evt`。用户仅微调裁剪框时只需提交新坐标，无需重新上传原图。
    - `route/avatar/get.js`（注入 `uid`）：返回 `[hash_b64url, x, y, size]`，为空返回 `null`。
    - 反代地址纯函数（供前端共用）：固定高清屏 2x 输出有损 AVIF（不提供 DPI 参数），逻辑宽度白名单 `32|48|64|96|128|256`，拼接格式为 `/img/<hash_b64url>/<x>-<y>-<size>/<w>.avif`。Nginx 缓存层转发至 imgproxy 执行 `crop:size:size:nowe:x:y/rs:fill:2w:2w:1/f:avif`，并下发 `Cache-Control: public, max-age=31536000, immutable`。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：纯函数无 `class`，接口禁用对象改用数组与导出下标常量，禁用聚合导出。
- 预签名 URL 必须锁定 `x-amz-content-sha256` 与 `Content-Type`，防止前端用预签名上传篡改内容或非图片文件。
- 禁止在 `file_obj` 或 `avatar` 中保存完整对象存储域名或预签名 URL，仅保存二进制 `hash` 与坐标，方便本地 RustFS、AnyDB 对象存储与云端 S3 自由切换。
- 反向代理路径必须通过严格正则与宽度白名单校验，防止任意尺寸参数打爆图片处理服务内存与磁盘缓存。

## 验收标准

- 对接 `sslops/docker/` 环境完成端到端直传：浏览器/测试端计算文件 SHA-256 与 43 位 `base64url` -> 请求预签名 -> 直传 RustFS -> 调用 confirm -> `HEAD` 验证落盘与 `file_quota` 累加准确。
- 验证篡改字节后用原 SHA-256 预签名直传被 RustFS SigV4 校验拒绝；验证同哈希二次上传走秒传分支。
- 验证 `avatar` 表仅存 32 字节二进制 `hash` 与 `[x, y, size]`，调整裁剪框不触发二次上传，请求 `http://127.0.0.1:49002/img/<hash>/<x>-<y>-<size>/128.avif` 返回 `256×256` 的 `image/avif`，二次请求命中 Nginx 缓存（`X-Cache-Status: HIT`）。
- 验证非白名单宽度（如 `137.avif`）返回 `400`。

## 当前进展

已完成代码实现与 mock S3 + 真实 Docker PG19 端到端验证（SHA-256 `base64url` 预签名直传、`confirm`、配额触发器、头像坐标写入与重复裁剪免重传）。当前本机未缓存 `rustfs/rustfs:latest`、`darthsim/imgproxy:latest` 与 `nginx:1.27-alpine` 镜像，待环境具备镜像后执行 `sslops/docker/up.sh` 完成真实 RustFS 篡改拒收、`128.avif` 2x 缓存命中与 `137.avif` 返回 `400` 验收。
