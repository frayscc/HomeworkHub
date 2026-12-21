# Docker 部署、备份和升级

[首页](./README.md) · [使用指南](./docs/guide.md) · [配置参考](./docs/reference.md) · [Cloudflare Workers](./WORKERS.md)

## 升级到 v2.2.0

先停服并复制完整的 data 目录和部署配置，再启动新镜像。旧版官方 QQ 机器人和企业微信计划保留，原使用已停用渠道的班级需要重新绑定官方机器人并启用。首次启动默认在数据目录生成 `qq-vault.key`，请单独安全备份，应用导出的数据库不含此文件。回滚时恢复升级前的完整副本并使用旧镜像，切勿让旧版直接读取新库。[迁移和密钥说明](./docs/reference.md#官方机器人接入与迁移)。

启动后自动创建作业引用表，原有作业无需重新录入。升级不会自动清除系统机器人。如果需要改为个人机器人，请先核对关联班级，再按[使用指南](./docs/guide.md#从系统机器人改为个人机器人)操作。清除会解除这些班级的旧群绑定并暂停其 QQ 推送。

## 先选一种配置

| 文件 | 适用环境 | 访问入口 |
| --- | --- | --- |
| `docker-compose.yml` | 本机试用 | 仅监听宿主机的 `127.0.0.1:4174` |
| `docker-compose.proxy.yml` | Nginx Proxy Manager 等 Docker 反向代理 | 由代理通过专用网络访问容器的 4174 端口 |

两份配置分别独立使用。不要叠加执行，也不要让两个实例共用同一个数据目录。已有站点请优先阅读[升级和回滚](#升级和回滚)，保留原来的网络、服务名和数据卷。

## 首次配置

安装 Docker 和 Compose v2 或更新版本。在新目录放入所选 Compose 文件和 `.env.example`。如果已有 `.env`，请逐项核对，勿覆盖。

```bash
cp -n .env.example .env
chmod 600 .env
```

- `HOMEWORKHUB_IMAGE` 选择已发布的完整版本，例如 `frayscc/homeworkhub:2.2.0`。尚未发布时请按[本地构建说明](./README.md#用-docker-在本机试用)使用本地镜像。
- `TZ` 默认为 `Asia/Shanghai`，影响上交日期和定时任务。
- `ADMIN_PASSWORD` 只用于首次创建管理员，可留空自动生成。手动设置时使用独立的 8–128 字符密码。含特殊字符时使用 Compose 支持的单引号格式。初始化完成后可清空此项并重建容器，已有账号不受影响。
- 维护密钥、全局 PIN 和机器人凭据均为可选。不要将密钥写入受版本控制的 YAML，不要公开 `.env`、完整配置输出或容器检查结果。

## 在本机使用

```bash
docker compose up -d --wait
docker compose ps
```

打开 [登录页](http://127.0.0.1:4174/login.html)。端口冲突时在 `.env` 修改 `HOMEWORKHUB_PORT`。此配置用于本机 HTTP，关闭了 Secure Cookie 和代理信任。不要直接将监听地址改成公网地址。

## 通过 HTTPS 向教室提供服务

1. 确认反向代理所在 Docker 网络名称，将 `.env` 的 `PROXY_NETWORK` 改成该名称。默认使用已存在的 `npm` 网络。只允许可信网关连接应用端口。
2. 在当前终端选择代理配置，再启动服务。后续命令均沿用同一配置。新开终端要重新设置 `COMPOSE_FILE`，也可以每次指定 `-f docker-compose.proxy.yml`。

```bash
export COMPOSE_FILE=docker-compose.proxy.yml
docker compose up -d --wait
docker compose ps
```

3. 在 Nginx Proxy Manager 中选择上游协议 `http`、主机 `homework`、端口 `4174`。为外部域名启用 HTTPS。已有部署应沿用原本的服务名或网络别名。
4. 代理版启用 `TRUST_PROXY=1` 和 `COOKIE_SECURE=1`。代理应覆盖转发头，传入原始 Host、HTTPS 协议和真实来源 IP。为 SSE 关闭响应缓冲，读取超时应长于 25 秒心跳间隔。自管 Nginx 可在对应应用的 location 中使用以下配置。

```nginx
proxy_http_version 1.1;
proxy_set_header Host $http_host;
proxy_set_header X-Forwarded-Host $http_host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_buffering off;
proxy_read_timeout 90s;
```

5. 登录后保存一项测试作业并在第二台设备上确认同步。如果收到 `cross-origin request rejected`，检查浏览器域名、协议、端口和转发头是否一致。不要关闭同源校验。

## 第一次登录与教室维护

初始账号为 `admin`。首次启动未设置管理员密码时，在私密终端中执行以下命令。

```bash
docker compose exec -T homework cat /app/data/initial-admin-password.txt
```

密码文件以 0600 权限创建，应用日志只提示文件位置。登录后必须改密，修改成功会清理文件并要求重新登录。已设置密码或已存在管理员时不会重新生成该文件。不要把这条命令的输出发给他人。

教室录入账号通常保持登录 180 天。未设置 `CLASSROOM_MAINTENANCE_KEY` 时，请在后台管理账号。需要临时退出或改密时，为该变量设置至少 8 个字符的独立随机值，重建容器。在已登录的教室浏览器中打开 `/classroom.html#maintenance=<密钥>`，请用实际密钥替换占位部分。成功后维护入口开放 10 分钟。请避开投屏、截图和浏览器同步记录。旧教程中的示例密钥在 1.0.0 中失效。

`SUPER_ADMIN_PIN` 是可选的 8–12 位全局数字 PIN。单科 PIN 设置在管理后台，存于数据库。请妥善保留既有环境配置。

## 备份和恢复

默认持久化目录为 `./data:/app/data`。管理员可在「数据备份」手动创建或设置每日备份。自动备份保留最近 7 份，手动备份自行清理。命令行在线备份如下。

```bash
docker compose exec -T homework npm run backup
```

备份使用 SQLite 在线备份接口，完成后会验证完整性。默认目录是 `./data/backups/`。数据库含账号、会话、作业和推送配置，应限制访问并定期另存到其他设备。

若旧镜像没有备份脚本，可先停服，再复制整个数据目录。不要仅复制运行中的 `homework.db`，最新记录可能还在 WAL 文件中。

```bash
docker compose stop homework
cp -a ./data "./data-before-upgrade-$(date +%Y%m%d-%H%M%S)"
docker compose start homework
```

### 在后台恢复本站备份

1. 通知所有教室停止写入，保存待同步草稿。确认可用空间足够再创建一份当前数据的备份。
2. 用内置 `admin` 打开「数据备份」，按文件名和时间选择「恢复」，输入当前密码并勾选确认。恢复会影响全校。只可选择本站列出的备份。
3. 服务先备份当前状态，再用事务替换数据。备份或校验失败会中止恢复。成功后所有会话注销，保留当前内置管理员密码，其余账号、推送配置及 PIN 回到备份时的状态。定时推送和自动备份暂停。
4. 重新登录，核对班级、账号权限、学科锁、近两天作业和推送目标。通知教室重新登录。检查无重复发送风险后再开启定时任务。如选错时间，找到提示中的恢复前副本，按同样流程撤回。

### 从异机副本恢复

手工替换数据库前暂停定时推送并停服。保留整个原数据目录，把验证过的备份作为干净目录中的 `homework.db`，不要混入旧的 WAL、SHM 文件。确认挂载和读写权限后再启动。恢复到较早时间点可能重现旧会话和旧推送状态，请检查账号、推送记录和当天作业后再恢复计划任务。

## 忘记内置管理员密码

仅适用于能管理本机数据卷的 Docker 或 Node 维护者。先备份，再在私密终端确认服务名与数据卷。已有 `initial-admin-password.txt` 时请先检查该文件，工具会拒绝覆盖。

```bash
docker compose stop homework
docker compose run --rm --no-deps homework npm run admin:reset -- --confirm
docker compose start homework
docker compose exec -T homework cat /app/data/initial-admin-password.txt
```

直接运行 Node 时，在项目目录用正确的 `DATA_DIR` 执行 `npm run admin:reset -- --confirm`。重置会撤销内置管理员会话，要求下次登录时改密。成功改密后清理临时密码文件。修改环境变量只影响初始化。

## 升级和回滚

**已有 0.5.0 或 0.6.0 站点可以只更新镜像。** 原 Compose 文件如果直接写了 `image`，修改该行即可。使用变量的站点更新 `.env` 中的 `HOMEWORKHUB_IMAGE`。保留原项目目录、服务名、网络、`/app/data` 挂载、时区、代理和 PIN 配置。新模板的服务名为 `homework`，自定义服务请替换命令中的对应名称。

1. 记录当前镜像版本和配置，完成备份。确认目标镜像已发布。
2. 更新镜像版本，在原 Compose 目录执行以下命令。

```bash
docker compose pull homework
docker compose up -d --wait homework
docker compose ps
docker compose exec -T homework node -e "fetch('http://127.0.0.1:4174/api/meta').then(r=>r.json()).then(console.log)"
```

3. 核对版本、时区、登录状态、历史作业、今日要交和学科锁。支持版本检测的客户端会等保存结束后刷新。很早的版本可能需要首次手动刷新。
4. 如需回滚，将镜像改回记录的完整版本并重复上述命令。从 1.0.0 回滚至 0.6.0 时旧界面不会显示新增设置。请先确认各教室已同步，旧客户端无法读取 1.0 的本地草稿。只有确需恢复数据时才使用备份，注意保留升级后录入的新作业。
