# 认证模块与 WebC 组件适配

## 背景与目标

在 `srv/mod/auth/` 实现支持多账号同设备切换、邮箱/手机注册登录、找回密码与资料管理的用户系统，参考 `/Users/z/rs/db/base0/mod/iam` 表对齐设计与 WebC 前端契约。遵循 WebC 核心 UI 与后端无关的规范，规划独立 `<组件名>.api` 组件拆分（延续 `Captcha.api` 范式）：`Auth.api`、`UserConf.api` 与 `Site.api`，并扩展 `ImgCrop` 暴露像素裁剪坐标。

## 范围与接口设计

- 模块依赖：`srv/mod/auth/dep.js` 导出 `['../evt', '../captcha']`。
- 数据表设计（全部属 `tenant` 作用域，支持多租户完全隔离）：
  - `pg/auth_user/ddl.sql`：`id u64 PRIMARY KEY`、`name TEXT NOT NULL DEFAULT ''`、`pwd_hash BYTEA`（基于 WebCrypto `PBKDF2-SHA256` 加盐哈希，无原生 C++ 依赖）、`evt_id u64 NOT NULL REFERENCES evt(id)`。头像信息由独立的 `avatar` 模块管理，不在此重复存字段。
  - `pg/auth_contact/ddl.sql`：`id u64 PRIMARY KEY`、`uid u64 NOT NULL REFERENCES auth_user(id)`、`kind u8 NOT NULL`（`1 = EMAIL`、`5 = PHONE`）、`val TEXT NOT NULL`、`is_primary BOOLEAN NOT NULL DEFAULT false`、`evt_id u64 NOT NULL REFERENCES evt(id)`；唯一索引 `(kind, val)`。
  - `pg/auth_session/ddl.sql`：`id u64 PRIMARY KEY`、`device_id u64 NOT NULL REFERENCES device(id)`、`uid u64 NOT NULL REFERENCES auth_user(id)`、`via u8 NOT NULL`、`ts u64 NOT NULL`（`ts > 0` 在线且最大者为 `CURRENT`，`ts = 0` 为 `EXITED` 保留历史槽位）、`evt_id u64 NOT NULL REFERENCES evt(id)`；唯一索引 `(device_id, uid)` 与部分覆盖索引 `ON auth_session (device_id, ts DESC, id DESC) INCLUDE (uid) WHERE ts > 0`。
  - `pg/auth_code/ddl.sql`（短期安全凭据表，列入审计白名单）：`(kind u8, target TEXT, purpose u8)` 主键，`code_hash BYTEA`、`expire_ts u64`、`retry u8`，校验成功原子删除，超次作废。
- 邮件/短信发送钩子：
  - 通过依赖注入钩子 `mailSend(kind, target, purpose, code)` 解耦具体供应商。
  - 开发态默认实现：在后端直接 `console.log('[auth-mail]', purpose, target, code)` 打印验证码，不阻塞本地测试。
  - 所有涉及发送邮件、注册、找回密码、换绑联系人的路由必须声明 `captcha` 参数，由生成器自动挂载一次性验证码校验守卫（未通过返回 `428`）。
- 严格对齐 WebC 协议的后端路由：
  - 会话接口（注入 `device_id`）：`route/auth/session/list.js`、`select.js`、`exit.js`、`exit_all.js`、`forget.js`。
  - 凭证接口：`route/auth/code/send.js`（注入 `device_id`、`captcha`）、`route/auth/login.js`（注入 `device_id`）、`route/auth/sms.js`（注入 `device_id`）、`route/auth/signup.js`（注入 `device_id`、`captcha`）、`route/auth/reset.js`（注入 `device_id`、`captcha`）。
  - 资料接口（全部注入 `uid` 未登录返回 `401`）：`route/user/profile.js`（聚合返回 `[name, email_li, phone_li, avatar_meta_or_null, has_password]`）、`name.js`、`password.js`、`contact/save.js`、`promote.js`、`remove.js`。
- WebC 后端无关的 `<组件名>.api` 独立组件拆分（落在 `site/webc/ui/` 或对应业务目录，保持核心组件零后端依赖）：
  - 扩展 `ImgCrop`（仅改纯前端通用能力）：新增导出原图文件与当前像素裁剪框 `[file_or_null, x, y, size, width, height]` 的接口，支持传入初始裁剪框 `[x, y, size]`；不涉及任何上传或后端路径。
  - `Captcha.api`（已有）：对接 `POST /captcha` 与 `POST /captcha/verify`。
  - `Auth.api`（新增）：封装 `auth` 路由调用，拦截 `428` 自动唤起 `Captcha.api` 弹窗并在通关后自动重试原请求，直接组装输出 `Auth.init`、`setEmail`、`setSms` 所需回调。
  - `UserConf.api`（新增）：封装资料、昵称、密码、联系方式调用，并组合 `file` 预签名直传（计算 SHA-256 + `base64url`、秒传判断、直传 S3、`confirm`）与 `avatar` 坐标保存（二次调整裁剪框仅调 `avatar/set` 不重传原图，渲染地址固定拼接 `/img/<hash>/<x>-<y>-<size>/<w>.avif`），直接对接 `UserConf.init`。
  - `Site.api`（新增）：封装站点增删改查、多域名绑定与在线勾选模块调用，供控制台页面直接挂载。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：新接口禁对象用数组及导出下标常量，状态码统一数字常量，无 `class`，无聚合导出。
- 密码哈希采用标准 WebCrypto API（`crypto.subtle`），兼容 Workers 与 Bun。
- 所有业务写入经 `op/` 与生成的审计命令视图记录 `evt`，`evt.val` 严禁写入密码明文、哈希或验证码明文。
- WebC 核心 UI 组件（`Auth`、`UserConf`、`ImgCrop`、`Captcha`）不得出现任何后端 API 路径或 `fetch` 依赖，所有网络协议收敛在各自的 `<组件名>.api` 组件中。

## 验收标准

- 真实 PG 验证完整闭环：发码无验证码返回 `428` -> 通关后发码并在后端日志看到验证码 -> 注册登录 -> 多账号同设备切换/单退/全退/忘记 -> 找回密码（同样触发 `428`）。
- 验证未登录访问 `route/user/*` 全部返回 `401`。
- 验证通过 `UserConf.api` 上传头像时原图直传 RustFS、数据库只存 SHA-256 二进制 hash 与裁剪坐标，二次打开 `ImgCrop` 调整坐标不触发二次 S3 上传。
- 验证 `Auth`、`UserConf`、`ImgCrop` 核心组件自身打包时不含任何后端 API 调用代码。
