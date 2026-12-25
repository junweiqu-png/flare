# Flare 导航

网页：[https://junweiqu-png.github.io/flare/](https://junweiqu-png.github.io/flare/)

从原 Flare 恢复的个人导航。第二版支持搜索、常用置顶、分类、别名和标签、可视化编辑、双地址、回收站及 JSON / 浏览器书签导入导出，手机和电脑均可使用。

原数据为 **10 个应用、50 个书签、10 个分类**。按新的隐私设置拆分为 **52 个公开入口、8 个私密入口**，总数仍为 60。公开页面只包含公开条目和私密条目的总数。

## 页面与同步

- 主站在 nav.afca.eu.org；旧 Pages 入口不承载私密数据。
- 公开浏览无需身份验证；管理和私密书签只用站内独立管理密码。
- 继续使用原 Cloudflare Worker 和 D1；管控会话使用 HttpOnly、Secure、SameSite=Strict 的 Cookie。
- 所有导航记录保存在 D1。浏览器只保存主题、首选访问地址、退出偏好和**公开**导航快照。私密条目不进入 GitHub Pages、公开 API、本地持久导航缓存或未勾选“包含私密入口”的导出。
- 同步每次写入均检查版本。其他设备已更新时拒绝旧版本，避免静默覆盖。页面可见且没有打开编辑窗口时，每 30 秒刷新一次。
- 删除是移入回收站，可恢复；导入按条目 ID 和完整地址去重，保留已有条目。
- 内网与外网地址手动切换，每台设备记住自己的偏好。导航页面可访问不代表对应的内网设备在线。

旧版曾公开的内网条目可能仍存在于仓库历史中；第二版隐私过滤不等同于清除 Git 历史。含私密访问标识的原地址未提交到公开仓库。

## 部署状态

个人导航同站请求 API；不需要注册或登录 GitHub。不要把公开样本导回现有 D1。

独立密码配置及原地更新/回滚见 [worker/README.md](worker/README.md)。

## 开发与检查

需要 Node.js 24 和 Python 3；应用和构建没有第三方运行依赖。

```sh
npm test
npm run build
```

`data/nav.json` 只能保存公开记录。构建前校验内网、本机、URL 凭据和已知敏感参数；私密数据混入时立即停止构建。迁移时的完整原始数据只导入受保护的个人导航，不放进源码。

- `src/model.mjs`：前端、服务端和构建共用的数据校验与公开过滤。
- `src/app.js`、`src/style.css`、`src/index.html`：导航交互与页面。
- `worker/index.mjs`、`worker/migrations/`：同步接口、所有者权限及数据库结构。
- `dist/index.html`：Pages 构建产物；根目录 `index.html` 是同样的单文件页面。
- `dist-worker/worker.mjs`：可直接部署的自包含 Worker，构建时生成。
- `tests/`：真实 SQLite 上的接口检查，以及只使用示例数据的内部交互预览。

GitHub Actions 在 PR 中运行检查，在 main 发布 Pages。`env.env`、数据库凭据、完整迁移备份和原 ARM 可执行程序不进入仓库。旧版 YAML 导入脚本已停用，避免把私密原数据重新写入公开配置；日常迁移使用网页导入功能。

原 Flare 项目：[soulteary/docker-flare](https://github.com/soulteary/docker-flare)。沿用 AGPL-3.0，见 [LICENSE](LICENSE)。
