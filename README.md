# HomeworkHub · 班级作业看板

课代表逐行登记作业，学生在教室大屏上看全班任务。第二天早上，点一下「今日要交」，就能按学科核对要收的作业。

**v2.1.0** · [MIT 许可证](./LICENSE) · [使用指南](./docs/guide.md) · [版本变化](./CHANGELOG.md) · [升级已有站点](./DEPLOY.md#升级和回滚)

![模拟班级的作业登记页，三栏显示七个学科、锁定状态和上交日期](./docs/images/classroom.png)

## 一天怎么用

1. **布置作业**　每行一项，自动编号。点行尾日历选择明天、后天或指定日期。课代表确认后可锁定该科。
2. **课后展示**　教室大屏实时同步，按学科顺序自动排成三栏。支持全屏、明暗模式和六种主题色。内容过多时可以滚动。
3. **通知家长**　班主任预览后手动发送，或设置每日定时推送。企业微信和 QQ 群机器人都可选，未配置时不影响登记。
4. **早上收作业**　「今日要交」从各个布置日期汇总当天到期的条目，保留来源日期。

| 今日要交 | 管理员工作台 |
| --- | --- |
| [![五项今日要交的作业](./docs/images/due.png)](./docs/images/due.png) | [![按班级查看登记进度和推送状态](./docs/images/admin.png)](./docs/images/admin.png) |

截图均使用虚构班级与示例作业。每个站点可管理多个班级，校级管理员、班主任和教室录入账号各有权限范围。查看班级内容需要登录。

## 选择部署方式

| 使用场景 | 数据保存方式 | 从这里开始 |
| --- | --- | --- |
| 在自己的电脑上试用 | 本地 SQLite | [Docker 快速开始](#用-docker-在本机试用) |
| 服务器或 NAS，已有域名和 HTTPS | 持久化目录中的 SQLite | [反向代理和升级](./DEPLOY.md) |
| 新建 Cloudflare 站点 | SQLite Durable Object | [Workers 部署和备份](./WORKERS.md) |

Docker 和 Workers 各自保存数据。已有 Docker 用户请保留原数据卷，直接升级镜像。新建 Workers 站点不会自动迁移账号、PIN 或历史作业。

### 用 Docker 在本机试用

下载项目源码并进入项目目录，使用 Docker Compose v2 或更高版本。使用下方命令前，请在 [Docker Hub](https://hub.docker.com/r/frayscc/homeworkhub/tags) 确认目标版本已发布。开发分支可直接使用下方源码构建命令。

```bash
docker compose up -d --wait
docker compose exec -T homework cat /app/data/initial-admin-password.txt
```

打开 [本机登录页](http://127.0.0.1:4174/login.html)，使用 `admin` 和刚才显示的初始密码登录并修改密码。请在私密终端中读取，避免把密码投到教室大屏。已有管理员或预设了 `ADMIN_PASSWORD` 时不会生成此文件。

**镜像尚未发布或需要从源码构建时**，改用以下命令。

```bash
docker build --build-arg APP_VERSION=2.1.0 -t homeworkhub:2.1.0-local .
HOMEWORKHUB_IMAGE=homeworkhub:2.1.0-local docker compose up -d --wait --pull never
docker compose exec -T homework cat /app/data/initial-admin-password.txt
```

默认只允许本机访问。其他设备通过域名访问时，请使用 [HTTPS 代理配置](./DEPLOY.md#通过-https-向教室提供服务)。

### 部署到 Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/frayscc/HomeworkHub)

按钮需要能访问公开的源码仓库。首次部署需设置 `ADMIN_PASSWORD`，并确认 Durable Object 绑定和定时任务。私有仓库、本地预览和快照恢复请参阅 [Workers 指南](./WORKERS.md)。

## 第一次上课前

- 新站点在「设置第一间教室」填写校名、班名，选择小学、初中或高中模板，班级名称使用六位班级号加「班」（如 `202415班`）。系统自动创建同号录入账号，未设置密码前无法登录。已有班级可直接在「班级管理」绑定班主任和调整账号。
- 「创建演示班」提供独立的模拟作业。试用结束后在工作台清理演示班。请勿在演示班登记正式作业。
- 在「学科设置」中排列学科，按需设置各科 PIN。教室账号只能修改今天的作业，默认隐藏改密与退出入口。
- 用昨天布置、今天到期的一条示例作业测试收作业页面。确认时区和接收群后再开启定时推送。
- 在「数据备份」建立首份备份，并另存到受保护的设备。备份含账号和推送配置，请勿上传到公开问题区。

## 文档与参与

- [教师速查与常见问题](./docs/teacher.md) · [1.0 验收清单](./docs/verification.md)
- [班级使用、学科锁和推送配置](./docs/guide.md) · [配置、接口与数据](./docs/reference.md)
- [Docker 部署、备份和回滚](./DEPLOY.md) · [Cloudflare Workers](./WORKERS.md)
- [本地开发和贡献](./CONTRIBUTING.md) · [安全反馈](./SECURITY.md) · [行为准则](./CODE_OF_CONDUCT.md)

项目代码采用 [MIT](./LICENSE) 许可证。网页字体采用 SIL OFL 1.1，详见 [第三方声明](./THIRD_PARTY_NOTICES.md)。
