import { useEffect, useState, type FormEvent } from "react";
import type { AppSettings } from "../types";
import {
  getLocalAsrManagerStatus,
  getLocalDiarizationManagerStatus,
  prepareLocalAsr,
  prepareLocalDiarization,
  startLocalAsr,
  stopLocalAsr,
  type LocalAsrManagerStatus,
  type LocalDiarizationManagerStatus
} from "../api";

export type SettingsSavePayload = AppSettings & {
  apiKey?: string;
  clearApiKey?: boolean;
  clearLocalQwenAsrApiKey?: boolean;
};

export type SettingsPanelProps = {
  settings?: SettingsPanelSettings | null;
  saving?: boolean;
  saveMessage?: string | null;
  onSaveSettings: (settings: SettingsSavePayload) => void | Promise<void>;
  onReloadSettings?: () => void;
  onOpenImport?: () => void;
};

type SettingsPanelSettings = AppSettings & {
  defaultTranscriptionModel?: string;
  defaultTranscriptPolishModel?: string;
  defaultMinutesModel?: string;
  hasSavedApiKey?: boolean;
};

type SettingsTab = "models" | "audio" | "speakers" | "prompts" | "data";

const SETTINGS_TABS: Array<{ value: SettingsTab; label: string }> = [
  { value: "models", label: "模型与接口" },
  { value: "audio", label: "音频处理" },
  { value: "speakers", label: "说话人" },
  { value: "prompts", label: "提示词" },
  { value: "data", label: "本地数据" }
];

export function SettingsPanel({ settings, saving = false, saveMessage, onSaveSettings, onReloadSettings, onOpenImport }: SettingsPanelProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("models");
  const [localAsrManager, setLocalAsrManager] = useState<LocalAsrManagerStatus | null>(null);
  const [localAsrAction, setLocalAsrAction] = useState<string | null>(null);
  const [localAsrError, setLocalAsrError] = useState<string | null>(null);
  const [diarizationManager, setDiarizationManager] = useState<LocalDiarizationManagerStatus | null>(null);
  const [diarizationAction, setDiarizationAction] = useState(false);
  const [diarizationError, setDiarizationError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const status = await getLocalAsrManagerStatus(settings?.profile || "fast");
        if (active) setLocalAsrManager(status);
      } catch (error) {
        if (active) setLocalAsrError(error instanceof Error ? error.message : "无法读取本地模型状态。");
      }
    }
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [settings?.profile]);

  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const status = await getLocalDiarizationManagerStatus();
        if (active) setDiarizationManager(status);
      } catch (error) {
        if (active) setDiarizationError(error instanceof Error ? error.message : "无法读取说话人模型状态。");
      }
    }
    refresh();
    const timer = window.setInterval(refresh, 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  async function runDiarizationPrepare() {
    setDiarizationAction(true);
    setDiarizationError(null);
    try {
      setDiarizationManager(await prepareLocalDiarization());
    } catch (error) {
      setDiarizationError(error instanceof Error ? error.message : "说话人模型安装失败。");
    } finally {
      setDiarizationAction(false);
    }
  }

  async function runLocalAsrAction(action: "prepare" | "start" | "stop") {
    setLocalAsrAction(action);
    setLocalAsrError(null);
    try {
      const status = action === "prepare"
        ? await prepareLocalAsr(settings?.profile || "fast")
        : action === "start"
          ? await startLocalAsr(settings?.profile || "fast")
          : await stopLocalAsr();
      setLocalAsrManager(status);
      onReloadSettings?.();
    } catch (error) {
      setLocalAsrError(error instanceof Error ? error.message : "本地模型操作失败。");
    } finally {
      setLocalAsrAction(null);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);

    onSaveSettings({
      meetingTitle: stringField(formData, "meetingTitle"),
      baseUrl: stringField(formData, "baseUrl"),
      apiKey: stringField(formData, "apiKey"),
      clearApiKey: formData.get("clearApiKey") === "on",
      transcriptionProvider: stringField(formData, "transcriptionProvider"),
      profile: stringField(formData, "profile"),
      processingMode: stringField(formData, "processingMode"),
      enableTranscriptOrganization: formData.get("enableTranscriptOrganization") === "on",
      punctuationModelEnabled: formData.get("punctuationModelEnabled") === "on",
      transcriptionModel: stringField(formData, "transcriptionModel"),
      localQwenAsrBaseUrl: stringField(formData, "localQwenAsrBaseUrl"),
      localQwenAsrModel: stringField(formData, "localQwenAsrModel"),
      localQwenAsrApiKey: stringField(formData, "localQwenAsrApiKey"),
      localQwenAsrConcurrency: numberField(formData, "localQwenAsrConcurrency"),
      clearLocalQwenAsrApiKey: formData.get("clearLocalQwenAsrApiKey") === "on",
      transcriptPolishModel: stringField(formData, "transcriptPolishModel"),
      punctuationModel: stringField(formData, "punctuationModel"),
      minutesModel: stringField(formData, "minutesModel"),
      segmentMinutes: numberField(formData, "segmentMinutes"),
      transcriptPolishConcurrency: numberField(formData, "transcriptPolishConcurrency"),
      outputLanguage: stringField(formData, "outputLanguage"),
      diarizationProvider: stringField(formData, "diarizationProvider"),
      diarizationMode: stringField(formData, "diarizationMode"),
      diarizationDevice: stringField(formData, "diarizationDevice"),
      diarizationTimeoutMinutes: numberField(formData, "diarizationTimeoutMinutes"),
      speakerCount: numberField(formData, "speakerCount"),
      transcriptPolishPrompt: stringField(formData, "transcriptPolishPrompt"),
      minutesPrompt: stringField(formData, "minutesPrompt"),
      repositoryRoot: stringField(formData, "repositoryRoot"),
      keepIntermediateFiles: formData.get("keepIntermediateFiles") === "on",
      autoWriteMarkdown: formData.get("autoWriteMarkdown") === "on",
      defaultExportFormats: formData.getAll("defaultExportFormats").map((value) => String(value))
    });
  }

  const exportFormats = settings?.defaultExportFormats?.length ? settings.defaultExportFormats : ["markdown", "json"];

  return (
    <section className="settings-view settings-console" aria-labelledby="settings-title">
      <header className="settings-header">
        <div>
          <p className="pane-kicker">项目设置</p>
          <h2 id="settings-title">处理配置</h2>
        </div>
        {onOpenImport ? (
          <button className="outline-button" type="button" onClick={onOpenImport}>
            导入音频
          </button>
        ) : null}
      </header>

      <div className="settings-tabs" role="tablist" aria-label="设置分类">
        {SETTINGS_TABS.map((tab) => (
          <button
            key={tab.value}
            className={`settings-tab${activeTab === tab.value ? " active" : ""}`}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.value}
            onClick={() => setActiveTab(tab.value)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="settings-scroll">
        <form className="settings-form" onSubmit={handleSubmit}>
          <div className={`settings-pane${activeTab === "models" ? " active" : ""}`} hidden={activeTab !== "models"}>
            <section className="settings-card">
              <div className="settings-card-head">
                <div>
                  <h3>模型与接口</h3>
                  <p>这里保存新任务默认使用的模型、接口地址和本机凭据。</p>
                </div>
              </div>

              <div className="settings-grid">
                <label className="settings-field">
                  <span>会议标题默认值</span>
                  <input name="meetingTitle" type="text" defaultValue={settings?.meetingTitle || "会议纪要"} />
                </label>
                <label className="settings-field">
                  <span>API key 状态</span>
                  <input value={settings?.hasSavedApiKey || settings?.hasApiKey ? "已保存" : "未检测到已保存 key"} type="text" disabled />
                </label>
                <label className="settings-field span-2">
                  <span>Base URL</span>
                  <input name="baseUrl" type="url" defaultValue={settings?.baseUrl || ""} placeholder="https://openrouter.ai/api/v1" />
                </label>
                <label className="settings-field span-2">
                  <span>API key</span>
                  <input name="apiKey" type="password" placeholder="留空表示不修改已保存的 key" autoComplete="off" />
                </label>
                <label className="settings-field span-2">
                  <span>语音转写来源</span>
                  <select name="transcriptionProvider" defaultValue={settings?.transcriptionProvider || "openrouter"}>
                    <option value="openrouter">OpenRouter 在线 ASR</option>
                    <option value="local_qwen_mlx">本地 Qwen3-ASR（MLX）</option>
                    <option value="hybrid_local_openrouter">混合转写（本地1路 + OpenRouter 3路）</option>
                    <option value="local_qwen_transformers">本地 Qwen3-ASR（NVIDIA / Transformers）</option>
                  </select>
                </label>
                <div className="settings-field span-2">
                  <span>混合转写说明</span>
                  <p className="settings-note">选择混合转写后，约四分之三的音频块会发送到 OpenRouter，本地同时处理一路。</p>
                </div>
                <label className="settings-field">
                  <span>默认处理档位</span>
                  <select name="profile" defaultValue={settings?.profile || "fast"}>
                    <option value="fast">快速档（0.6B）</option>
                    <option value="quality">精细档（1.7B）</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>默认处理内容</span>
                  <select name="processingMode" defaultValue={settings?.processingMode || "full"}>
                    <option value="full">转写和纪要（整理稿可选）</option>
                    <option value="transcription_only">只做转写和说话人</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>整理稿默认设置</span>
                  <span className="settings-note">
                    <input name="enableTranscriptOrganization" type="checkbox" defaultChecked={Boolean(settings?.enableTranscriptOrganization)} />
                    新任务默认生成整理稿
                  </span>
                </label>
                <label className="settings-field span-2">
                  <span>转写模型</span>
                  <input
                    name="transcriptionModel"
                    type="text"
                    defaultValue={settings?.transcriptionModel || settings?.defaultTranscriptionModel || ""}
                    placeholder="qwen/qwen3-asr-flash-2026-02-10"
                  />
                </label>
                <label className="settings-field span-2">
                  <span>本地 Qwen3-ASR 地址</span>
                  <input
                    name="localQwenAsrBaseUrl"
                    type="url"
                    defaultValue={settings?.localQwenAsrBaseUrl || settings?.defaultLocalQwenAsrBaseUrl || ""}
                    placeholder="http://127.0.0.1:8765/v1"
                  />
                </label>
                <label className="settings-field span-2">
                  <span>本地 Qwen3-ASR 模型</span>
                  <input
                    name="localQwenAsrModel"
                    type="text"
                    defaultValue={settings?.localQwenAsrModel || settings?.defaultLocalQwenAsrModel || "Qwen/Qwen3-ASR-0.6B"}
                  />
                </label>
                <label className="settings-field">
                  <span>本地服务令牌状态</span>
                  <input value={settings?.hasLocalQwenAsrApiKey ? "已保存" : "未保存"} type="text" disabled />
                </label>
                <label className="settings-field">
                  <span>本地服务访问令牌</span>
                  <input name="localQwenAsrApiKey" type="password" placeholder="与启动服务时的 --api-key 相同" autoComplete="off" />
                </label>
                <label className="settings-field">
                  <span>本地 ASR 并发</span>
                  <select name="localQwenAsrConcurrency" defaultValue={settings?.localQwenAsrConcurrency ?? 1}>
                    <option value="1">1（当前使用）</option>
                    <option value="2">2（双进程）</option>
                  </select>
                </label>
                <label className="settings-field span-2">
                  <span>多人对话整理模型</span>
                  <input
                    name="transcriptPolishModel"
                    type="text"
                    defaultValue={settings?.transcriptPolishModel || settings?.defaultTranscriptPolishModel || ""}
                    placeholder="qwen/qwen3.7-plus"
                  />
                </label>
                <label className="settings-field span-2">
                  <span>断句和标点模型</span>
                  <input
                    name="punctuationModel"
                    type="text"
                    defaultValue={settings?.punctuationModel || settings?.defaultPunctuationModel || "qwen/qwen3.6-flash"}
                    placeholder="qwen/qwen3.6-flash"
                  />
                </label>
                <label className="settings-field span-2">
                  <span>小模型标点</span>
                  <span className="settings-note">
                    <input name="punctuationModelEnabled" type="checkbox" defaultChecked={settings?.punctuationModelEnabled !== false} />
                    新任务使用小模型重新断句和补标点；模型改字时自动放弃该条结果
                  </span>
                </label>
                <label className="settings-field">
                  <span>对话整理并发数</span>
                  <input
                    name="transcriptPolishConcurrency"
                    type="number"
                    min="1"
                    max="8"
                    step="1"
                    defaultValue={settings?.transcriptPolishConcurrency ?? 3}
                  />
                </label>
                <div className="settings-field">
                  <span>并发说明</span>
                  <p className="settings-note">同一会议同时整理的批次数。遇到接口限流时程序会按批次重试。</p>
                </div>
                <label className="settings-field span-2">
                  <span>纪要模型</span>
                  <input
                    name="minutesModel"
                    type="text"
                    defaultValue={settings?.minutesModel || settings?.defaultMinutesModel || ""}
                    placeholder="deepseek/deepseek-v4-flash"
                  />
                </label>
              </div>
              <label className="check-row">
                <input name="clearApiKey" type="checkbox" />
                <span>保存时清除本机已保存的 API key</span>
              </label>
              <label className="check-row">
                <input name="clearLocalQwenAsrApiKey" type="checkbox" />
                <span>保存时清除本地 Qwen3-ASR 服务令牌</span>
              </label>
              <p className="settings-note">本地服务状态接口：<code>/api/local-asr/status</code></p>
              <section className="local-asr-manager" aria-label="本地 Qwen3-ASR 管理">
                <div className="local-asr-manager-head">
                  <div>
                    <strong>{localAsrManager?.modelId || (settings?.profile === "quality" ? "Qwen/Qwen3-ASR-1.7B" : "Qwen/Qwen3-ASR-0.6B")}</strong>
                    <p>{localAsrManager?.message || "正在读取本地模型状态…"}</p>
                  </div>
                  <span className={`local-asr-status is-${localAsrManager?.status || "loading"}`}>
                    {localAsrStatusLabel(localAsrManager?.status)}
                  </span>
                </div>
                <progress max="100" value={localAsrManager?.progress || 0} />
                <div className="local-asr-meta">
                  <span>环境：{localAsrManager?.runtimeReady ? "已安装" : "未安装"}</span>
                  <span>ASR：{localAsrManager?.asrModelReady ? "已下载" : "未下载"}</span>
                  <span>词级时间：{localAsrManager?.alignerReady ? "已下载" : "未下载"}</span>
                  <span>服务：{localAsrManager?.serviceReachable ? localAsrManager.managedService ? "程序已启动" : "检测到现有服务" : "未运行"}</span>
                </div>
                <div className="local-asr-actions">
                  <button
                    type="button"
                    onClick={() => runLocalAsrAction("prepare")}
                    disabled={Boolean(localAsrAction || localAsrManager?.busy)}
                  >
                    {localAsrAction === "prepare" ? "正在开始…" : `安装环境并下载${settings?.profile === "quality" ? "1.7B" : "0.6B"}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => runLocalAsrAction("start")}
                    disabled={Boolean(localAsrAction || localAsrManager?.busy || !localAsrManager?.runtimeReady || !localAsrManager?.modelReady || localAsrManager?.serviceReachable)}
                  >启动服务</button>
                  <button
                    type="button"
                    onClick={() => runLocalAsrAction("stop")}
                    disabled={Boolean(localAsrAction || !localAsrManager?.serviceReachable || !localAsrManager?.managedService)}
                  >停止服务</button>
                </div>
                {localAsrError ? <p className="form-error">{localAsrError}</p> : null}
                {localAsrManager?.logTail ? (
                  <details>
                    <summary>查看安装和运行日志</summary>
                    <pre>{localAsrManager.logTail}</pre>
                  </details>
                ) : null}
              </section>
            </section>
          </div>

          <div className={`settings-pane${activeTab === "audio" ? " active" : ""}`} hidden={activeTab !== "audio"}>
            <section className="settings-card">
              <h3>音频处理</h3>
              <p>长录音会先切片，再逐段处理。这里保存导入任务的默认值。</p>
              <div className="pill-list" aria-label="支持的音视频格式">
                <span>MP3</span>
                <span>M4A</span>
                <span>WAV</span>
                <span>MP4</span>
                <span>MOV</span>
                <span>AAC</span>
                <span>FLAC</span>
                <span>OGG</span>
                <span>WebM</span>
              </div>
              <div className="settings-grid">
                <label className="settings-field">
                  <span>切片分钟数</span>
                  <input name="segmentMinutes" type="number" min="1" max="4" step="1" defaultValue={settings?.segmentMinutes ?? 4} />
                </label>
                <label className="settings-field">
                  <span>输出语言</span>
                  <select name="outputLanguage" defaultValue={settings?.outputLanguage || "zh-CN"}>
                    <option value="zh-CN">中文</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                  </select>
                </label>
              </div>
            </section>
          </div>

          <div className={`settings-pane${activeTab === "speakers" ? " active" : ""}`} hidden={activeTab !== "speakers"}>
            <section className="settings-card">
              <h3>说话人</h3>
              <p>本地说话人分离只做音色聚类，不识别真实姓名。</p>
              <div className="settings-grid">
                <label className="settings-field">
                  <span>说话人分离</span>
                  <select name="diarizationProvider" defaultValue={settings?.diarizationProvider || "none"}>
                    <option value="none">关闭</option>
                    <option value="pyannote-local">pyannote 本地</option>
                    <option value="nemo-local">NeMo 本地</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>说话人数</span>
                  <input name="speakerCount" type="number" min="0" max="12" step="1" defaultValue={settings?.speakerCount ?? 0} />
                </label>
                <label className="settings-field">
                  <span>分离模式</span>
                  <select name="diarizationMode" defaultValue={settings?.diarizationMode || "auto"}>
                    <option value="auto">自动</option>
                    <option value="fast">快速模式</option>
                    <option value="full">完整模式</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>运行设备</span>
                  <select name="diarizationDevice" defaultValue={settings?.diarizationDevice || "auto"}>
                    <option value="auto">自动</option>
                    <option value="mps">MPS</option>
                    <option value="cpu">CPU</option>
                    <option value="cuda">CUDA</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>超时分钟数</span>
                  <input
                    name="diarizationTimeoutMinutes"
                    type="number"
                    min="5"
                    max="120"
                    step="5"
                    defaultValue={settings?.diarizationTimeoutMinutes ?? 30}
                  />
                </label>
              </div>
              <section className="local-asr-manager" aria-label="本地 pyannote 管理">
                <div className="local-asr-manager-head">
                  <div>
                    <strong>pyannote 3.1 本地说话人识别</strong>
                    <p>{diarizationManager?.message || "正在读取说话人模型状态…"}</p>
                  </div>
                  <span className={`local-asr-status is-${diarizationManager?.status || "loading"}`}>
                    {localAsrStatusLabel(diarizationManager?.status)}
                  </span>
                </div>
                <progress max="100" value={diarizationManager?.progress || 0} />
                <div className="local-asr-meta">
                  <span>环境：{diarizationManager?.runtimeReady ? "已安装" : "未安装"}</span>
                  <span>模型：{diarizationManager?.modelsReady ? "已下载" : "未下载"}</span>
                  <span>来源：ModelScope</span>
                  <span>运行：仅本地目录</span>
                </div>
                <div className="local-asr-actions">
                  <button type="button" onClick={runDiarizationPrepare} disabled={Boolean(diarizationAction || diarizationManager?.busy)}>
                    {diarizationAction ? "正在开始…" : "安装环境并下载模型"}
                  </button>
                </div>
                {diarizationError ? <p className="form-error">{diarizationError}</p> : null}
                {diarizationManager?.logTail ? <details><summary>查看安装日志</summary><pre>{diarizationManager.logTail}</pre></details> : null}
              </section>
            </section>
          </div>

          <div className={`settings-pane${activeTab === "prompts" ? " active" : ""}`} hidden={activeTab !== "prompts"}>
            <section className="settings-card settings-card-prompts">
              <div className="settings-card-head">
                <div>
                  <h3>提示词</h3>
                  <p>多人对话整理和纪要生成都会保存本次实际使用的提示词。</p>
                </div>
              </div>
              <div className="settings-grid settings-grid-compact">
                <label className="settings-field span-2 settings-prompt-field">
                  <span>多人对话整理提示词</span>
                  <textarea
                    name="transcriptPolishPrompt"
                    defaultValue={settings?.transcriptPolishPrompt || settings?.defaultTranscriptPolishPrompt || ""}
                    spellCheck={false}
                  />
                </label>
                <label className="settings-field span-2 settings-prompt-field">
                  <span>纪要生成提示词</span>
                  <textarea
                    name="minutesPrompt"
                    defaultValue={settings?.minutesPrompt || settings?.defaultMinutesPrompt || ""}
                    spellCheck={false}
                  />
                </label>
              </div>
              <div className="prompt-variable-bar" aria-label="提示词变量">
                <span>{"{{meetingTitle}}"} 会议标题</span>
                <span>{"{{outputLanguage}}"} 输出语言</span>
                <span>{"{{targetsJson}}"} 目标发言</span>
                <span>{"{{contextBeforeJson}}"} 前文</span>
                <span>{"{{contextAfterJson}}"} 后文</span>
                <span>{"{{speakersJson}}"} 候选说话人</span>
                <span>{"{{segmentsJson}}"} 最终逐句稿</span>
              </div>
            </section>
          </div>

          <div className={`settings-pane${activeTab === "data" ? " active" : ""}`} hidden={activeTab !== "data"}>
            <section className="settings-card">
              <h3>本地数据</h3>
              <p>会议内容会写入文本仓库，方便直接查看、搜索、备份和迁移。</p>
              <div className="settings-grid">
                <label className="settings-field span-2">
                  <span>会议文本仓库位置</span>
                  <input name="repositoryRoot" type="text" defaultValue={settings?.repositoryRoot || "data/meetings"} />
                </label>
              </div>
              <div className="settings-check-grid">
                <label className="check-row">
                  <input name="keepIntermediateFiles" type="checkbox" defaultChecked={Boolean(settings?.keepIntermediateFiles)} />
                  <span>保留中间文件</span>
                </label>
                <label className="check-row">
                  <input name="autoWriteMarkdown" type="checkbox" defaultChecked={settings?.autoWriteMarkdown !== false} />
                  <span>自动写 Markdown</span>
                </label>
                <label className="check-row">
                  <input name="defaultExportFormats" type="checkbox" value="markdown" defaultChecked={exportFormats.includes("markdown")} />
                  <span>默认生成 Markdown</span>
                </label>
                <label className="check-row">
                  <input name="defaultExportFormats" type="checkbox" value="json" defaultChecked={exportFormats.includes("json")} />
                  <span>默认生成 JSON</span>
                </label>
              </div>
              <div className="storage-box">
                <strong>默认结构</strong>
                <code>meetings/&lt;meeting&gt;/transcript、minutes、logs</code>
              </div>
            </section>
          </div>

          <div className="settings-savebar">
            <span>{saveMessage || "设置会保存到本机配置文件"}</span>
            {onReloadSettings ? (
              <button className="outline-button" type="button" onClick={onReloadSettings}>
                重新读取
              </button>
            ) : null}
            <button className="import-button" type="submit" disabled={saving}>
              {saving ? "正在保存" : "保存设置"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}

function localAsrStatusLabel(status?: string) {
  const labels: Record<string, string> = {
    not_prepared: "未准备",
    installing: "安装中",
    downloading: "下载中",
    ready: "可启动",
    starting: "启动中",
    running: "运行中",
    stopped: "已停止",
    error: "失败",
    loading: "读取中"
  };
  return labels[status || "loading"] || status || "读取中";
}

function stringField(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function numberField(formData: FormData, name: string) {
  const value = Number(stringField(formData, name));
  return Number.isFinite(value) ? value : undefined;
}
