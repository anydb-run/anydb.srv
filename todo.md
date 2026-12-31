# srv 重构待办

`srv/` 正在按统一跨平台架构重构（不保留向下兼容），划分为 `cli/`、`lib/pg/`、`lib/gen/`、`mod/` 与 `sslops/`（内置 `docker/`、`conf/` 与 `dev.js`），支持 Cloudflare Workers 与 AnyDB Worker 双端部署、可配置模式、站点增删改查、多域名绑定、在线勾选启用模块、跨节点无状态验证码、SHA-256 直传 S3、头像坐标存库与 2x AVIF 裁剪缓存反代，以及 WebC 后端无关 `.api` 组件对接。

- [中文教程](doc/zh/README.md)
- [重构任务清单与架构约定](issue/README.md)
- [本地 PG 与 RustFS 开发环境](sslops/docker/README.md)
- [JS 代码规范](skill/js.md)
