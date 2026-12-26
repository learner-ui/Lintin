<p align="center"><img src="web/public/brand-mark.svg" width="72" alt="聆听" /></p>

<h1 align="center">聆听 Lintin</h1>

<p align="center">听播客，跟读逐字稿，把值得回听的片段留在自己的资料库里。</p>
<p align="center">
  <a href="https://github.com/learner-ui/Lintin/releases/latest">下载 iOS 版</a> ·
  <a href="https://lintin.top">打开网页版</a> ·
  <a href="docs/DEVELOPMENT.md">从源码构建</a>
</p>

## 下载 iOS 版 v1.0

[下载未签名 IPA](https://github.com/learner-ui/Lintin/releases/download/v1.0.0/Lintin-2026122601-official-unsigned.ipa) · [SHA-256 校验文件](https://github.com/learner-ui/Lintin/releases/download/v1.0.0/SHA256SUMS.txt) · [签名与安装说明](docs/DEVELOPMENT.md#签名和校验)

支持 iOS 17 及以上版本的 arm64 设备。请先核对文件摘要，再用自己的有效签名安装。打开后使用 [lintin.top](https://lintin.top) 账号登录，即可在 Web 和 iOS 上访问同一份资料库和播放进度。

<p align="center">
  <img src="docs/images/official.png" width="270" alt="聆听 iOS 登录页，显示 lintin.top" />
</p>
<p align="center"><sub>iOS 模拟器实拍</sub></p>

## 能做什么

- 从公共目录寻找节目，导入 RSS，或上传自己的音频。
- 播放时跟读带说话人和时间戳的逐字稿，点击文字定位，保存片段和列表。
- 按需生成章节、摘要、关键词和思维导图，围绕单集或资料库提问。
- 在网页和手机之间同步收听进度，也可以在个人电脑上免登录使用本地 Web。

转录和文本生成需要分别配置服务。使用这些功能会将音频或文本发送给所选服务，可能产生费用。托管模式由服务器管理员配置。开源代码和安装包不含服务密钥、现成账号、节目数据库或使用额度。

## 在电脑上运行个人版

准备 Python 3.12、[uv](https://docs.astral.sh/uv/)、Node.js 22.22+、FFmpeg 和 ffprobe。先在终端运行以下命令。

```sh
git clone https://github.com/learner-ui/Lintin.git
cd Lintin
uv sync --frozen --extra dev
npm ci --prefix web
.venv/bin/pnlab serve-web --host 127.0.0.1 --port 8877
```

另开终端，在同一仓库根目录运行 `npm --prefix web run dev -- --hostname 127.0.0.1`，打开 [localhost:3000](http://localhost:3000)。个人版不要求账号，请仅在本机使用。

## 技术与贡献

| 目录 | 用途 |
| --- | --- |
| `web/`、`packages/` | Next.js、React 和共享组件、播客领域逻辑 |
| `src/podcast_news_lab/`、`migrations/` | FastAPI、SQLite、账号、播放进度、转录与生成任务 |
| `apps/mobile/` | Vite、Capacitor、Swift、AVPlayer 与钥匙串 |
| `contracts/`、`tests/` | 接口定义和回归测试 |

提交改动前请阅读[开发与打包说明](docs/DEVELOPMENT.md)。普通问题请在 [Issues](https://github.com/learner-ui/Lintin/issues) 中反馈，涉及隐私或安全的问题请按[安全说明](SECURITY.md)处理。

项目原创代码采用 [MIT](LICENSE) 许可。依赖、字体和第三方资源保留各自的[许可与署名](THIRD_PARTY.md)。
