# 按表细粒度升级引擎与防漂移校验

## 背景与目标

在 `@anydb.run/gen` 中实现按「模式 + 模块 + 表」三键细粒度追踪的数据库建表、线上动态按模块同步（`schemaSync`）与按站点实际启用模块差异化批量升级（`tenantUpgradeBatch`）引擎。引导表 `table_upgrade` 集中存放在 `base_schema`，一张表即可掌握全平台所有子用户每张表的版本号并精确定位升级失败；同时提供单模式与多模式跨外键场景下的结构防漂移校验工具。

## 范围与接口设计

- 引导表 `table_upgrade` 定义（固定位于 `base_schema`，拒绝任何 `mig`、`up` 类缩写命名）：
  - `schema_name TEXT NOT NULL`：目标模式名（单模式应用时即 `base_schema`）。
  - `mod_name TEXT NOT NULL`：模块名称。
  - `table_name TEXT NOT NULL`：表名称。
  - `version u32 NOT NULL`：已完成版本号（初始为 `1` 或建表时对应的最大版本）。
  - `updated_at u64 NOT NULL`：最近一次升级完成的 Unix 秒级时间戳。
  - 主键为 `(schema_name, mod_name, table_name)`。
  - 可选附带 `table_upgrade_history` 历史表，记录每次升级的模式、模块、表、起止版本、耗时与时间戳，便于线上审计排查。
- 升级脚本目录与接口约定：
  - 脚本位于 `pg/<表名>/upgrade/<版本号>.js` 或 `<版本号>.sql`，版本号从 `2` 开始连续递增（`2` 表示从版本 `1` 升级到版本 `2`）。
  - `.js` 升级脚本默认导出异步纯函数 `async (query, schema, base_schema) => {}`，同一事务内可组合显式模式限定的 DDL 改表与数据回填逻辑。
  - `.sql` 升级脚本经任务 02 AST 重写为参数化模板后按语句顺序执行，适用于纯结构变更。
  - 同一版本号同时存在 `.js` 与 `.sql`、版本号不连续、小于 `2` 或含非法文件名时，在校验阶段立即报错拦截。
- 动态模块同步接口 `schemaSync(query, schema, base_schema, mod_name_li, mod_map)`（线下 `cli migrate`、线上开站与在线增勾模块共用）：
  - 先对 `schema`、`base_schema` 执行 `schemaAssert` 并获取 PG 咨询锁 `pg_advisory_xact_lock(hashtext(schema))`。
  - 根据传入的已勾选模块名列表 `mod_name_li`，结合 `mod_map` 自动计算完整依赖拓扑闭包（例如勾选 `['auth', 'note']` 自动补齐前置 `device`、`evt`、`captcha`），保证不漏建依赖表。
  - 确保目标模式存在（`CREATE SCHEMA IF NOT EXISTS`）。
  - 对闭包内每张表：在 `table_upgrade` 无记录则执行最新 `ddl.sql` 并写入最大版本（开站后新增勾选的模块也会在此自动增量建表）；已有记录且版本最新则跳过；库内版本高于代码版本则立即拒绝降级并报错；落后版本按版本号递增逐版执行。
  - 单表每一版本在独立事务中执行脚本并更新 `table_upgrade.version`，失败立即回滚该步事务并抛出精确定位 `[schema_name, mod_name, table_name, from_version, to_version]` 的错误，已完成的前序版本保持一致且可幂等重跑。
  - 同步更新闭包内各模块的审计命令视图、触发器与 SQL 函数，并仅对尚未完成初始化的模块执行幂等 `init.js`。
- 差异化跨租户批量升级接口 `tenantUpgradeBatch(query, base_schema, mod_map, opt_li)`：
  - 执行前先确保 `base_schema` 已完成升级与 `evt_kind` 同步。
  - 联合查询 `base_schema.site`、`base_schema.site_mod`（仅 `enabled = true` 的模块）与 `base_schema.table_upgrade`：每个子用户模式仅升级自己已启用模块闭包中落后或新增的表，绝不为未勾选模块建表，已全部最新的站点直接跳过。
  - 支持通过配置数组参数指定并发度（如默认 `8`）或限定指定模式列表，逐个模式获取独立咨询锁防并发冲突。
  - 单个租户某张表失败只回滚该步并记录失败元组 `[schema_name, mod_name, table_name, from_version, to_version, err]`，不中断其余租户升级；返回汇总数组 `[ok_li, skip_li, fail_li]`，修复后重跑自动断点续升。
- 结构防漂移校验工具：
  - 同时支持验证单模式场景与「独立 `base_schema` + 租户 `schema`」跨模式外键场景。
  - 在隔离临时模式上分别运行「全新执行最新 `ddl.sql`」与「从版本 `1` 基线建表并逐版执行 `upgrade/`」，规范化提取 `information_schema` 与 `pg_catalog` 的列定义、默认值、非空约束、主键、唯一约束、跨模式外键与索引进行逐项比对，发现差异即输出可读 diff 并失败。

## 关键实现细节与约束

- 严格遵循 [JS 代码规范](../../skill/js.md)：接口禁用对象，配置使用数组 `[[键, 值], ...]` 并导出键常量，返回值采用数组并导出下标常量，纯函数无 `class`。
- 升级前必须先升级 `base_schema` 再升级租户模式，确保跨模式外键引用的基础表结构与 `evt_kind` 已就绪。
- 命名统一使用 `table_upgrade`、`upgrade/`，禁止缩写为 `mig` 或 `up`。
- 删除子用户模式时提供配套清理辅助函数，在 `DROP SCHEMA "<schema>" CASCADE` 后同步删除 `base_schema.table_upgrade` 中对应 `schema_name` 记录。

## 验收标准

- 真实 PG 测试覆盖单模式与独立 `base_schema` + 租户模式两种布局的首次建表、连续 `1 -> 2 -> 3` 升级、幂等重跑与防降级拦截。
- 验证线上先勾选 `['note']` 调用 `schemaSync` 建站，随后追加勾选 `['note', 'auth']` 再次调用 `schemaSync`：已有的 `note` 表数据完好未重建，`auth` 与 `captcha` 表自动增量建出并登记版本号。
- 模拟两个启用不同模块的站点并发批量升级（含 `1` 个模拟第 `3` 版抛错），验证只升级各自勾选的模块、未勾选模块不建表、失败站点停在版本 `2` 并准确回报定位元组，重跑实现断点续升。
- 结构防漂移工具在单模式及跨模式外键场景下均能检出漏写 `NOT NULL`、遗漏索引或外键目标模式不一致等漂移。
