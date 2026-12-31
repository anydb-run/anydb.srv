# 本地 PostgreSQL 与 RustFS 开发环境

直接拉取线上 `anydb/pg:latest`（含 `anydb_pgext`）、RustFS 对象存储、imgproxy 图片处理服务与 Nginx 缓存反代。

## 启动与停止

```sh
./up.sh
./down.sh
```

`up.sh` 自动加载 `docker/.env`（由 `init` 生成并软链指向 `../conf/docker/env`，已被 `.gitignore` 忽略），启动后自动运行 `node ./init.js` 创建默认存储桶 `srv` 并配置浏览器直传 CORS 规则。

销毁全部本地数据卷时执行：

```sh
./down.sh -v
```

## 默认本地端口

- PostgreSQL：`127.0.0.1:45432`（可通过 `PG_PORT` 覆盖）
- RustFS S3 接口：`127.0.0.1:49000`（可通过 `S3_PORT` 覆盖）
- RustFS 控制台：`127.0.0.1:49001`（可通过 `S3_CONSOLE_PORT` 覆盖）
- 图片裁剪缓存反代：`127.0.0.1:49002`（可通过 `IMG_PORT` 覆盖）

## Logo 裁剪反代地址

Nginx 接收固定格式的请求路径并代理到内网 imgproxy，输出有损 AVIF 并永久缓存：

```text
/img/<43位 base64url SHA-256>/<x>-<y>-<size>/<逻辑宽度>.avif
```

- 逻辑宽度白名单：`32`、`48`、`64`、`96`、`128`、`256`
- 物理输出固定按高清屏 2x 计算，不提供 DPI 参数
- 响应头包含 `Cache-Control: public, max-age=31536000, immutable`
