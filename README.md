# 青笺 · 个人笔记

单账户富文本笔记，面向 iPhone PWA、Android 和桌面 Chrome。前端 React + Tiptap，本地 IndexedDB，Cloudflare Workers + D1 + 私有 R2。

![桌面界面](docs/screenshots/desktop.png)

## 当前功能

- 应用内账号密码登录、可撤销会话、限速、同源写入保护。
- 笔记本、标签、收藏、中文子串搜索、回收站与恢复。
- 富文本标题、列表、待办、代码、引用、基础表格、图片、撤销重做。
- 图片粘贴、拖入、选择上传；相邻图片可并排，选中图片后用浮动菜单切换小 / 中 / 大 / 原始尺寸、查看大图、下载、删除和填写说明；本地缓存。
- 本地自动保存、离线修改、持久待同步队列、增量同步、版本检查与冲突副本。
- 省流量同步：只同步标题、摘要等元数据，正文在打开时下载并缓存（“设为离线可用”会一并保存正文和图片）；联网时搜索由服务器检索全文，离线时搜索标题、摘要和已下载的正文。
- 多标签页编辑锁、编辑中收到远端更新时保留副本；并排比较冲突、选择保留版本或编辑副本后再确认。
- 笔记列表每批 50 条，按需继续加载；图片延迟解码。
- 历史版本恢复、HTML（内嵌图片）、Markdown 和当前草稿 JSON 导出。
- PWA 安装资源、离线应用缓存、可确认的版本更新。
- 本机数据保护：退出登录或服务器确认会话失效（过期、已退出、密码更换）时清除本机笔记和图片缓存，只保留未同步的修改并在重新登录后上传；断网不会触发清除。页面启用 CSP，禁止被其他网站嵌入。

完整备份、多人、分享、群晖迁移不在范围。HEIC 暂时提示转换为 JPEG。历史和删除记录当前保守保留，不自动清理；需关注 D1 免费数据库 500 MB 上限。图片当前按访问缓存和逐篇固定离线，登录期间不自动清除已缓存图片。

## 本地运行

需要 Node.js 22.12+。

```bash
npm ci
# 创建 .dev.vars，填写仅用于本机的密码（文件已忽略）
# 可直接复制模板：cp .dev.vars.example .dev.vars
npm run build
npm run preview
```

打开 `http://127.0.0.1:8787`，默认账号 `owner`，密码来自 `.dev.vars`。数据库表会在首次请求时自动创建。本地开发密码仅用于测试，不能作为生产密码。修改界面后重新 `npm run build`，预览服务自动重载资源；PWA 会提示刷新。

开发时也可以同时运行 `npm run dev`，Vite 的 API 代理到 8787；PWA 只在生产构建预览中注册。

## 校验

```bash
npm run build
npm test
# 独立集成测试数据库，避免写入自己的开发笔记
npx wrangler dev --port 8790 --persist-to .wrangler/test-state
# 另一终端
npm run test:integration
```

接口集成测试覆盖鉴权、CSRF、幂等重试、并发版本冲突、原子历史、删除与恢复，以及私有 R2 图片。同步单元测试使用 fake-indexeddb 验证离线数据和上传中新增修改。

## 部署到自己的 Cloudflare

D1、R2 免费额度与 Workers 免费套餐独立，R2 是否启用以及支付资料要求取决于账户状态。三种方式任选其一，部署时都会在你的账户里自动创建 D1 数据库 `airnote` 和 R2 存储桶 `airnote`，Worker 第一次处理请求时自动建表，不需要手动执行 SQL。

### 一键部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/imvmi/AirNote)

点击按钮后按页面提示登录 Cloudflare、确认资源名称，并在 `AUTH_PASSWORD` 一栏填写登录密码即可。Cloudflare 会把仓库复制到你的 GitHub 账号并自动构建部署。部署完成后按下文“自定义域名”添加域名才能访问。

### 只允许自定义域名访问

`wrangler.jsonc` 默认设置了 `"workers_dev": false` 和 `"preview_urls": false`，部署后不会开启 `*.workers.dev` 域名和版本预览地址，应用只能通过你绑定的自定义域名访问。因此**首次部署后必须添加自定义域名**，否则没有可访问的地址：

- 控制台：Worker 的“设置 → 域和路由 → 添加 → 自定义域”，填写一个托管在 Cloudflare 且未被其他服务使用的主机名，例如 `notes.example.com`。之后重新部署不会移除它。
- 命令行：见下方“自定义域名（命令行方式）”。

如确实需要临时使用 `workers.dev` 域名（例如还没有域名），把这两项改为 `true` 再部署；不建议长期开启。

### 可视化快速部署

1. Fork 本仓库到自己的 GitHub 账号。
2. 进入 [Cloudflare Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create)，选择导入 Git 仓库（Continue with GitHub），选中你 Fork 的仓库。
3. 项目名称填 `airnote`（需与 `wrangler.jsonc` 中的 `name` 一致）；构建命令填 `npm run build`，部署命令填 `npm run deploy`。
4. 部署完成后，在该 Worker 的“设置 → 域和路由”中添加自定义域名（需要托管在 Cloudflare 的域名），然后用该域名打开。
   - 登录页提示“尚未设置登录密码”时，到该 Worker 的“设置 → 变量和机密”添加类型为 **Secret（密钥）** 的 `AUTH_PASSWORD`，值为你的登录密码，保存后刷新页面。请使用足够长的专属密码，不要使用示例值。
   - 默认账号为 `owner`。如需修改，在同一位置添加文本变量 `AUTH_USERNAME`。配置中启用了 `keep_vars`，之后自动重新部署不会覆盖你在控制台添加的变量。
5. 之后向 Fork 的仓库推送代码，Cloudflare 会自动重新构建部署。

### 命令行部署

```bash
npx wrangler login
# 交互输入实际密码，不放在命令行参数或源码里
npx wrangler secret put AUTH_PASSWORD
npm run deploy
```

首次 `npm run deploy` 时 Wrangler 会自动创建并绑定 D1 和 R2（需要 Wrangler 4.45 以上，本项目已锁定更高版本）。部署前检查目标 Zone、DNS 和账号权限，不覆盖现有域名服务。

### 自定义域名（命令行方式）

在 `wrangler.jsonc` 中加入下列字段（将 `notes.example.com` 换成自己的域名）后部署，前提是已经确认该主机名未被其他服务使用且所属 Zone 可管理。`workers_dev` 和 `preview_urls` 已默认关闭，无需再加：

```json
"routes": [{ "pattern": "notes.example.com", "custom_domain": true }]
```

### 账号与密码

密码保存原值，通过 Worker Secret 仅供服务端读取比较，不存入 D1、前端或日志。修改密码时，同时添加或调大文本变量 `AUTH_VERSION`（默认 `1`），使所有旧会话失效。忘记密码通过有权限的 Cloudflare 账户重新设置 Secret，不设公开找回入口。

### 两步验证（TOTP，可选）

设置 Secret `TOTP_SECRET` 后，登录时除了密码还需要输入验证器 App（Google Authenticator、Microsoft Authenticator、1Password、iOS“密码”App 等）生成的 6 位验证码；不设置则和以前一样只用密码登录。

1. 生成密钥（20 字节随机数，Base32 编码）：

   ```bash
   node scripts/totp-secret.mjs
   ```

   会输出一串 32 位密钥和一个 `otpauth://` 链接。密钥只需保存在验证器 App 和 Cloudflare 中，不要提交到仓库或发到聊天里。

2. 添加到验证器 App：选择“手动输入密钥”，账号填 `青笺` 或任意名称，密钥填上一步的 Base32 字符串，类型选“基于时间”（默认 SHA-1、6 位、30 秒）。在 iPhone 上也可以把 `otpauth://` 链接粘贴到备忘录后点开，直接添加到“密码”App。

3. 先确认 App 已经开始显示验证码，再把同一个密钥设为 Worker Secret：

   ```bash
   npx wrangler secret put TOTP_SECRET
   ```

   或在 Worker 的“设置 → 变量和机密”添加类型为 **Secret** 的 `TOTP_SECRET`。

4. 如需让已登录的设备也重新登录（输入验证码），同时调大 `AUTH_VERSION`。

说明：

- 允许前后 30 秒的时钟误差；每个验证码只能用一次，用过之后要等下一个。
- 验证码只在密码正确时才校验；除按 IP 的登录限流外，验证码错误累计 20 次会暂停所有登录 15 分钟。
- 手机丢失时，用有权限的 Cloudflare 账户删除或更换 `TOTP_SECRET` 即可恢复登录，建议把密钥另行保存在安全的地方作为备份。

部署后在 iPhone Safari 打开域名，通过分享菜单添加到主屏幕，即可像应用一样使用。

## 结构

- `src/App.tsx`：三栏、手机页面、笔记管理、历史和设置。
- `src/Editor.tsx`：Tiptap 富文本与图片节点。
- `src/db.ts`、`src/sync.ts`：本地事务、上传队列、版本与冲突。
- `worker/index.ts`：登录、同步、历史、图片接口。
- `worker/validation.ts`：白名单文档校验和规范化。
- `worker/schema.ts`：首次请求时按 `migrations/` 自动建表，并写入 Wrangler 迁移记录。
- `migrations/0001_initial.sql`：记录、变化、历史、会话和图片元数据；触发器保证正文与日志一致提交。
- `public/sw.js`：仅缓存应用资源，API 与登录响应不进入 Service Worker 缓存。

R2 对象不可变；上传成功后登记 D1 元数据，再提交正文引用。修改提交携带稳定操作 ID 和基础版本号。服务端条件更新触发同一事务中的历史和变化日志，失败更新不产生历史。拉取按服务端游标分页，本地事务成功后推进游标。首次登录及已有数据同步需要联网。

## 许可证

[MIT](LICENSE)
