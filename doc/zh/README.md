# AnyDB 服务框架

一套代码部署到 Cloudflare Workers 与 AnyDB Worker。

本地使用 Bun 启动服务，数据库差异由 `@anydb.run/pg` 屏蔽。

业务按模块拆分，表结构、升级脚本、写入审计与文件路由放在同一个目录中。

单个站点可以直接部署，多站点场景可以在数据库中按站点勾选模块并复用同一条数据库连接。

## 教程目录

- [快速上手](01-quickstart.md)：安装命令行、初始化配置、编写第一个路由并启动本地服务
- [文件路由与参数注入](02-route-and-param.md)：路径映射规则、保留参数、数组解包与按需摇树裁剪
- [数据库模块与表级升级](03-mod-and-pg.md)：模块目录约定、依赖声明、单表升级与结构防漂移校验
- [设备环境留痕与事件审计](04-device-and-evt.md)：环境快照去重、操作日志外键与事件编号双态切换
- [多站点模式与批量升级](05-multi-site.md)：自定义基础模式、在线勾选模块、按域名切换模式与并发升级
- [验证码与前端组件接入](06-captcha-and-webc.md)：跨节点无状态核验、声明式拦截与 WebC 组件对接
- [构建与双端部署](07-deploy.md)：无 Wrangler 发布到 Cloudflare Workers 与 AnyDB Worker
- [对象存储直传与头像裁剪](08-file-and-avatar.md)：SHA-256 直传 S3、裁剪坐标存库、2x AVIF 反代与本地 `pg_rustfs` 环境

## 配套规范

- [JS 代码规范](../../skill/js.md)
- [重构任务清单](../../issue/README.md)
