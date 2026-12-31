# 验证码与前端组件接入

`captcha` 模块封装 `i/captcha` 编译出的 `captcha.wasm` 与 `rule.js`，无需 Worker 本地内存状态，可跨实例水平扩展核验。

协议与 WebC 的 `Captcha`、`Auth`、`UserConf` 组件直接对齐。

## 跨节点无状态核验

待核验题目与一次性通关令牌都保存在目标站点的 PostgreSQL 模式中：

- `captcha_issue`：保存随机题号、随机种子 `entropy` 与 `issued_ms`，发题时刻取 PostgreSQL `clock_timestamp()`，所有 Worker 节点共享同一时钟域
- `captcha_token`：核验通过后签发的随机一次性令牌，带 `device_id` 与过期时间 `expire_ts`

发题与核验流程：

- `POST /captcha`：生成题号与随机种子，输出固定长度二进制题包，写入 `captcha_issue` 并返回 `application/octet-stream`
- `POST /captcha/verify`：对 `captcha_issue` 执行原子 `DELETE ... RETURNING entropy, issued_ms, now_ms`，在当前 Worker 实例的 WASM 中重建票据并调用 `verify`
- 核验通过后写入 `captcha_token`，设置 `HttpOnly` 的 `cap` Cookie（同时附带 `X-Captcha-Token` 响应头），返回 `204`
- 核验失败、题号不存在或二次提交返回 `422`

每次操作顺带小批量清理过期记录，避免全表扫描。

## 声明式路由保护

任何路由只需在参数列表中声明 `captcha`，生成器自动挂载原子查删守卫：

```js
// 参数包含 captcha 时，未携带有效通关令牌直接返回 428
export default async (query, schema, device_id, captcha, target) => {
  // 执行发码逻辑
  return 1
}
```

守卫从 `cap` Cookie 或 `X-Captcha-Token` 请求头取出令牌，执行原子 `DELETE` 并匹配 `device_id` 与过期时间，同时过期清理 Cookie。

未命中时直接短路返回 `428`，命中后才继续进入业务函数。

## 邮件验证码与开发调试

`auth` 模块通过可注入钩子发送邮件或短信验证码。

开发阶段默认在服务端终端执行 `console.log` 打印验证码，方便本地完成注册与找回密码联调。

涉及发送邮件、注册、找回密码与换绑联系人的路由统一声明 `captcha` 参数，自动触发人机验证。

## 对接 WebC 组件

WebC 核心 UI 组件（`Auth`、`UserConf`、`ImgCrop`、`Captcha`）不耦合具体后端路径。

后端协议调用按组件拆分到独立的 `<组件名>.api` 组件中：

- `Captcha.api`：对接 `POST /captcha` 与 `POST /captcha/verify`
- `Auth.api`：封装注册、登录、找回密码与多账号会话接口，拦截 `428` 后唤起 `Captcha.api` 弹窗并在通关后重试原请求
- `UserConf.api`：封装资料修改、联系管理、`file` 预签名直传与 `avatar` 裁剪坐标保存
- `Site.api`：封装站点增删改查、多域名绑定与在线勾选模块接口

`ImgCrop` 导出原图文件与像素裁剪框坐标 `[file, x, y, size, width, height]`，调整已有头像裁剪框时只提交新坐标，不重传原图。

```js
import captchaInit from 'webc/ui/Captcha.api/_.js'
import authApi from 'webc/ui/Auth.api/_.js'
import userConfApi from 'webc/ui/UserConf.api/_.js'

// 打开验证码弹窗，通关后自动重试原请求
const [, captchaOpen] = captchaInit('/captcha'),
  authBind = authApi(captchaOpen),
  userConfBind = userConfApi(captchaOpen)
```

需要接入第三方登录或正式邮件网关时，通过模块钩子注入对应纯函数即可。
