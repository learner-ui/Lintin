# 开发、测试与发布

本仓库包含 Web、托管 API 和 iOS 客户端。使用独立测试目录，不要让测试连接正在使用的资料库。除主动配置的集成验证外，开发检查无需真实模型密钥。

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

## 播放时钟回归

完成 Web 依赖安装后，在仓库根目录运行以下命令。测试使用隔离的 Chromium 页面、模拟接口和本地生成的测试音频，无需启动服务或登录账号。

```sh
npm --prefix experiments/ui-reference-lab install --no-package-lock
(cd experiments/ui-reference-lab && npx --no-install playwright install --only-shell chromium)
npm --prefix experiments/ui-reference-lab run player-clock-matrix
```

测试先实际播放并暂停音频，再连续送入 20 个间隔 0.25 秒的播放位置。进度条和逐字稿高亮应跟随时间变化，工作区、页头和离线整页不应因此重新渲染，思维导图不应重新计算，快捷键也不应重新绑定。另有用例检查跨集定位、离线续播、片段播放和跨句选区。

## 构建 iOS

在安装完整 Xcode 和 iOS SDK 的 Mac 上执行。先完成上方两个 npm 安装步骤。v1.0 构建使用 Xcode 27.3，最低运行系统为 iOS 17。

```sh
swift test --package-path apps/mobile/native
python3 -m unittest discover -s apps/mobile/tests -p 'test_*.py'
cd apps/mobile
npm run ios:package -- --build 2026122601
```

打包脚本会更新工程构建号，构建静态资源，验证前端依赖边界，再编译 arm64 真机程序。新发行请指定新的十位构建号。默认输出在 `apps/mobile/build/ipa/`。

iOS 客户端固定连接 `https://lintin.top`。会话凭据保存在系统钥匙串中，播放缓存按账号隔离。

## 签名和校验

从[发行页](https://github.com/learner-ui/Lintin/releases/latest)下载未签名 IPA 和 `SHA256SUMS.txt`。在下载目录运行 `shasum -a 256 -c SHA256SUMS.txt`，确认显示 `OK` 后再签名。重新签名后文件摘要会改变。

将安装包交给自己信任的签名环境，使用匹配的 App ID、证书和描述文件，确保主程序和嵌入框架正确签名、系统钥匙串可用。签名身份与安装权限由安装者负责。签名前请确认没有误选模拟器产物。

## 维护者发布检查

在干净的 Git 工作区内，把本次构建的 `Lintin-<构建号>-official-unsigned.ipa` 放到空目录。在该目录执行 `shasum -a 256 Lintin-*-official-unsigned.ipa > SHA256SUMS.txt`，然后返回仓库根目录。

```sh
git diff --check
python3 scripts/verify_release.py /path/to/release
gitleaks git . --redact
```

检查脚本验证跟踪文件、敏感路径、ZIP 完整性、Bundle ID、目标平台、签名状态、安装包数量和校验和。请另行复查新引入的二进制、第三方许可和截图。仅将官方 IPA 和校验文件附到 GitHub Release，勿提交安装包和本地数据库。
