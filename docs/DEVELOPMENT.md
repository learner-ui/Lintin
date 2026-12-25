# 开发、测试与发布

本仓库包含 Web、托管 API 和两种 iOS 发行配置。使用独立测试目录，不要让测试连接正在使用的资料库。除主动配置的集成验证外，开发检查无需真实模型密钥。

## 依赖和检查

准备 Python 3.12、uv、Node.js 22.22+ 和 FFmpeg。以下命令在项目根目录执行。

```sh
uv sync --frozen --extra dev
npm ci --prefix web
npm ci --prefix apps/mobile
.venv/bin/ruff check .
.venv/bin/python scripts/check_architecture.py
.venv/bin/python scripts/export_openapi.py --check
.venv/bin/python -m pytest
npm --prefix web run api:types:check
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run test:all
npm --prefix apps/mobile run lint
npm --prefix apps/mobile test
```

Web 默认测试面向个人模式。托管服务请在构建时设置 `NEXT_PUBLIC_PNLAB_HOSTED=1`。账号管理和访问控制由 FastAPI 负责。前端只应通过同源 API 或原生端口访问业务数据。数据库迁移请追加新文件，并保留升级测试。

## 构建 iOS

在安装完整 Xcode 和 iOS SDK 的 Mac 上执行。先完成上方两个 npm 安装步骤。v1.0 构建使用 Xcode 27.3，最低运行系统为 iOS 17。

```sh
swift test --package-path apps/mobile/native
python3 -m unittest discover -s apps/mobile/tests -p 'test_*.py'
cd apps/mobile
npm run ios:package -- --build 2026122601
```

打包脚本会更新工程构建号，构建静态资源，验证前端依赖边界，再编译 arm64 真机程序。新发行请指定新的十位构建号。默认输出在 `apps/mobile/build/ipa/`。

两份 IPA 共享可执行文件和前端资源。官方版固定使用官方地址，自建版在启动服务和 WebView 之前由原生界面选择 HTTPS 域名。只有自建版带切换服务器的 iOS 设置项。会话按服务器地址存入系统钥匙串，播放缓存按服务器和用户隔离。换服需冷启动。

## 签名和校验

[发行页](https://github.com/learner-ui/Lintin/releases/latest)提供原始未签名 IPA 及校验文件。下载两份安装包和清单后在同一目录运行 `shasum -a 256 -c SHA256SUMS.txt`。只下载一份时，可用 `shasum -a 256 文件名.ipa` 与清单对应行比对。重新签名后文件摘要会改变。

将安装包交给自己信任的签名环境，使用匹配的 App ID、证书和描述文件，确保主程序和嵌入框架正确签名、系统钥匙串可用。签名身份与安装权限由安装者负责。两个包的原始标识相同，不建议互相覆盖安装。签名前请确认没有误选模拟器产物。

## 维护者发布检查

在干净的 Git 工作区内，把两份同一构建号的 IPA 放到独立目录。在目录内执行 `shasum -a 256 Lintin-*.ipa > SHA256SUMS.txt`，然后返回仓库根目录。

```sh
git diff --check
python3 scripts/verify_release.py /path/to/release
gitleaks git . --redact
```

检查脚本验证跟踪文件、敏感路径、ZIP 完整性、Bundle ID、目标平台、签名状态、两版配置和校验和。请另行复查新引入的二进制、第三方许可和截图。只把两个真机包与校验文件附到 GitHub Release，勿提交安装包和本地数据库。
