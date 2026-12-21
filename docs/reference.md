# 配置、接口与数据

[返回首页](../README.md) · [Docker 指南](../DEPLOY.md) · [Workers 指南](../WORKERS.md)

以下默认值针对 Node.js 进程。Compose 和 Workers 会覆盖部分配置。

## 配置（环境变量）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | （所有网络接口） | Node 监听地址，本地开发请设置为 `127.0.0.1` |
| `PORT` | `4174` | HTTP 监听端口 |
| `TZ` | `Asia/Shanghai` | 时区，影响「今天」的判定与定时推送 |
| `ADMIN_PASSWORD` | （生成密码文件） | 首次启动创建 `admin` 账号时使用的密码 |
| `COOKIE_SECURE` | `1` | 会话 Cookie 是否带 `Secure`；纯 HTTP 本地调试可设为 `0` |
| `DATA_DIR` | `./data` | 数据目录（`homework.db` 所在），可指向自定义路径 |
| `BACKUP_DIR` | `DATA_DIR/backups` | 后台与命令行共用的备份目录。自定义路径应位于持久化卷内 |
| `APP_VERSION` | 包版本 | Docker 版本由发布流程注入，用于客户端安全更新 |
| `TRUST_PROXY` | `0` | 是否信任反向代理传入的客户端 IP / Host；使用代理版 Compose 时已设为 `1` |
| `CLASSROOM_MAINTENANCE_KEY` | （空） | 教室固定终端维护密钥，至少 8 个字符；为空时只能由管理员后台维护录入账号 |
| `SUPER_ADMIN_PIN` | （空） | 可跨班解锁的全局 PIN，8–12 位数字 |
| `SCHEDULE_GRACE_MINUTES` | `180` | 定时推送错过计划时间后的补发宽限分钟数（0–1440） |
| `QQ_BOT_APP_ID` | （空） | 学校共享机器人 AppID（已有班级专属凭据优先） |
| `QQ_BOT_APP_SECRET` | （空） | 学校共享机器人密钥，仅服务端使用 |
| `QQ_BOT_MODE` | `websocket` | 默认接入方式，可选 `webhook` |

## API 概览

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/healthz` | 公开 | 健康检查（Docker healthcheck 使用） |
| GET | `/api/state` | 登录 | 当前作业状态（含最近历史） |
| GET | `/api/meta` | 公开 | 服务端日期、时区与应用版本 |
| GET | `/api/dashboard` | admin | 工作台统计 |
| GET | `/api/deliveries` | admin / teacher | 推送记录与预览 |
| POST | `/api/setup` | admin | 仅空白站点可用，配置学校、班级、学科和录入账号 |
| POST | `/api/demo` | admin | 创建或按 ID 清理演示班 |
| GET | `/api/release` | admin | 手动查询 GitHub 最新正式版本，成功后缓存一小时 |
| POST | `/api/backups/restore` | 内置 admin | 指定站内备份名，确认文件名和当前密码，恢复全校数据 |
| GET/POST/PUT | `/api/backups` | admin | 列表、创建备份及更新计划 |
| POST | `/api/backups/download` | admin | 校验当前密码并下载 |
| GET | `/api/events` | 登录（SSE） | 实时状态推送 |
| GET | `/api/auth/me` | 公开 | 当前登录用户（未登录返回 null） |
| POST | `/api/auth/login` | 公开（限流 5 次/分钟） | 登录 |
| POST | `/api/auth/logout` | 登录 | 登出 |
| GET | `/api/day` | 登录 | 读取某天作业（`?date=YYYY-MM-DD`，用于历史回看；非管理员固定本班） |
| PUT | `/api/day` | 已登录账号 | 保存某天作业；兼容 `entries` 文本并支持结构化 `items`（教室仅限当天） |
| GET | `/api/due-items` | 登录 | 按上交日期读取结构化作业项（`?date=YYYY-MM-DD`） |
| PUT | `/api/subjects` | admin / 教师 | 设置本人有权限班级的学科列表（`?class=`） |
| PUT | `/api/classes/board-theme?class=<id>` | admin | 为未归档班级保存固定主题或每日轮换 |
| GET/POST/PUT/DELETE | `/api/classes` | 登录可读所属班级，管理员可写 | 班级管理（增删改查、查看绑定教师；永久删除前需归档） |
| PUT | `/api/classes/archive` | admin | 归档或恢复班级 |
| GET/POST/PUT/DELETE | `/api/users` | 管理员、班主任限本班录入账号 | 查看、创建、修改或删除账号（教师/录入账号绑定 `classId`） |
| PUT | `/api/users/password` | 本人 / admin | 修改密码 |
| GET | `/api/audit` | admin / 教师 | 读取当前班级操作记录；管理员可用 `?scope=all` 查看全校（最多 200 条） |
| POST | `/api/wecom/send-text` | admin / 教师 | 发送企业微信文字作业或临时通知 |
| GET/PUT | `/api/wecom/schedule` | 班主任 | 定时推送配置 |
| POST | `/api/qq/send-text` | admin / 教师 | 发送 QQ 群文字作业或临时通知 |
| GET/PUT | `/api/qq/schedule` | 班主任 | 查询本班绑定状态和渠道能力，只允许保存开关和时间 |
| GET | `/api/qq/invitation` | 班主任 | 获取官方机器人名称与分享链接 |
| POST/GET/DELETE | `/api/qq/binding` | 班主任 | POST 创建，换绑须传 `replace:true`。携带 `?id=` 查询或取消会话；POST 携带同一 id 和 `action` 依次执行 check、test、confirm，最后一步传群内验证码 pin |
| POST | `/api/qq/test`、`/api/qq/unlink` | 班主任 | 测试现有群和解绑都须传 `confirm:true` |
| POST | `/api/qq/refresh`、`/api/qq/assistance` | 班主任 | 检查现有关联、申请管理员协助 |
| POST | `/api/qq/webhook` | QQ 开放平台 | 验签后识别候选群或更新退群和权限状态 |

服务商通过 `lib/app.mjs` 的 providers 注册，保留历史渠道名 qq，对应 `qq_official`。统一实现 settings、describe、save、send、listScheduled、markSent，按能力声明邀请、权限、绑定、解绑、回执。班级状态保存在 schema_meta 的 push 命名空间。QQ 的成功推送记录代表接口返回消息 ID，不代表已读。只有绑定时额外使用群内验证码核对。

### Qmsg酱 3.0

同一班的 `qq` 计划只选择一个实现，默认 `qq_official`，群内口令核验后切换到 `qmsg`。官方机器人关联保留。企业微信独立。管理端 GET `/api/qmsg/admin` 汇总学校状态，POST `settings`、`admin-test`、`verify` 分别配置、测试、发送验证口令。班主任 POST `/api/qmsg/` 下的 `apply`、`cancel`、`confirm`、`test`、`unlink` 仅作用于本班。普通发送和定时计划仍走原 QQ 接口。HTTP 202 表示进入队列，最终结果见推送记录。

SQLite 自动增加 `qmsg_accounts` 和 `qmsg_outbox`。前者按账号保存密钥、服务开关、邀请链接和限流计数，本期仅使用 school。后者按审计记录 ID 保存未完成的任务，发送前先提交状态，超时或进程异常退出后的在途请求不会自动重发。授权申请和已验证目标写入 `schema_meta` 的 `push:qmsg:<班级ID>`。应用生成的备份排除密钥及发送队列，恢复后关闭服务并取消未完成申请。迁移到新实例须重新配置和验证。请保护数据库目录，限制备份读取权限。

[Qmsg酱接口文档](https://qmsg.zendee.cn/docs)要求密钥放在请求路径中。部署时不要在出站代理和监控系统中记录完整 URL。同一密钥只交给一个部署使用。本地按北京时间计数，提交前预占，违规回执退回，网络结果未知等情况保守计入。仅反映本实例，平台实际计数为准。Node 每秒检查队列，Workers 随定时任务推进，低频触发时排队将更久。每次提交结束后再等至少 3.1 秒。回执最多等待十分钟，排队超过一小时转为失败。

## Docker / Node.js 数据持久化

作业记录、结构化作业项及上交日期、班级、用户、会话、企业微信与 QQ 的配置及定时设置均存于 **SQLite 数据库 `data/homework.db`**（WAL 模式，运行时会有 `homework.db-wal` / `homework.db-shm` 临时文件）。Docker 部署通过 `./data:/app/data` 挂载，重建镜像不会丢失数据。该目录已在 `.gitignore` 中忽略。

启动新版服务时会自动、幂等地把旧版按换行保存的作业文本同步到结构化作业项。服务端仍维护旧 `entries` 文本镜像，因此旧客户端和临时回滚到旧 Docker 镜像时仍可读取和编辑作业正文；再次启动新版后会自动对账。

> **从旧版升级**：首次启动若发现 `data/` 下存在旧的 `homework.json` 且数据库尚未建立，会自动把它迁移进 SQLite（作为「默认班级」），原 `homework.json` 保留不动作为备份。

### 在线备份

管理员在「数据备份」点击「立即备份」即可创建全校 SQLite 快照。服务会先完成完整性检查，再显示文件。下载时需要重新输入当前管理员密码。文件含账号、会话与推送配置，请妥善保管并定期另存到其他设备。内置 admin 可恢复本站备份，请先通知全校暂停录入，参考 [部署与回滚说明](../DEPLOY.md)。

每日自动备份默认关闭。启用后按服务器时区执行，默认时间为 02:00。当日错过计划时间会在服务启动或下次检查时补做。保留最近 7 份自动备份，手动备份不会自动清理。创建、下载、计划变更和备份失败可在「操作记录」查看。

命令行也可在服务运行时手动备份。

```bash
npm run backup
# Docker 部署：docker compose exec -T homework npm run backup
```

Docker 生产部署建议固定完整版本或镜像摘要，升级及回滚步骤见 [DEPLOY.md](../DEPLOY.md)。

## 安全说明

- **全站鉴权**：除健康检查、公开版本信息、登录相关接口与静态资源外，所有页面、作业数据与 SSE 均要求有效会话；未登录的页面请求重定向到登录页，API 请求返回 401。
- 密码采用加盐哈希存储。新密码要求 8–128 个字符。自动生成的初始管理员密码要求首次登录修改。
- 会话使用 `HttpOnly` 和 `SameSite=Lax` Cookie，HTTPS 部署还须启用 `Secure`，服务端校验过期（管理员/教师约 4 个月，教室固定终端 180 天）并定期清理；SSE 推送在每次广播时复核会话有效性。
- 登录接口按「IP + 用户名」限流。
- 浏览器写请求会校验同源 `Origin`，页面响应设置 CSP、防嵌入、MIME 嗅探与权限限制等安全头；仅在明确启用 `TRUST_PROXY=1` 时信任代理头。
- 请求体大小上限 1MB，超限返回 413。
- 编辑端随作业发送 `revision`、`baseEntries`、`baseItems` 和 `epoch`。同一学科发生无法自动合并的冲突时逐科核对。后台恢复后更新 `epoch`，旧草稿仅供导出。兼容旧客户端的无修订号写入没有这项合并保障。
- 学科列表仅管理员和本班教师可修改；教室账号的保存请求不会改动学科表。
- 企业微信 Webhook 仅允许 `qyapi.weixin.qq.com` 官方域名。
- 推送配置读取接口只返回凭据的配置状态。
- 操作审计仅记录动作、操作者、班级、目标和必要的非敏感摘要，不记录密码、会话、企业微信 Webhook、QQ AppSecret 或群 OpenID。
