import { useEffect, useId, useState, type FormEvent } from "react";
import type { AppSettings } from "../types";
import type { AppCapabilities } from "../api";

export type ImportDialogProps = {
  open: boolean;
  defaults?: ImportDialogDefaults | null;
  submitting?: boolean;
  error?: string | null;
  capabilities?: AppCapabilities | null;
  onClose: () => void;
  onSubmit: (formData: FormData) => void | Promise<void>;
};

type ImportDialogDefaults = AppSettings & {
  defaultTranscriptionModel?: string;
  defaultMinutesModel?: string;
  defaultPunctuationModel?: string;
};

const AUDIO_ACCEPT = ".mp3,.m4a,.wav,.mp4,.mov,.aac,.flac,.ogg,.webm,audio/*,video/mp4,video/quicktime";

export function ImportDialog({ open, defaults, capabilities, submitting = false, error, onClose, onSubmit }: ImportDialogProps) {
  const titleId = useId();
  const [fileName, setFileName] = useState("");
  const [transcriptionProvider, setTranscriptionProvider] = useState(defaults?.transcriptionProvider || "openrouter");
  const [processingMode, setProcessingMode] = useState(defaults?.processingMode || "full");
  const [containsPlayedMedia, setContainsPlayedMedia] = useState(Boolean(defaults?.containsPlayedMedia));

  useEffect(() => {
    if (open) {
      setTranscriptionProvider(defaults?.transcriptionProvider || "openrouter");
      setProcessingMode(defaults?.processingMode || "full");
      setContainsPlayedMedia(Boolean(defaults?.containsPlayedMedia));
    }
  }, [open, defaults?.transcriptionProvider, defaults?.processingMode, defaults?.containsPlayedMedia]);

  if (!open) {
    return null;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit(new FormData(event.currentTarget));
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal import-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <form className="job-form" onSubmit={handleSubmit}>
          <button className="modal-close" type="button" aria-label="关闭导入弹窗" onClick={onClose}>
            ×
          </button>

          <header className="modal-header">
            <span className="modal-icon" aria-hidden="true">
              ⇧
            </span>
            <div>
              <h2 id={titleId}>导入会议录音</h2>
              <p>上传音频或视频文件，生成转写稿、会议纪要、行动项和结构化 JSON。</p>
            </div>
          </header>

          <label className="drop-zone">
            <span className="file-glyph" aria-hidden="true">
              ♫
            </span>
            <span className="select-file-button">{fileName || "选择音频文件"}</span>
            <input
              name="audio"
              type="file"
              accept={AUDIO_ACCEPT}
              required
              onChange={(event) => setFileName(event.currentTarget.files?.[0]?.name || "")}
            />
            <span className="file-types">MP3, M4A, WAV, MP4, MOV, AAC, FLAC, OGG, WebM</span>
          </label>

          <details className="config-drawer modal-fields" open>
            <summary>处理设置</summary>

            {capabilities?.recommendedProvider ? (
              <p className="form-notice">本机建议：{providerRecommendation(capabilities.recommendedProvider)}。你仍可以在下面修改。</p>
            ) : null}

            <label className="field">
              <span>会议标题</span>
              <input name="meetingTitle" type="text" defaultValue={defaults?.meetingTitle || "会议纪要"} />
            </label>

            <div className="split-fields">
              <label className="field">
                <span>处理内容</span>
                <select name="processingMode" value={processingMode} onChange={(event) => setProcessingMode(event.currentTarget.value)}>
                  <option value="full">原始稿和纪要（整理稿可选）</option>
                  <option value="transcription_only">只做转写和说话人</option>
                </select>
              </label>

              <label className="field">
                <span>处理档位</span>
                <select name="profile" defaultValue={defaults?.profile || "fast"}>
                  <option value="fast">快速档（0.6B）</option>
                  <option value="quality">精细档（1.7B）</option>
                </select>
              </label>
            </div>

            {processingMode === "full" ? (
              <label className="import-check-row">
                <input
                  name="enableTranscriptOrganization"
                  type="checkbox"
                  value="true"
                  defaultChecked={Boolean(defaults?.enableTranscriptOrganization)}
                />
                <span>生成整理稿（默认关闭，开启后模型可以改写文字和说话人）</span>
              </label>
            ) : null}

            <input name="punctuationModelEnabledSubmitted" type="hidden" value="true" />
            <label className="import-check-row">
              <input
                name="punctuationModelEnabled"
                type="checkbox"
                value="true"
                defaultChecked={defaults?.punctuationModelEnabled !== false}
              />
              <span>使用小模型重新断句和补标点（不允许修改原文字和说话人）</span>
            </label>

            <input name="containsPlayedMediaSubmitted" type="hidden" value="true" />
            <label className="import-check-row">
              <input
                name="containsPlayedMedia"
                type="checkbox"
                value="true"
                checked={containsPlayedMedia}
                onChange={(event) => setContainsPlayedMedia(event.currentTarget.checked)}
              />
              <span>录音包含视频或其他播放内容</span>
            </label>

            {containsPlayedMedia ? (
              <label className="field">
                <span>预计现场参会人数</span>
                <input name="participantCount" type="number" min="0" max="20" step="1" defaultValue={defaults?.participantCount ?? 0} />
                <small>只用于提示疑似媒体区间，不会限制 pyannote 识别出的声音数量。</small>
              </label>
            ) : null}

            <div className="split-fields">
              <label className="field">
                <span>切片分钟数</span>
                <input name="segmentMinutes" type="number" min="1" max="4" step="1" defaultValue={defaults?.segmentMinutes ?? 4} />
              </label>

              <label className="field">
                <span>输出语言</span>
                <select name="outputLanguage" defaultValue={defaults?.outputLanguage || "zh-CN"}>
                  <option value="zh-CN">中文</option>
                  <option value="en">English</option>
                  <option value="ja">日本語</option>
                </select>
              </label>
            </div>

            <details className="config-drawer">
              <summary>模型和接口设置</summary>

              <label className="field">
                <span>语音转写来源</span>
                <select
                  name="transcriptionProvider"
                  value={transcriptionProvider}
                  onChange={(event) => setTranscriptionProvider(event.currentTarget.value)}
                >
                  <option value="openrouter">OpenRouter 在线 ASR</option>
                  <option value="hybrid_local_openrouter">混合转写（本地1路 + OpenRouter 3路）</option>
                  <option value="local_qwen_mlx">本地 Qwen3-ASR 0.6B（MLX）</option>
                  <option value="local_qwen_transformers">本地 Qwen3-ASR（NVIDIA / Transformers）</option>
                </select>
              </label>

              {transcriptionProvider === "openrouter" || transcriptionProvider === "hybrid_local_openrouter" ? (
                <p className="form-notice">{transcriptionProvider === "hybrid_local_openrouter"
                  ? "混合转写会把大约四分之三的音频块发送到 OpenRouter。"
                  : "在线转写会把音频块发送到 OpenRouter。整理稿和纪要也会发送会议文字。"}</p>
              ) : null}

              <label className="field">
                <span>OpenRouter 转写模型</span>
                <input
                  name="transcriptionModel"
                  type="text"
                  defaultValue={defaults?.transcriptionModel || defaults?.defaultTranscriptionModel || ""}
                  placeholder="qwen/qwen3-asr-flash-2026-02-10"
                />
              </label>

              <label className="field">
                <span>本地 Qwen3-ASR 地址</span>
                <input
                  name="localQwenAsrBaseUrl"
                  type="url"
                  defaultValue={defaults?.localQwenAsrBaseUrl || defaults?.defaultLocalQwenAsrBaseUrl || "http://127.0.0.1:8765/v1"}
                />
              </label>

              <label className="field">
                <span>本地 Qwen3-ASR 模型</span>
                <input
                  name="localQwenAsrModel"
                  type="text"
                  defaultValue={defaults?.localQwenAsrModel || defaults?.defaultLocalQwenAsrModel || "Qwen/Qwen3-ASR-0.6B"}
                />
              </label>

              <label className="field">
                <span>本地服务访问令牌</span>
                <input name="localQwenAsrApiKey" type="password" placeholder="可留空，使用设置页已保存令牌" autoComplete="off" />
              </label>

              <label className="field">
                <span>多人对话整理模型</span>
                <input
                  name="transcriptPolishModel"
                  type="text"
                  defaultValue={defaults?.transcriptPolishModel || defaults?.defaultTranscriptPolishModel || ""}
                  placeholder="qwen/qwen3.7-plus"
                />
              </label>

              <label className="field">
                <span>断句和标点模型</span>
                <input
                  name="punctuationModel"
                  type="text"
                  defaultValue={defaults?.punctuationModel || defaults?.defaultPunctuationModel || "qwen/qwen3.6-flash"}
                  placeholder="qwen/qwen3.6-flash"
                />
              </label>

              <label className="field">
                <span>纪要模型</span>
                <input
                  name="minutesModel"
                  type="text"
                  defaultValue={defaults?.minutesModel || defaults?.defaultMinutesModel || ""}
                  placeholder="deepseek/deepseek-v4-flash"
                />
              </label>

              <div className="split-fields">
                <label className="field">
                  <span>说话人分离</span>
                  <select name="diarizationProvider" defaultValue={defaults?.diarizationProvider || "none"}>
                    <option value="none">关闭</option>
                    <option value="pyannote-local">pyannote 本地</option>
                    <option value="nemo-local">NeMo 本地</option>
                  </select>
                </label>

                <label className="field">
                  <span>{containsPlayedMedia ? "说话人数（播放内容模式下忽略）" : "说话人数"}</span>
                  <input name="speakerCount" type="number" min="0" max="12" step="1" defaultValue={defaults?.speakerCount ?? 0} />
                </label>
              </div>

              <div className="split-fields">
                <label className="field">
                  <span>分离模式</span>
                  <select name="diarizationMode" defaultValue={defaults?.diarizationMode || "auto"}>
                    <option value="auto">自动</option>
                    <option value="fast">快速模式</option>
                    <option value="full">完整模式</option>
                  </select>
                </label>

                <label className="field">
                  <span>运行设备</span>
                  <select name="diarizationDevice" defaultValue={defaults?.diarizationDevice || "auto"}>
                    <option value="auto">自动</option>
                    <option value="mps">MPS</option>
                    <option value="cpu">CPU</option>
                    <option value="cuda">CUDA</option>
                  </select>
                </label>
              </div>

              <label className="field">
                <span>本地分离超时分钟数</span>
                <input
                  name="diarizationTimeoutMinutes"
                  type="number"
                  min="5"
                  max="120"
                  step="5"
                  defaultValue={defaults?.diarizationTimeoutMinutes ?? 30}
                />
              </label>

              <label className="field">
                <span>Base URL</span>
                <input name="baseUrl" type="url" defaultValue={defaults?.baseUrl || ""} placeholder="https://openrouter.ai/api/v1" />
              </label>

              <label className="field">
                <span>API key</span>
                <input name="apiKey" type="password" placeholder="可留空，使用已保存设置或 .env" autoComplete="off" />
              </label>
            </details>
          </details>

          {error ? <p className="form-error">{error}</p> : null}

          <footer className="modal-footer">
            <button className="cancel-button" type="button" onClick={onClose}>
              取消
            </button>
            <button className="import-button" type="submit" disabled={submitting}>
              <span aria-hidden="true">⇧</span>
              {submitting ? "正在创建任务" : "开始处理"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

function providerRecommendation(provider?: string) {
  if (provider === "local_qwen_mlx") return "Apple 芯片使用本地 MLX 转写";
  if (provider === "local_qwen_transformers") return "NVIDIA 显卡使用本地 Transformers 转写";
  return "使用在线转写";
}
