<p align="center">
  <img src="web/public/brand-mark.svg" width="72" height="72" alt="聆听 Lintin 标志" />
</p>

<h1 align="center">聆听 Lintin</h1>

<p align="center"><strong>把听过的内容，变成可以回看的知识。</strong></p>
<p align="center">听播客，读逐字稿，顺着思维导图找到话题，再回到原声里核对每一句。</p>

<p align="center">
  <a href="https://lintin.top"><strong>打开网页版</strong></a>　·　
  <a href="https://github.com/learner-ui/Lintin/releases/latest"><strong>下载 iOS 版</strong></a>　·　
  <a href="#screenshots">界面预览</a>　·　
  <a href="#quick-start">快速开始</a>　·　
  <a href="docs/DEVELOPMENT.md">开发文档</a>
</p>

[![聆听产品总览，桌面首页与手机深色逐字稿](docs/assets/readme/lintin-overview.webp)](docs/assets/readme/lintin-overview.webp)

<p align="center"><sub>聆听 Web 实拍　·　<a href="docs/assets/readme/web-home.webp">查看完整桌面首页</a>　·　<a href="docs/assets/readme/mobile-transcript-dark.webp">查看手机深色阅读</a></sub></p>

聆听是一款开源的播客 AI 工作台。通勤时听到一段好内容，可以先存成片段。回到电脑前，打开同一集的摘要和逐字稿，点击时间戳就能重听当时的原话。

## 从一集播客开始

| 场景 | 在聆听里可以做什么 |
| --- | --- |
| **发现与导入** | 搜索播客和单集，粘贴 RSS、Apple Podcasts、小宇宙或 YouTube 链接，也可以导入 OPML 订阅或上传音频。 |
| **收听与跟读** | 把节目加入播放队列，断点续播。逐字稿按说话人和时间分段，支持跟随播放、搜索和翻译。 |
| **梳理长节目** | 转录和审校后，查看摘要、关键要点、章节大纲、思维导图、关键词、高亮金句和问答。 |
| **带着问题听** | 围绕当前单集提问，沿着回答中的引用回到逐字稿，也可以用「问播客」寻找相关节目。 |
| **整理与分享** | 收藏节目、创建列表、剪下音频片段，导出 Markdown 笔记或 SRT 字幕，分享导图与金句图片。 |

<a id="screenshots"></a>

## 看看聆听

### 一边读摘要，一边对照原文

这期《声动早咖啡》先聊商业新闻，再讲钛水杯。左栏读摘要，右栏看说话人和时间戳，想听原话时直接点进对应段落。

[![桌面双栏阅读，左侧是单集摘要，右侧是带时间戳和当前段落标记的逐字稿](docs/assets/readme/web-reading.webp)](docs/assets/readme/web-reading.webp)

### 想听钛水杯那一段？从 05:27 开始

切到思维导图，就能看到话题在哪一分钟转换。展开钛水杯这一支，可以顺着材料特性、露营潮流和生产成本三个方向往下读。

[![单集思维导图，01:15 进入商业与科技动态，05:27 转入钛水杯话题](docs/assets/readme/web-mindmap.webp)](docs/assets/readme/web-mindmap.webp)

### 换个屏幕，继续阅读

<table>
  <tr>
    <th width="33%">发现与节目库</th>
    <th width="34%">单集摘要</th>
    <th width="33%">深色逐字稿</th>
  </tr>
  <tr>
    <td><a href="docs/assets/readme/mobile-home-dark.webp"><img src="docs/assets/readme/mobile-home-dark.webp" alt="手机 Web 深色首页，合集和我的播客" width="280" /></a></td>
    <td><a href="docs/assets/readme/mobile-summary.webp"><img src="docs/assets/readme/mobile-summary.webp" alt="手机 Web 浅色单集摘要和底部播放栏" width="280" /></a></td>
    <td><a href="docs/assets/readme/mobile-transcript-dark.webp"><img src="docs/assets/readme/mobile-transcript-dark.webp" alt="手机 Web 深色逐字稿，说话人和时间戳" width="280" /></a></td>
  </tr>
</table>

<p align="center"><sub>手机画面采自 390 × 844 的响应式 Web 页面。点击任意图片查看原图。<a href="docs/assets/readme/README.md">截图说明</a></sub></p>

<a id="quick-start"></a>

## 快速开始

### 直接使用 Web 和 iOS

打开 [聆听网页版](https://lintin.top)，搜索感兴趣的节目。网页和 iOS 使用同一官方账号登录后，可以访问同一份资料库，接着上次的进度听。

**iOS v1.0**　[下载未签名 IPA](https://github.com/learner-ui/Lintin/releases/download/v1.0.0/Lintin-2026122601-official-unsigned.ipa) · [SHA-256 校验文件](https://github.com/learner-ui/Lintin/releases/download/v1.0.0/SHA256SUMS.txt) · [签名与安装](docs/DEVELOPMENT.md#签名和校验)

适用于 iOS 17 及以上的 arm64 设备。下载后请先核对校验值，再使用自己的有效签名安装。客户端连接 [lintin.top](https://lintin.top)。[查看登录页截图](docs/images/official.png)

### 在个人电脑上运行 Web

个人模式免登录，资料保存在本机，与官方账号的资料库相互独立。准备 Python 3.12、[uv](https://docs.astral.sh/uv/)、Node.js 22.22+ 和 FFmpeg（含 ffprobe）。

**第一步**　在终端下载源码、安装依赖并启动 API。

```sh
git clone https://github.com/learner-ui/Lintin.git
cd Lintin
uv sync --frozen --extra dev
npm ci --prefix web
.venv/bin/pnlab serve-web --host 127.0.0.1 --port 8877
```

**第二步**　保持上面的终端运行，在项目根目录另开终端启动 Web。

```sh
npm --prefix web run dev -- --hostname 127.0.0.1
```

打开 [localhost:3000](http://localhost:3000) 即可使用。个人模式仅供本机访问。

<details>
<summary><strong>在个人模式下选择转录服务与文本模型</strong></summary>

在「设置 → 开发者」中分别配置转录和文本生成。原始转录、审校稿和 AI 生成内容分开保存。

- **音频转录**支持 ElevenLabs Scribe v2、AssemblyAI、DeepInfra 和通义听悟。Apple Silicon Mac 也可运行 `uv sync --frozen --extra dev --extra local-asr` 安装本地 MLX Whisper 依赖。
- **文本生成**支持兼容 OpenAI 的 Responses 或 Chat Completions 接口，用于审校、摘要、导图和问答。

</details>

使用第三方服务处理节目时，相关音频或文本会发送给所选服务，可能产生费用。官方服务的模型由管理员配置。请仅处理你有权使用的内容，并对照原文核实 AI 生成的结论。

## 开发与贡献

| 目录 | 内容 |
| --- | --- |
| [web/](web/) · [packages/](packages/) | Next.js、React、共享界面和播客业务逻辑 |
| [src/podcast_news_lab/](src/podcast_news_lab/) · [migrations/](migrations/) | FastAPI、SQLite、账号、播放进度、转录和生成任务 |
| [apps/mobile/](apps/mobile/) | Vite、Capacitor、Swift、原生 AVPlayer 和系统钥匙串 |
| [contracts/](contracts/) · [tests/](tests/) | 接口定义与回归测试 |

[开发与打包](docs/DEVELOPMENT.md) · [反馈问题](https://github.com/learner-ui/Lintin/issues) · [安全反馈](SECURITY.md)

项目原创代码采用 [MIT 许可](LICENSE)。依赖和字体保留各自的[许可与署名](THIRD_PARTY.md)。截图中的节目、封面与品牌归各自权利人所有。
