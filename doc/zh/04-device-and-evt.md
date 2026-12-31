# 设备环境留痕与事件审计

用户操作统一进入 `evt` 表，业务表通过 `evt_id` 外键关联操作记录。

IP 与 User-Agent 拆分到环境快照表中，只在发生变化时追加记录。

## 设备与环境快照

`device` 模块拆分以下结构：

- `agent`（基础共享表）：按 128 位哈希 `hash` 去重存储 User-Agent 文本，跨站点共享
- `device`（租户隔离表）：存放 32 字节随机 `token` 与当前 `env_id`、`env_hash`
- `device_env`（租户隔离表）：记录变更时的 `device_id`、`agent_id`、`ip`、`tz`、`lang`、`env_hash` 与时间戳

请求携带 `device_token` Cookie 时，服务端计算 `(ip, tz, lang, ua_hash)` 的聚合哈希 `env_hash`。

哈希与 `device.env_hash` 一致时直接复用既有 `env_id`，零额外写入。

哈希变化时按需入库 `agent`，追加一条 `device_env` 并更新 `device` 当前快照。

## 核心事件表

`evt` 模块拆分以下结构：

- `evt_kind`（基础共享表）：事件名称字典，确保所有站点共享同一套事件编号
- `evt`（租户隔离表）：记录 `kind_id`、`uid`、`op_id`、`env_id`、`ts` 与 `val`

`evt.env_id` 为外键指向 `device_env(id)`，系统内部任务允许为 `NULL`。

`evt.val` 使用 `JSONB`，在 `psql` 或 pgAdmin 中可以直接阅读和按字段检索。

禁止把密码、令牌或一次性验证码明文写入 `evt.val`。

## 审计视图与外键写入

参考 `/Users/z/rs/db/base0` 的视图模式，开发者编写 `op/` 纯写入函数：

```sql
-- 业务写入接收 evt_id 并写入外键列
CREATE OR REPLACE FUNCTION item_add_op(
  p_evt_id u64,
  p_uid u64,
  p_title TEXT
)
RETURNS u64
LANGUAGE sql
AS $$
  INSERT INTO item (evt_id, uid, title)
  VALUES (p_evt_id, p_uid, p_title)
  RETURNING id;
$$;
```

生成器自动生成审计命令视图与 `INSTEAD OF INSERT` 触发器：

- 先向目标模式的 `evt` 插入一条记录并取得 `evt_id`
- 在同一事务内调用 `item_add_op(evt_id, ...)` 写入业务表
- 任一步失败时整体回滚，不留孤立事件或无来源业务行

生成器同时做静态检查，禁止业务路由绕过 `op/` 直接裸写业务表。

底层基础设施表与短期安全凭据表（`table_upgrade`、`agent`、`device`、`device_env`、`evt_kind`、`evt`、`captcha_issue`、`captcha_token`、`auth_code`）列入白名单，不产生递归审计。

## 事件编号双态切换

事件名称默认按 `<模块名>.<表名>.<动作>` 收集。

- 开发态：导入 `gen/evt_id.dev.js` 时直接连接本地数据库，幂等写入并查出 `base_schema.evt_kind` 中的编号
- 部署态：`cli deploy` 在完成升级后从目标库导出纯静态常量文件 `gen/evt_id.prod.js`

打包器在构建时用 `evt_id.prod.js` 替换开发态模块，线上运行时不含任何事件查表代码。
