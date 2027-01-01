# 网站和 PostgreSQL 的边界

一个部署使用一个专门的 PG 数据库。Docker PG 和 AnyDB 的 PG 入口执行同一组建表、授权和升级语句。创建网站不创建数据库，不调用 AnyDB 的租户管理接口。

```text
网站用户 42
  └─ 网站 site_42                         应用所有权
       ├─ app_user、app_user_email          网站自己的数据
       ├─ site_42_ro ← 多个 PG 登录角色       只读
       └─ site_42_rw ← 多个 PG 登录角色       读写

网站用户 56
  └─ 网站 site_56                         同一个库，另一个模式
```

网站用户是控制台使用者。app_user 是每个网站自行管理的用户。PG 登录角色只用于连接和访问被授予的数据。以后可以把一个网站关联到一个应用租户，再单独设计团队与成员，无需把租户层级写入 PG 角色。

## 第一层，网站服务

- [网站接口](../mod/site/src/service.js)从认证结果取得用户编号。当前每个用户对应一个网站。建站返回可直接用于限定表名的模式名，例如 site_42。重复请求返回同一个名字。
- [模式管理](../pkg/gen/upgrade.js)维护私有的 site_control.site。id 是当前网站所有者编号，version 是已经完成的版本。应用代码按顺序建表，升级失败不能把版本提前。网站账号无权修改版本。
- [账号管理](../mod/site/src/pgRole.js)在 site_control.login 登记签发的账号、归属和角色编号，供控制台列出和回收。它不保存密码或权限。控制台用 pg_has_role 检查是否已继承本站写组。
- PG 以管理员身份执行迁移，管理员拥有表。两个不可登录组只有模式 USAGE 和相应表权限。读写包含增删改查，不含建表、临时表、触发器或转授。连接权单独发给登录角色。PUBLIC 默认没有数据库权限。

## 第二层，PG 引擎

表名和行为对照相邻的 ref/protocol/postgres。原生 PG 和 AnyDB 都由数据库自己执行 SQL。服务不复制 PostgreSQL 的系统表，也不靠业务触发器同步权限。

| 客户端对象 | PostgreSQL 源码 | AnyDB 实现边界 |
| --- | --- | --- |
| pg_authid、pg_auth_members | src/include/catalog/pg_authid.h、pg_auth_members.h | 登录角色和成员关系由引擎维护，查询读取同一份角色快照 |
| pg_roles、pg_user、pg_group、pg_shadow | src/backend/catalog/system_views.sql | db/pg/sysview 按登录能力筛选，隐藏或限制口令列 |
| pg_database.datacl、pg_namespace.nspacl、pg_class.relacl | src/backend/catalog/aclchk.c | db/pg/engine 的对象权限负责连接、模式和表的访问判断 |
| pg_default_acl | src/include/catalog/pg_default_acl.h | 按创建者和模式设置新表的初始权限，不替代已有表的 GRANT |
| pg_db_role_setting | src/include/catalog/pg_db_role_setting.h | 登录时载入当前库的默认模式，不依赖客户端请求带入站点编号 |
| pg_trigger、pg_proc | src/backend/commands/trigger.c | 触发器定义引用函数。创建时检查表的 TRIGGER 和函数的 EXECUTE。执行器调用已有函数，目录展示同一份定义 |

触发器只有一条执行路径。AnyDB 的 sql/ddl/policy_trigger 处理定义和授权，tier2/trigger 负责执行，sysview 读取引擎目录。应用只有在业务确实需要自动处理数据时才安装触发器。建站、迁移、签发角色都使用显式 SQL。

## 第三层，底层存储

保留 AnyDB 已有的事务、索引、元数据存储和缓存失效机制。原生引擎管理租户的能力独立存在。移除给 srv 生成租户副本的专用 SQL 导出器、模板和控制台接口。

本轮不增加公共权限 crate。PostgreSQL 的授予人、角色继承、默认权限和触发器语义都留在 PG 适配层。其他协议若出现第二套真实实现，再按两边共同需要的数据操作提取接口。不同引擎不共用身份。

### 一条 GRANT 到底写到哪里

以 `GRANT site_42_ro TO alice` 为例，应用把语句发给 PG。原生 PostgreSQL 自行维护系统目录。AnyDB 的调用关系如下。

1. `db/pg/engine/src/sql/ddl/acl_owner.rs` 解释角色授权，确认执行者有权操作。
2. `db/pg/engine/src/engine/org_role.rs` 在已有引擎命名空间里写入成员关系 `db_user_member`。角色属性来自 `db_user` 和 `db_user_pg`。引擎仍用内部组织编号隔离目录，一个网站不会增加一个组织。
3. `db/pg/sysview` 把成员关系投影为 `pg_auth_members`。切换角色、继承判断与目录展示使用同一份角色数据。控制台通过 `pg_has_role` 查询继承结果。
4. `GRANT SELECT ON ...` 是另一种操作。它授予角色访问对象的权利，由 `engine/acl` 解释并经 `catalog_store/acl` 持久化。只有成员关系和对象授权都成立，alice 才能通过组读表。

现有 `rel/engine/sys` 定义了内部行格式，其中 `db_user_pg` 是 PG 专用记录。它与通用的事务、索引和行编解码不同。未来接入其他协议时，不把这张表或现有的成员关系主键直接当成跨引擎标准。具体差异见[权限兼容清单](../issue/ing/09-mod-site.md)。

### 为什么还要记录角色编号

登录名可以重复使用。假设管理员删除了 alice，再创建一个同名角色，原网站不应有权重置新角色的密码。签发时保存 `pg_roles.oid`，重置和撤销前同时核对归属、名称和 OID。成功提交后用 `pg_stat_activity.usesysid` 找到旧登录的连接，调用 `pg_terminate_backend`。切换角色和休眠恢复都不能改变原登录身份。

本轮调整了 AnyDB 内部角色默认设置的存储格式，未提供旧格式迁移。联调使用空白开发实例。站点版本迁移只升级站内业务表，不能升级引擎目录。

## 如何决定代码放在哪里

先问一个问题。如果把 PostgreSQL 换成 MariaDB，现有代码还有完全相同的输入、结果和错误含义吗？答案为是，才把这段操作放到底层。规则不同而步骤相同的地方由引擎传入策略。只有 PG 用到的行为留在 db/pg。

| 边界 | 负责什么 | 现有代码 |
| --- | --- | --- |
| 物理存储 | 键值读写、事务、冲突检测、提交事件 | spi/kv、rel/engine/store |
| 关系目录 | 分配对象编号、保存元数据、索引、按提交版本失效 | rel/engine/autoid、rel/engine/catalog |
| SQL 通用执行 | 行镜像、语句队列、递归深度、转换表、触发器分派、执行取消 | sql/trigger 的 TriggerSet、TriggerRunner、TriggerHost |
| 方言策略 | 名字折叠、命名空间、DDL 事务策略、同一阶段的触发顺序 | sql/dialect 的 SqlDialect |
| PG 实现 | 角色继承、SET ROLE、PUBLIC、授权人、对象权限、函数执行身份、错误码 | db/pg/engine 的 engine/acl、catalog_store/acl、sql/ddl、tier2 |
| PG 客户端目录 | 列名、列序、类型、受限可见性、OID 关联 | db/pg/sysview 的 MetaSource、SnapshotSource |
| 应用 | 网站归属、登录签发、业务表与升级 | srv/lib/site、srv/src/site.js |

### 走一遍创建触发器

1. PG 解析 CREATE TRIGGER，按当前会话解析模式、表和函数。检查模式 USAGE、目标表 TRIGGER、约束触发器 FROM 表的 TRIGGER 和函数 EXECUTE。普通读写账号没有 TRIGGER。
2. PG 生成包含时机、事件、函数引用及参数的定义，使用已有目录保存。pg_trigger 读取同一份定义。修改、删除和重载必须清理相应的分派缓存。
3. 公共层用 TriggerSet::for_dialect 构建索引。没有匹配事件时跳过。触发时由 TriggerHost 执行条件和函数。PG 的函数解析、调用身份、OLD 与 NEW 语义由 PG 宿主处理。
4. 同步触发器与原 DML 共享语句上下文。异步的 worker/trigger 从提交后的事件队列消费，不能用它替代同步校验或回滚。

### 权限层为什么不再加一个通用接口

账号、组、角色和对象的编号可以复用，角色之间的可达性也可以在第二个引擎接入后复用。只有引擎知道该沿哪条边走。例如 PG 的 MEMBER 问有没有成员关系，USAGE 问是否自动继承，SET 问是否允许切换。三种查询可以得出三个不同答案。存储层不接收一个布尔值来决定是否放行。

现在不添加统一的账户表、万能权限位或按协议分支的大型服务。PG 引擎只向目录提供只读快照，避免视图反写授权。站点控制台也不读写 AnyDB 的原生租户表。未来如果两种引擎都需要相同的角色遍历，可提取只接受起点、邻接关系和边过滤器的算法，保留两端各自的授权语义和存储命名空间。

### 接入其他引擎的步骤

- 从 sql/dialect 现有的 PgDialect、MariaDbDialect、OracleDialect 选择命名空间。在当前策略中，PG 区分库与模式，MariaDB 按库组织表，Oracle 方言将用户与模式关联。应用层的“网站对应 PG 模式”不进入任一方言。
- 新引擎提供自己的账号查找和权限解释。以本地 ref/protocol/mariadb/scripts/mariadb_system_tables.sql 为例，账号键包含 Host、User。相同拼写的 PG 账号不能作为它的登录身份。
- 实现 TriggerHost 与系统视图提供者，复用分派和事务原语。当前 MariaDB 与 Oracle 方言的触发顺序配置为创建顺序，仅验证本仓库的策略分派。尚未实现这两个数据库的完整触发顺序规则、账号目录或协议服务。
- 每个引擎分别用原生客户端核对权限、目录、提交失败、重启和撤销结果。共享的是测试场景，不要求它们返回相同目录或错误码。

## 核查顺序

1. 用普通网站用户验证创建、重试、升级失败回滚和跨站管理拒绝。
2. 用真实 PG 账号验证可读、可写、未来表、默认模式、跨模式拒绝、撤销和密码轮换。
3. 在引擎中对照授权查询、触发器定义、实际触发效果和重新登录。角色和系统目录的差异要在测试与说明中单列。
