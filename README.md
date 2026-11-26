<div align="center">

# Weavora

**把每天看到的信号，变成有来源、可核验、能分发的内容。**

一个本地优先的内容研究与多平台发布工作区。AI 是可选助手，资料、草稿和发布文件始终留在自己的项目目录中。

[快速开始](#快速开始) · [功能截图](#功能截图) · [配置说明](#配置说明) · [问题反馈](https://github.com/AscendiaLab/Weavora/issues)

[![GitHub stars](https://img.shields.io/github/stars/AscendiaLab/Weavora?style=flat-square)](https://github.com/AscendiaLab/Weavora/stargazers)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-43853d?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)

</div>

Weavora 把内容生产中分散的步骤放进同一条工作流：收集公开信息、判断选题、整理资料、写作和核验、预览排版，再生成适配不同平台的发布文件。你可以只用 RSS 和本地编辑，也可以按需接入 AI、Agent Reach 和微信公众号草稿箱。

## 功能截图

### 内容工作台

查看近期热点、内容进度、来源状态和下一步操作。

![Weavora 内容工作台首页](assets/screenshots/workbench-overview.png)

### 写作与核验

在同一篇文章中管理正文、资料、实验记录、版本和发布检查。

![Weavora 写作与核验工作区](assets/screenshots/editor-workflow.png)

## 能做什么

- **追踪信息**：聚合 RSS 与可选的 Agent Reach 来源，整理近期热点和原始链接。
- **管理文章**：把选题、正文、来源、实验记录和历史版本放在一起，按状态推进。
- **按需使用 AI**：通过 OpenAI 兼容接口生成摘要、推理结果和写作候选；不配置模型也能采集、编辑和导出。
- **生成配图与预览**：按文章规划封面和正文插图，在本地预览 Markdown 与公众号排版。
- **准备多平台发布**：生成公众号、博客、邮件、社交平台等渠道文件；配置公众号凭证后可上传到草稿箱。其他平台仍需人工检查并发布。
- **保留本地数据**：文章、配置和素材保存在当前工作区，不要求注册云端账号。

## 快速开始

需要 Node.js 22 或更高版本。

```powershell
git clone https://github.com/AscendiaLab/Weavora.git
cd Weavora
npm ci
Copy-Item .env.example .env
npm run init
npm run ui
```

打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)。首次运行后，先在“品牌档案”中设置工作区名称和写作偏好，再到“设置”中配置需要使用的服务。

macOS / Linux 创建 `.env` 的命令是：

```sh
cp .env.example .env
```

## 配置说明

- `config/profile.json`：工作区名称、作者、读者和表达偏好。运行 `npm run init` 后由示例配置生成。
- `config/sources.json`：RSS 和 Agent Reach 信息来源，可按需启用或停用。
- `.env`：AI API Key、微信公众号凭证及可选图片服务凭证。密钥不会显示在界面或活动记录中。

AI 使用 OpenAI 兼容接口，可在设置中填写 Base URL、模型、协议和 API Key。微信公众号草稿上传需要公众号 AppID、AppSecret 及对应接口权限；上传后仍需到公众号后台检查并手动发布。

配图可选调用 dev.to 新文章页面使用的图片生成接口。该接口依赖 dev.to 登录 Cookie 和 CSRF Token，不是稳定的公开 API；会话可能失效，未配置时不影响其他功能。

Agent Reach 为可选集成。在 Windows PowerShell 中可运行：

```powershell
.\scripts\install-agent-reach.ps1
```

更多集成说明见 [docs/third-party](docs/third-party/)；渠道输出方式见 [多平台分发说明](docs/multi-platform.md)。

## 常用命令

```sh
npm run collect                         # 采集 RSS 素材
npm run hotspots                        # 生成每日热点简报
npm run draft -- --title "文章标题"      # 新建文章草稿
npm run render -- --folder "草稿目录"    # 生成公众号预览文件
npm run distribute -- --folder "草稿目录" # 生成多平台发布文件
npm test                                # 运行测试
```

## 本地数据与隐私

`.env`、`content/`、`.cache/`、`logs/`、个人档案和用户素材均由 Git 忽略。它们不会随代码推送。请不要提交 API Key、Cookie、账号凭证、未发布文章或私人图片。工作台默认只监听本机地址 `127.0.0.1`，不应直接暴露到公网。

## 许可证

Weavora 使用 [MIT License](LICENSE)。第三方项目和外部服务说明见 [LICENSE-NOTICES.md](LICENSE-NOTICES.md)。
