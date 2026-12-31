# @anydb.run/pg

用同一段 SQL 访问 AnyDB Worker 内置数据库、Cloudflare Hyperdrive 和本地 PostgreSQL。按构建目标选择入口，AnyDB 进程内查询无需加载网络驱动。包没有第三方运行时依赖。

## 查询

`@anydb.run/pg/sql` 返回 `[query, end]`。查询结果是按 SQL 列顺序排列的二维数组，没有记录时返回 `[]`。下面的[示例](./examples/query.js)适用于支持 `u64` 的数据库。

```js
import open from '@anydb.run/pg/sql'

const tenantById = async (target, id) => {
  const [query, end] = await open(target)
  try {
    const [row] = await query(
      'SELECT id::text AS id, name FROM tenant WHERE id = $1::u64',
      [id],
      ['id']
    )
    return row ?? null
  } finally {
    await end()
  }
}

export default tenantById
```

Worker 传入 `env.PG`，本地传入 PostgreSQL 连接串。`end()` 在网络模式下关闭连接，在进程内只关闭当前查询句柄。

## 连接启动参数

通过 PostgreSQL 协议直连 AnyDB 时，可在连接串中显式开启该连接的外键检查。

```text
postgresql://alice@localhost/app?options=-c%20anydb.foreign_key_checks%3Don
```

驱动将 `options` 解码一次，以 `-c anydb.foreign_key_checks=on` 发送给服务端。未设置或留空时省略该参数。连接原生 PostgreSQL 时保留原连接串即可。AnyDB Worker 内置 PG 对象默认关闭外键检查。进程内绑定没有网络启动包，不读取此参数。

## 选择平台

查询统一从 `@anydb.run/pg/sql` 导入，兼容接口从 `@anydb.run/pg` 导入。构建工具按 `package.json` 中的条件顺序选择驱动。

- AnyDB Worker 同时启用 `anydb` 和 `workerd`。`anydb` 优先，直接调用进程内绑定的 `prepare().raw()`。
- Cloudflare Workers 通过 `workerd` 选择 Hyperdrive，读取绑定的 `connectionString`，使用 `cloudflare:sockets`。
- Node 和 Bun 走 `default`，通过 Node 网络接口连接 PostgreSQL。

原来从 `@anydb.run/pg/anydb`、`@anydb.run/pg/cf` 或 `@anydb.run/pg/local` 导入的代码，改用 `@anydb.run/pg/sql`。自定义构建如果只启用了 `worker`，请改用 `workerd`。

在包目录执行 `bun run size` 可查看各入口的原始字节数、压缩字节数、gzip 字节数和模块列表。

## 无符号整数

`query(sql, param_li, u64_li)` 的后两个参数可省略。内置绑定不提供列类型，网络端扩展的类型编号也会因库而异。请在第三个参数中声明结果里的 `u64` 列。未声明的列保持驱动返回值，纯数字文本也不会被猜成整数。

```js
const [[id, serial]] = await query(
  'SELECT id::text AS id, serial::text AS serial FROM item WHERE id = $1::u64',
  [42],
  ['id', ['serial', BigInt]]
)
```

- 用列名或从零开始的列号声明字段。上例也可写成 `[0, [1, BigInt]]`。重名列使用列号。
- 默认返回 `number`。超过 `Number.MAX_SAFE_INTEGER` 时抛错，提示列名、列号和对应的 `BigInt` 配置。指定 `BigInt` 后小值也返回 `bigint`。`NULL` 保留为 `null`。
- 大整数参数传 `bigint` 或十进制字符串。驱动将 `bigint` 作为十进制文本绑定，SQL 用 `$1::u64` 指定类型。结果用 `::text` 确保精度。已失真的 JS 数字无法恢复，驱动会拒绝不安全的整数参数。

## 兼容接口

原有 `import pg from '@anydb.run/pg'` 保留 D1 风格接口和原有返回格式。构建时设置 `anydb` 条件可排除网络驱动，此时只接受进程内绑定。未设置时仍会按目标自动选择绑定或网络连接。

- `db.prepare(sql).bind(...param_li)` 支持 `all()`、`first(col?)`、`raw(opt?)` 和 `run()`。
- `db.batch(stmt_li)` 按顺序批量执行语句。进程内事务需要宿主支持，不能用跨会话的多条 SQL 模拟交互式事务。
- `db.exec(sql)` 执行原始语句，`db.begin(fn)` 可用于同一连接上的交互式事务。使用后调用 `db.end()` 或 `await using`。
- `@anydb.run/pg/tag` 提供标签模板查询。连接选项使用 `[[键, 值], ...]` 数组。

网络驱动将安全范围内的 `int8` 解码为数字，更大的值和 `numeric` 保留十进制字符串。`bytea` 返回 `Uint8Array`，`json` 和 `jsonb` 返回解析结果。错误包含数字 `code` 及服务端提供的 `sqlState`、`severity`、`detail` 和 `hint`。
