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

### 官方机器人接入与迁移

- Docker / Node 使用 [腾讯扫码 SDK](https://www.npmjs.com/package/@tencent-connect/qqbot-connector) 的 `startQrConnect`，服务端本地生成二维码，不使用外部二维码服务。使用手机 QQ 确认后服务端校验凭证。每个会话关联老师、登录会话和班级，只能消费一次。Workers 保留原有系统机器人功能，不启动依赖 Node HTTPS 和持续轮询的扫码流程。
- 班主任 GET `/api/qq/robots` 仅返回自己的机器人和获授权班级。管理员可查看全校概览。POST / GET / DELETE `/api/qq/robots/scan` 分别启动、查询、取消授权。管理员 POST `/api/qq/robots/grant` 维护班级的额外管理授权。每班的机器人引用和群目标经群内验证后原子切换。QQ 官方的主动推送受账号、群授权和平台额度限制，详见[消息收发概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)。
- 仅管理员可使用 `POST /api/qq/robots/release`。提交最新概览中所选旧机器人的标识及确认，解除依赖它的旧群目标、暂停对应的 QQ 推送、移除旧凭据，同时保留已使用的定时发送日期和个人机器人配置。服务器环境变量不会被网页改写，应用会持久化该系统身份的停用标记。若不再使用，建议从部署配置移除原有的 `QQ_BOT_APP_ID`、`QQ_BOT_APP_SECRET`。
- 管理员通过 `POST /api/dashboard/clear` 确认当日异常，通过 `POST /api/qq/robots/dismiss` 确认单班机器人提醒。状态变化后需要重新加载，操作写入审计记录。
- 腾讯连接器只处理授权。群绑定沿用按需 WebSocket 或原有 Webhook，不修改腾讯后台配置。断线自动尝试重连三次。群识别只处理匹配的 @ 口令，不保存群聊天记录。发送走 HTTPS，无需维持长连接。重启后按已保存的计划继续运行，未完成的绑定需重开。每台机器人本地按每秒一次限制提交，腾讯实际限制优先。明确 401 或带短 Retry-After 的 429 才重试一次。每班相同目标及文本在进程内短时去重。定时发送前持久化当日占位，平台结果未知或发送失败时先核实群记录再人工补发。
- 升级前停止旧服务，离线备份完整数据目录和部署配置。旧版第三方凭证、队列、历史推送记录保留在原库，旧渠道不再执行。使用该渠道的班级首次迁移关闭 QQ 推送，确认官方机器人和群后再启用。原官方机器人班级保留配置、群标识、接入方式和发送时间。
- 个人机器人和旧班级密钥使用 AES-256-GCM 加密。Node 首次启动会在数据目录创建权限为 0600 的 `qq-vault.key`，也可以在首次部署时传入 32 字节随机值的 Base64 编码 `QQ_VAULT_KEY`。Workers 可通过同名 Secret 指定，缺省由实例生成并保存在不随快照导出的私有表。不要直接更换密钥，数据库备份不包含解密密钥，须单独保管。跨机器恢复时先恢复原密钥。旧明文备份也应妥善保护。
- 回滚时先停新服务并另存当前完整目录，再用旧版本和升级前的完整副本一起启动。不要让旧版直接读取升级后的数据库。升级后的新增作业需另行保留并核对。旧服务可能重新执行旧队列，回滚前先核实待发送记录并隔离对外推送。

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
