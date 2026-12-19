# 参与 HomeworkHub

欢迎提交复现步骤、文档改进和小范围修复。安全问题请走[私密报告流程](./SECURITY.md)。

## 本地开发

使用 Node.js 22.19+ 或 24 LTS 和 npm。请使用独立的测试数据，避免指向线上数据库。下列命令适用于 macOS、Linux 等 POSIX 环境。

```bash
npm ci
HOST=127.0.0.1 COOKIE_SECURE=0 npm start
```

打开 [本地登录页](http://127.0.0.1:4174/login.html)。全新数据库未设置管理员密码时，从 `data/initial-admin-password.txt` 读取并首次改密。直接运行 Node 不会自动加载 Compose 的 `.env`。本地 HTTP 设置仅供回环地址使用。

- `server.mjs` 和 `db.mjs` 负责 Node 服务、文件及 SQLite。
- `lib/` 在 Node 与 Workers 之间共享路由、权限、作业数据和定时逻辑。
- `workers/` 负责 Durable Object、数据库和快照适配。预览步骤见 [Workers 指南](./WORKERS.md)。
- `public/` 包含界面、同步和排版逻辑。更新作业界面时请同时测试可编辑及锁定状态。

## 提交前

1. 使用 GitHub 提供的 noreply 地址，检查本地 Git 作者和提交者身份。清理示例中的学校、班级、域名和真实姓名。不要上传配置、数据库、备份或原始日志。
2. 在独立分支中完成修改，说明影响的角色和部署方式。附模拟数据下的复现步骤或截图。涉及数据格式时需说明升级和回滚影响。
3. 在项目根目录运行以下检查。Workers 检查使用本地运行时，不需要发布到 Cloudflare。

```bash
npm run check
npm run lint
npm test
npm run workers:check
npm run test:workers
npx playwright install chromium --only-shell
npm run test:browser
npm audit --audit-level=high
docker compose config -q
docker compose -f docker-compose.proxy.yml config -q
git diff --check
git diff --cached --check
```

如已安装 Gitleaks，可用 `gitleaks git --pre-commit --staged --redact=100` 检查暂存区。引入第三方资源时必须附来源、版权及原许可证。提交自有代码即表示同意按项目的 [MIT 许可证](./LICENSE) 提供该贡献。

## 维护者发布检查

- 同步 `package.json`、锁文件、两份 Compose 配置、示例环境变量和版本记录。检查 README 中的部署按钮和安全报告链接是否指向正式仓库。
- 使用空目录验证首次安装，再用测试库检查上一版本的登录、学科 PIN、上交日期和备份。审核首个提交、标签作者、工作流日志和镜像元数据中的个人信息。
- Docker 发布默认关闭。仅在确定唯一发行仓库后设置 Actions 变量 `ENABLE_DOCKER_PUBLISH=true` 和 Secrets `DOCKERHUB_USERNAME`、`DOCKERHUB_TOKEN`。发布工作流只接受与包版本一致的 `vX.Y.Z` 标签。稳定版本生成完整版本、次版本、短 SHA 和 latest 标签。普通分支推送不会发布镜像。两个架构验证通过后，工作流才会为该标签创建缺失的 GitHub Release。
- 当前发布工作流关闭了自动构建证明和构建记录上传，以免事件载荷携带作者邮箱。恢复证明前应检查其中的个人信息。不要用构建参数传入密钥。
