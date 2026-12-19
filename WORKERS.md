# 在 Cloudflare Workers 部署 HomeworkHub

适合开设独立站点。每次部署使用一个名为 `default` 的 School 对象，支持一所学校的多个班级。页面和接口沿用 Docker 版，数据存于该对象的 SQLite。无需另外创建 D1、KV 或 R2。现有 Docker 数据、登录状态和 PIN 不会自动同步到云端。已有服务器继续使用 [Docker 升级流程](./DEPLOY.md) 即可。

[返回首页](./README.md) · [教室使用指南](./docs/guide.md) · [安全反馈](./SECURITY.md)

## 公开仓库部署按钮

[Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/frayscc/HomeworkHub)

仓库公开并包含 `wrangler.jsonc` 后，可点击按钮，登录 Cloudflare，确认代码来源、应用名称、存储绑定及计划任务。从 0.5.0 更新同一站点时，请保留现有绑定、Secrets 和迁移记录。首次部署需为 `ADMIN_PASSWORD` 设置独立密码，长度为 8–128 个字符。若没有提示输入，请在应用的 Secrets 中添加后重新部署。缺少有效密钥时，新站点返回 503，避免生成无人知晓的初始密码。不要把密码写进仓库。参见 [Cloudflare 部署按钮文档](https://developers.cloudflare.com/workers/platform/deploy-buttons/)。

## 私有仓库或本地部署

在项目根目录使用 Node.js 22.19+ 或 24 LTS。以下命令会先在本地打包，不会发布。

```bash
npm ci
npm run workers:check
npm run test:workers
```

需要本地浏览器预览时，将 `.dev.vars.example` 复制为 `.dev.vars`，填写仅供本地使用的 `ADMIN_PASSWORD`，运行 `npm run workers:dev`。通过终端输出的本地地址登录，推荐使用 localhost。Wrangler 的开发数据存于 `.wrangler/`。本地密码和开发数据均不会随代码部署。

正式部署前，确认 `wrangler.jsonc` 中的 `name` 是希望创建或更新的应用。准备一个仅自己可读的 `.worker-secrets.json`，其中只放需要上传的生产密钥。文件已加入 Git 和 Docker 忽略列表。下方空值须替换。

```json
{
  "ADMIN_PASSWORD": ""
}
```

首次发布时运行以下命令，确认授权的 Cloudflare 账号正确。

```bash
npx wrangler login
npx wrangler whoami
npm run workers:deploy -- --secrets-file .worker-secrets.json
```

部署完成后移除本地明文密钥文件。后续使用 `npm run workers:deploy` 更新同一应用即可。保留原有的 Durable Object 绑定、类名、对象名和迁移历史。不要用改名或删除绑定的方式升级。[Wrangler 密钥说明](https://developers.cloudflare.com/workers/configuration/secrets/)

## 上线核对

1. 访问 `/healthz` 和 `/api/meta`，检查健康状态、版本和日期。通过 HTTPS 打开登录页，用 `admin` 和初始密码登录，随后在个人设置中修改密码。修改部署密钥不会重置已有账号密码。
2. 可在 Secrets 中添加 `SUPER_ADMIN_PIN`（8–12 位数字）和 `CLASSROOM_MAINTENANCE_KEY`（至少 8 个字符，禁止使用旧版示例值）。Workers 使用 Secure Cookie 和请求实际来源，无需设置 Docker 的 `TRUST_PROXY`。
3. 建立班级与录入账号，打开后台和大屏并保存一条测试作业。检查实时刷新、上交日期和学科锁。页面使用 [Workers 静态资源绑定](https://developers.cloudflare.com/workers/static-assets/binding/)，保留 `run_worker_first` 和 `html_handling` 配置以确保页面先经过鉴权。
4. [Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/) 每分钟触发一次任务检查。作业推送和自动备份按 `TZ` 执行，默认 `Asia/Shanghai`。先检查时区和接收群，再启用定时发送。切换部署时，请先停用旧实例的定时发送。
5. 实际可用容量和成本取决于站点流量、持续连接、数据库读写与备份大小。正式使用前用自己的账号检查 [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/) 和 [Durable Objects 用量](https://developers.cloudflare.com/durable-objects/platform/pricing/)。大校或大批量数据需先压测。

## 运行时与密码兼容

实际托管环境可能拒绝原生 PBKDF2 的 120000 次迭代，表现为新站点首次请求返回 500。1.0.0 使用随包提供的兼容实现，沿用原有密码和 PIN 记录格式。部署时请使用锁文件安装依赖。账号规模、设备连接数和备份量增大时应检查 CPU 和存储用量。

## 备份与离线恢复

在「数据备份」手动创建或开启每日快照，下载时输入当前管理员密码。最近 7 份自动快照和全部手动快照与业务数据存于同一个 [SQLite Durable Object](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)。请定期另存到其他设备。JSON 含密码哈希、PIN 哈希和推送配置，应按敏感文件保管。快照不包含登录会话，备份也不会嵌套旧备份。

同一站点可由内置 admin 在「数据备份」恢复列表中的快照，步骤及影响见[本站恢复说明](./DEPLOY.md#在后台恢复本站备份)。大快照恢复需要额外的内存和存储空间，应先保留异地副本。

如需恢复到本地或 Docker，请在装好依赖的项目目录执行以下命令，输出路径须为尚不存在的新文件。

```bash
npm run snapshot:convert -- /path/to/snapshot.json /path/to/recovered.db
```

转换工具检查快照格式、必需字段、外键和 SQLite 完整性。生成的副本暂停定时推送和自动备份。先在独立目录验证，再停服、完整备份原数据目录，并将新文件作为干净数据卷中的 `homework.db` 启动，避免混入旧的 WAL 文件。重新登录后检查班级、历史作业和 PIN，确认无重复推送风险后再启用计划。后台仅接受本站现有快照，不接受上传任意文件，也不提供从 Docker 导入 Workers 的入口。
