# 结构说明

## 当前结构

| 部分 | 当前实现 |
| --- | --- |
| 界面 | React、TypeScript、Vite |
| 服务 | Node.js、Express |
| 桌面应用 | Electron，当前主要配置 macOS 打包 |
| 音频 | ffmpeg 切片和格式处理 |
| 转写 | OpenRouter、本地 MLX Qwen3-ASR 0.6B/1.7B，或 NVIDIA Transformers 兼容服务 |
| 说话人 | 本地 pyannote 或 NeMo |
| 断句、整理和纪要 | OpenRouter；断句模型失败时保留程序规则结果 |
| 存储 | `data/jobs/<jobId>` 下的 JSON、Markdown、音频和日志 |

## 已接入的数据和接口

- 处理层输出统一原始稿，桌面端和 WorkTrace 都读取这份结果。
- WorkTrace 的 `meeting-transcript.v1` 同时提供扁平逐句和分段结果，便于直接入库，也兼容已有调用。
- `meeting-job.v2` 把音频准备、转写、说话人、对齐、整理、纪要和导出分开记录。
- 原始逐句保存声学说话人、文字、句级时间、词级时间、句界修正原因和重叠范围；每段保存文字对齐质量。整理逐句保存模型修改后的内容和版本。
- 旧任务只在读取时转换；重新处理时才写新格式。
- 已增加能力检查、进度事件、稿件读取、阶段重试和整理版本恢复接口。

旧任务读取时补成新结构，不批量改写原文件。
