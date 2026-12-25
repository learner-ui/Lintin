# 部署自己的聆听服务器

适用于 v1.0 自建版 IPA。手机连接一台提供 HTTPS 的服务器，Web 和 API 位于同一域名。先用空目录完成部署和验证。请勿把已有的个人库直接接入多用户服务。

## 1. 准备

- 使用独立的非 root 服务账号，安装 Python 3.12、uv、Node.js 22.22+、FFmpeg 和 ffprobe。
- 准备指向本机的域名及受 iOS 信任的 TLS 证书。示例使用 `podcasts.example.org`，请替换为真实域名。
- 对外提供 HTTPS 443。API 8877、Web 3000 只监听回环地址。限制服务器访问私网和云元数据服务，按需放行外部节目源。

```sh
git clone --branch v1.0.0 https://github.com/learner-ui/Lintin.git
cd Lintin
umask 077
uv sync --frozen
npm ci --prefix web
```

## 2. 给 API 和管理命令指定同一份数据

下列命令在仓库根目录执行。每个服务进程都要获得对应环境变量。数据目录须位于源码目录外，数据库必须位于数据目录内。

```sh
export PNLAB_DATA_ROOT="$HOME/lintin-data"
export PNLAB_DATABASE_PATH="$PNLAB_DATA_ROOT/podcast-news-lab.sqlite3"
export PNLAB_STORAGE_ROOT="$PNLAB_DATA_ROOT"
export PNLAB_DATABASE="$PNLAB_DATABASE_PATH"
export PNLAB_COOKIE_SECURE=1
export PNLAB_SELF_SIGNUP=0
mkdir -p "$PNLAB_DATA_ROOT"
chmod 700 "$PNLAB_DATA_ROOT"
.venv/bin/uvicorn podcast_news_lab.server_asgi:app --host 127.0.0.1 --port 8877 --workers 1
```

保留这个进程。API 启动时运行迁移。管理命令使用 `PNLAB_STORAGE_ROOT` 和 `PNLAB_DATABASE`，务必与 API 指向相同位置。**请勿对外暴露免登录的个人模式入口。**

## 3. 构建托管 Web

在第二个终端的仓库根目录执行。托管模式开关在构建时生效。若曾构建个人版，请按以下方式重新构建。

```sh
export NEXT_PUBLIC_PNLAB_HOSTED=1
export PNLAB_API_ORIGIN=http://127.0.0.1:8877
export NEXT_TELEMETRY_DISABLED=1
npm --prefix web run build
npm --prefix web run start -- --hostname 127.0.0.1 --port 3000
```

如需展示自己的备案编号，可在构建前设置 `NEXT_PUBLIC_PNLAB_ICP`。以 `NEXT_PUBLIC_` 开头的值会进入浏览器，切勿在这里放秘密。

## 4. 接入 HTTPS

参考 [Nginx 站点示例](../deploy/tencent-web/nginx-lintin.conf) 和[代理片段](../deploy/tencent-web/nginx-lintin-proxy.inc)。站点文件用于 Nginx 的 http 上下文。替换域名与证书路径，把片段放在站点文件引用的 `/etc/nginx/snippets/lintin-proxy.inc`。已有其他站点时检查默认监听冲突。先运行 `nginx -t`，通过后再重载。

若使用自己的反向代理，将 `/api/*` 转发到 8877，其他请求转发到 3000。覆盖外部传入的转发地址头，保留主机名、HTTPS 协议、Cookie、流式响应及 Range 请求。为登录、邮件和上传设置限速与大小限制。建议将两个前台进程改为由系统服务托管。仓库的 systemd 与切换脚本只适用于对应目录结构，不要在现有服务器直接运行。

```sh
curl -fsS https://podcasts.example.org/api/health
curl -sS -o /dev/null -w '%{http_code}\n' https://podcasts.example.org/api/ai/providers
```

健康检查应返回 200，未登录查询模型配置应返回 401。若公开访问能读到个人数据或管理员配置，请立即关闭公网入口并检查启动模式。

## 5. 创建第一个管理员

换用自己的邮箱，在同一服务账号、同一源码目录下执行。仅在受信任终端查看临时验证码，请勿共享终端记录。

```sh
export PNLAB_STORAGE_ROOT="$HOME/lintin-data"
export PNLAB_DATABASE="$PNLAB_STORAGE_ROOT/podcast-news-lab.sqlite3"
.venv/bin/pnlab accounts invite admin@example.org --admin
.venv/bin/pnlab accounts issue-code admin@example.org
```

打开站点或自建版 IPA，核对登录页的域名，选择“使用邮箱验证码登录”。首次使用无需发送真实邮件。手机请填写完整 HTTPS 根地址，支持标准 443 端口和 ASCII 域名，不支持 IP、子路径、URL 参数或内嵌凭据。官方版固定连接官方服务。

## 6. 按需配置邮件和处理服务

- 默认关闭自助注册。可先用 `pnlab accounts invite` 邀请成员。要开放注册，请先配置 SMTP 并验证投递，再明确设置 `PNLAB_SELF_SIGNUP=1`，设置每日验证码和新账号限额 `PNLAB_SIGNUP_DAILY_CODE_CAP`、`PNLAB_SIGNUP_DAILY_ACCOUNT_CAP`。
- 将 `PNLAB_SMTP_HOST`、`PNLAB_SMTP_PORT`、`PNLAB_SMTP_USERNAME`、`PNLAB_MAIL_FROM` 传给 API。把密码单独放入服务账号可读的受限文件，用 `PNLAB_SMTP_PASSWORD_FILE` 指向其绝对路径。重启 API 后生效。
- 管理员在设置中分别配置转录和文本生成服务。请先明确允许使用的模型、额度和第三方数据处理范围。无需启用额外的账号池服务。
- 私人上传保留期默认 90 天，清理依赖定时任务，可参考[保留期任务](../deploy/tencent-web/lintin-upload-retention.service)。备份时保护数据库、配置和秘密，单独决定是否备份上传内容。示例备份脚本排除音频。升级前先验证恢复流程。

登录与账号库由每台服务器独立管理。更换手机连接的服务器不会转移资料，换服前请先在旧服务器退出登录。
