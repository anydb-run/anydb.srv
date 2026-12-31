# 文件路由与参数注入

生成器使用 `oxc-parser` 扫描 `route/` 目录，把文件路径直接映射为请求路径。

导出函数的参数名决定需要注入的上下文、数据库能力与前置守卫。

## 路径映射规则

- `route/ping.js` 默认导出对应 `POST /ping`
- `route/auth/login.js` 默认导出对应 `POST /auth/login`
- `route/item/list.js` 具名导出 `GET` 对应 `GET /item/list`
- `route/captcha.js` 默认导出对应 `POST /captcha`

## 保留参数清单

函数参数命中以下名称时，生成器自动注入对应值或挂载前置检查：

- `req`：原始 Web Standard `Request` 对象
- `env`：运行时环境变量与绑定
- `query`：当前请求复用的 PostgreSQL 查询函数
- `schema`：当前站点模式名，已通过标识符安全校验
- `base_schema`：配置文件声明的基础模式名
- `ip`：按可信代理顺序解析的客户端真实 IP
- `device_id`：当前请求设备编号，首次访问自动注册并附带 `HttpOnly` Cookie
- `env_id`：当前设备环境快照编号，环境变化时自动追加记录
- `uid`：要求已登录，未登录直接返回 `401`
- `uid_or_0`：允许访客访问，未登录传入 `0`
- `op_id`：操作员编号，本人操作默认传入 `0`
- `captcha`：挂载一次性验证码原子查删守卫，未通过直接返回 `428`

其余参数按声明顺序从请求体 JSON 数组中解包传入。

```js
// 登录并完成验证码后才允许执行，title 与 body 从请求体数组按位置传入
export default async (query, schema, uid, captcha, title, body) => {
  const [row] = await query(
    'SELECT id::text FROM "' + schema + '".item WHERE title = $1 AND uid = $2::u64',
    [title, uid],
    ['id']
  )
  return row ?? [title, body]
}
```

前端调用该接口时只传非保留参数：

```js
const res = await fetch('/item/add', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(['标题', '正文'])
})
```

## 惰性提取与单次查库

设备信息与会话信息只在路由声明了对应参数时查询数据库。

同一个请求内只提取一次并缓存复用，未声明这些参数的路由不会触发额外查询。

## 摇树裁剪

生成器输出静态扁平的 `gen/router.js`，全部采用字面量导入，不生成动态 `import()` 或运行时反射注册表。

配合各包 `"sideEffects": false` 声明，打包器按实际引用裁剪代码：

- 项目中没有路由声明 `captcha` 时，打包产物完全不包含验证码逻辑与 `captcha.wasm`
- 没有路由声明 `uid` 或 `uid_or_0` 时，打包产物不包含会话查询代码
- 没有启用 `site` 模块时，打包产物不包含域名路由逻辑
