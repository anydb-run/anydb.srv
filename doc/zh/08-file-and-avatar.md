# 对象存储直传与头像裁剪

文件与头像保存在 S3 兼容的对象存储中，数据库保存二进制哈希与头像裁剪坐标。

前端通过预签名地址直传对象存储，后端不转发文件字节流。

## 哈希算法

Cloudflare Workers 与浏览器的标准 `crypto.subtle` 接口不支持 SHA-3。

框架统一使用 `SHA-256`：

- 浏览器与运行时原生硬件加速，零第三方依赖
- 二进制长度固定，直接存入 PostgreSQL `BYTEA` 列
- 编码为无填充 `base64url` 作为对象存储文件名
- 与 AWS S3 SigV4 的 `x-amz-content-sha256` 校验保持一致

```js
// 计算文件 SHA-256 并编码为 base64url 对象名
const hashOfFile = async (file) => {
  const buf = await file.arrayBuffer(),
    digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf))
  return [
    digest,
    digest.toBase64({ alphabet: 'base64url', omitPadding: true })
  ]
}
```

## 预签名直传流程

`file` 模块拆分 `file_obj`、`file_ref` 与 `file_quota` 表，配合触发器维护用户已用空间。

- 前端先计算文件哈希与字节大小，请求 `POST /file/presign`
- 若 `file_obj` 已有同哈希且已确认落盘，接口直接返回秒传结果
- 否则后端用 WebCrypto 签发绑定 `x-amz-content-sha256` 与 `Content-Type` 的预签名 `PUT` 地址
- 浏览器直传对象存储后调用 `POST /file/confirm`
- 后端发起签名 `HEAD` 校验对象字节长度，再标记落盘并写入 `file_ref`

预签名锁定了内容哈希，上传字节被篡改时对象存储会直接拒绝写入。

## 头像坐标存库

`avatar` 表记录用户编号 `uid`、原图二进制 `hash` 与原图像素裁剪框 `x`、`y`、`size`。

数据库不保存裁剪后的衍生图片。

用户重新拖动裁剪框时，前端只调用 `POST /avatar/set` 更新坐标，无需重新上传原图。

## 高清屏 AVIF 反代裁剪

头像统一按高清屏 `2x` 输出有损 AVIF，不提供 DPI 调整参数。

反代路径格式固定：

```text
/img/<43位 base64url SHA-256>/<x>-<y>-<size>/<逻辑宽度>.avif
```

```js
// 按逻辑宽度生成 2x AVIF 反代地址
const avatarUrl = (origin, hash, x, y, size, width) =>
  origin + '/img/' + hash + '/' + x + '-' + y + '-' + size + '/' + width + '.avif'
```

- 逻辑宽度限定在白名单：`32`、`48`、`64`、`96`、`128`、`256`
- 物理输出宽高固定为逻辑宽度的两倍
- Nginx 转发至内网 imgproxy 执行按左上角像素裁剪并转为有损 AVIF
- 响应头写入 `Cache-Control: public, max-age=31536000, immutable` 并开启本地磁盘缓存

## 启动本地开发环境

项目模板自带 `docker/` 编排，同时拉起线上 `anydb/pg:latest`、RustFS、imgproxy 与 Nginx 缓存反代：

```sh
cd sslops/docker
./up.sh
```

脚本启动后自动创建默认桶 `srv` 并配置直传所需的 CORS 规则。

后续对接 AnyDB 调试时，将配置中的数据库连接与对象存储端点切换为 AnyDB 地址即可。
