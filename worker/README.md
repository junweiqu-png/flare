# 书签管理登录（独立口令候选）

继续使用现有网站和现有 D1 的 DB 绑定。公开数据无需登录。管理员在同站输入个人管理密码，编辑和私密查看均由服务端核验。GitHub 仅是源代码托管，不是登录依赖。

* 用户在 Cloudflare 的原 Worker 私下添加名为 ADMIN_PASSWORD、类型为 Secret 的加密变量。用密码管理器生成 24 个以上随机字符并保存，切勿填明文普通变量、网页源代码、聊天或仓库。服务端接受20–256字符（UTF‑8最多256字节），并限制登录频率。切换口令后，之前的管理会话自动失效。该值缺失时仍允许公开读取，拒绝管理操作。
* 保留原生产数据库绑定、其他设置、域名、入口代理及访问统计。不创建新的生产数据库，不运行初始建表 SQL，不导入构建中的公开快照。此前的 GitHub 存量会话、授权码、旧接口均不能获得新管理权限。不会退出用户在 github.com 的账号。
* 实施前再次确认 GitHub 发布件与生产源码、实际 Worker 版本、现存书签数量/版本和同步中的修改，并保存 D1 的可恢复点。已登录用户需在切换后重新使用管理密码；管理员口令只在服务端 Worker 中以加密 Secret 配置。
* 独立构建：Node 24+ 与 Python 3，运行 npm test / npm run build。将 dist-worker/worker.mjs 作为原 Worker 的新版本部署；不随意重建绑定/配置。不在 git main、GitHub Pages、NAS、域名入口或用户账号发布额外变更。
* 验收：从正式主域浏览器公开读取、本人输入密码、私密显示、退出后不可读、另一浏览器无编辑权。以模拟数据验收真实写入/刷新；如需实库写入测试，先确认覆盖范围并使用可撤回的测试条目。真实 Worker 没有从源站/浏览器两端通过前不得称已上线验收。
* 回滚：还原上一版 Worker 和对应配置，保留 D1 中已发生的正常书签编辑；不还原 D1 除非确认独立数据损坏。GitHub OAuth App 此阶段无需删除或撤销，防止破坏其他应用/回滚。数据库 schema 不发生迁移。使用旧版会恢复旧认证，留意仍在有效期内的旧会话。

The canonical entry passes password authentication via POST /auth/device/poll with an explicit site-password-v1 marker: this is only a transport-compatibility alias, not GitHub OAuth. /health reports only configured or needs_setup, never credential material.

Compatibility: retain the original __Host-flare_session Cookie transport name. Only HMAC-hashed local-admin-v1 sessions are accepted; legacy GitHub sessions remain invalid. The browser smoke test includes a synthetic edge cookie allowlist.
