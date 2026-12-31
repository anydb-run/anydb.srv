# 数据库模块与表级升级

每个业务模块独立放在一个目录中，按表管理结构、升级脚本、写入函数、触发器与对外查询。

## 模块目录结构

```text
mod/item/
├── dep.js
├── init.js
├── route/
│   └── item/
│       └── add.js
└── pg/
    └── item/
        ├── ddl.sql
        ├── upgrade/
        │   └── 2.js
        ├── op/
        │   └── add.sql
        ├── trigger/
        └── api/
            └── list.sql
```

- `dep.js`：声明前置依赖模块，生成器据此完成拓扑排序与菱形依赖去重
- `init.js`：只负责本模块自身的幂等初始化，由生成器按依赖顺序统一调度
- `ddl.sql`：当前最新表结构、序列、索引与外键，不写死模式名
- `upgrade/`：表级升级脚本，版本号从 `2` 开始连续递增
- `op/`：纯写入 SQL 函数，接收 `evt_id` 写入业务表外键
- `trigger/`：表级触发器 SQL
- `api/`：查询与权限校验 SQL 函数

## 依赖声明与初始化

`dep.js` 导出依赖数组，兼容本包模块、第三方 npm 包与本地目录：

```js
export default ['@anydb.run/mod/evt']
```

`init.js` 只做自身幂等数据准备，不直接调用依赖模块的初始化：

```js
// 参数由生成器编译后的总入口传入
export default async (query, schema, base_schema) => {
  await query(
    'INSERT INTO "' + base_schema + '".evt_kind (val) VALUES ($1) ON CONFLICT (val) DO NOTHING',
    ['item.item.add']
  )
}
```

## 编写升级脚本

纯 SQL 变更可写 `upgrade/2.sql`，需要组合改表与数据回填时写 `upgrade/2.js`：

```js
// 从版本 1 升级到版本 2，在同一事务内执行
export default async (query, schema) => {
  await query(
    'ALTER TABLE "' + schema + '".item ADD COLUMN pinned boolean NOT NULL DEFAULT false'
  )
  await query(
    'CREATE INDEX item_pinned_idx ON "' + schema + '".item (pinned, id DESC)'
  )
}
```

引导表 `table_upgrade` 位于基础模式，按 `(schema_name, mod_name, table_name)` 记录每张表的已完成版本号与更新时间。

- 新表直接执行最新 `ddl.sql` 并写入当前最大版本号
- 已有表按版本号递增逐版执行，每张表每一版本独占事务
- 某一步失败立即回滚该事务，错误信息指出模式名、模块名、表名与目标版本号
- 库内版本高于代码版本时拒绝降级

## 结构防漂移校验

测试工具会在隔离模式中分别执行「最新 `ddl.sql` 建表」与「旧版建表并逐版运行 `upgrade/`」。

比对结果覆盖列名、类型、默认值、非空约束、主键、唯一约束、外键与索引，存在差异时直接报出 diff。

## 使用驱动与自动释放

业务脚本与测试直接从 `@anydb.run/pg/sql` 打开句柄，用 `await using` 自动释放连接：

```js
import open from '@anydb.run/pg/sql'

const itemCount = async (target, schema) => {
  await using db = await open(target)
  const [query] = db,
    [[total]] = await query(
      'SELECT count(*)::text FROM "' + schema + '".item',
      [],
      [[0, BigInt]]
    )
  return total
}
```

`u64` 与 `u128` 字段统一在 SQL 中转换为文本并在第三个参数中声明解码类型，避免浮点数精度丢失。
