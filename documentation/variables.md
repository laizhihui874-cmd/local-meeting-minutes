# 配置变量

| 变量 | 用途 | 是否敏感 |
| --- | --- | --- |
| `PORT`、`APP_PUBLIC_URL` | 本地服务地址 | 否 |
| `OPENROUTER_API_KEY` | 在线转写、补标点、整理和纪要 | 是 |
| `OPENROUTER_BASE_URL` | OpenRouter 地址 | 否 |
| `OPENROUTER_TRANSCRIPTION_MODEL` | 在线转写模型 | 否 |
| `OPENROUTER_TRANSCRIPT_POLISH_MODEL` | 整理模型 | 否 |
| `OPENROUTER_PUNCTUATION_MODEL` | 断句和补标点模型，默认 `qwen/qwen3.6-flash` | 否 |
| `OPENROUTER_MINUTES_MODEL` | 纪要模型 | 否 |
| `OPENROUTER_TRANSCRIPTION_TIMEOUT_SECONDS` | 单次在线转写等待秒数，默认 180 | 否 |
| `OPENROUTER_CHAT_TIMEOUT_SECONDS` | 单次整理、纪要或问答等待秒数，默认 120 | 否 |
| `OPENROUTER_TRANSCRIPTION_RETRIES` | 在线转写临时失败后的重试次数，默认 1 | 否 |
| `TRANSCRIPT_POLISH_CONCURRENCY` | 整理并发数 | 否 |
| `PUNCTUATION_CONCURRENCY` | 补标点并发数，默认 3 | 否 |
| `LOCAL_QWEN_ASR_BASE_URL`、`LOCAL_QWEN_ASR_MODEL` | 本地 ASR 服务和模型 | 否 |
| `LOCAL_QWEN_ASR_API_KEY` | 本地 ASR 服务 Token，可为空 | 是 |
| `PYTHON_PATH`、`DIARIZATION_PYTHON` | Python 运行环境 | 否 |
| `DIARIZATION_DEVICE`、`DIARIZATION_TIMEOUT_MINUTES` | 说话人分析设备和超时 | 否 |
| `HF_HOME`、`PYANNOTE_CACHE`、`PYANNOTE_MODEL` | 模型目录和 pyannote 模型 | 否 |
| `PYANNOTE_AUTH_TOKEN` | Hugging Face Token | 是 |
| `NEMO_SORTFORMER_MODEL` | NeMo 说话人模型 | 否 |

`MEETING_INTEGRATION_TOKEN` 用于 WorkTrace 接口，调用时通过 Bearer Token 或 `x-integration-token` 传入。

实际默认值见项目根目录的 `.env.example`，Token 不要写进任务文件或文档。
