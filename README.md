# 本地会议纪要助手

## 项目简介

本地会议纪要助手是一款面向长录音和多人会议的桌面应用。它可以使用本地 Qwen3-ASR 或 OpenRouter 完成转写，结合 pyannote、NeMo 处理匿名说话人和词级时间，并逐步生成原始稿、可选整理稿、会议纪要和行动项。

项目优先保留完整原始转写，支持边处理边查看、阶段重试、说话人调整和媒体声音标记。本地数据、模型和运行记录默认留在用户电脑中；需要联网的处理阶段会单独说明。应用提供 React 工作台，也可以打包为 Electron 桌面软件。

## 主要功能

- 导入常见音频和视频文件，查看处理进度，暂停或继续任务。
- 使用 OpenRouter 转写、本地 Qwen3-ASR 0.6B/1.7B，或使用本地单路加 OpenRouter 三路的混合模式。
- 可选 pyannote 或 NeMo 说话人分离；结果为匿名说话人标签。
- 保留原始转写、整理稿、纪要、行动项、模型响应和任务日志。
- 编辑纪要、回看原文、管理说话人、搜索会议内容并与会议助手对话。
- 将 Markdown 和 JSON 写入本地会议仓库。

## 启动

要求 Node.js 18 以上。

```bash
npm install
cp .env.example .env
# 在 .env 中填写 OPENROUTER_API_KEY
npm run dev
```

打开 `http://localhost:3100`。开发模式会同时启动 Express API 和 Vite；生产模式使用：

```bash
npm run build
npm start
```

使用本地 ASR 的 `transcription_only` 任务不需要 OpenRouter API key；整理稿、纪要和会议助手仍需要该密钥。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 启动 API 和前端开发服务 |
| `npm test` | 运行 Node 测试 |
| `npm run check` | 检查 TypeScript 和 JavaScript 语法 |
| `npm run build` | 构建前端 |
| `npm run electron:dev` | 构建并打开 Electron 应用 |
| `npm run dist:mac` | 生成 macOS DMG 和 ZIP |
| `npm run dist:win` | 生成 Windows NSIS 和 ZIP |
| `npm run dist:linux` | 生成 Linux AppImage 和 DEB |

## 数据和隐私

开发模式下，任务默认写入 `data/jobs/<jobId>`，应用设置写入 `data/app-settings.json`，可读会议文档写入 `data/meetings`。Electron 版本把同样的目录结构放在系统分配的应用数据目录中。这些数据不会提交到 Git。

OpenRouter 模式会上传音频片段和文字；本地 Qwen3-ASR 只替换转写阶段。启用 pyannote 或 NeMo 时，说话人分离在本机运行。Windows/Linux 的 NVIDIA 本地转写目前需要另行启动 OpenAI 兼容的 Transformers 服务。

## 文档

- [改造交接](documentation/handoff.md)：接手人员先看，说明当前状态、改造顺序、常用命令和已知问题。
- [改造结构与流程](documentation/architecture.md)：后续结构和数据方案；处理步骤见 [flows.md](documentation/flows.md)。
- [模型、配置与验收](documentation/automation.md)：模型权限；配置见 [variables.md](documentation/variables.md)，验收见 [tests.md](documentation/tests.md)。
- [源码发布检查](documentation/publishing.md)：公开仓库允许提交的目录和发布前检查项。

## 源码发布范围

公开仓库只包含运行源码、测试、必要的配置示例和简短文档。本机录音、任务结果、API key、应用设置、模型文件、运行日志、构建产物、内部测试记录和参考项目不会提交。
