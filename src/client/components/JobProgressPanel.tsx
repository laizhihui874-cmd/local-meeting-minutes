export interface JobLogEntry {
  message?: string;
  at?: string;
  time?: string;
  createdAt?: string;
}

export interface JobError {
  message?: string;
  details?: string;
}

export interface DiarizationStatus {
  enabled?: boolean;
  status?: string;
  phase?: string;
  device?: string | null;
  provider?: string;
  message?: string;
  error?: JobError | null;
  elapsedSeconds?: number;
  heartbeatAt?: string;
  logPath?: string;
  progress?: {
    percent?: number;
    message?: string;
  };
}

export interface JobProgressPanelProps {
  status?: string;
  phase?: string;
  progress?: number;
  logs?: JobLogEntry[];
  error?: JobError | string | null;
  diarizationStatus?: DiarizationStatus;
  pauseDisabled?: boolean;
  resumeDisabled?: boolean;
  onPause?: () => void;
  onResume?: () => void;
}

export function JobProgressPanel({
  status,
  phase,
  progress = 0,
  logs = [],
  error,
  diarizationStatus,
  pauseDisabled,
  resumeDisabled,
  onPause,
  onResume
}: JobProgressPanelProps) {
  const normalizedProgress = clamp(progress);
  const recentLogs = logs.slice(-4).reverse().filter((entry) => entry.message?.trim());
  const isPauseDisabled = pauseDisabled ?? !["queued", "running"].includes(status || "");
  const isResumeDisabled = resumeDisabled ?? !["paused", "pausing"].includes(status || "");
  const errorMessage = errorText(error);

  return (
    <section className="job-progress-panel" aria-label="任务处理状态">
      <div className="job-progress-header">
        <div>
          <p className="pane-kicker">处理状态</p>
          <h3>{statusText(status)}</h3>
        </div>
        <div className="job-progress-actions">
          <button type="button" onClick={onPause} disabled={isPauseDisabled}>暂停</button>
          <button type="button" onClick={onResume} disabled={isResumeDisabled}>继续</button>
        </div>
      </div>

      <div className="job-progress-track" aria-label={`任务进度 ${normalizedProgress}%`}>
        <span style={{ width: `${normalizedProgress}%` }} />
      </div>

      <div className="job-progress-meta">
        <span>{normalizedProgress}%</span>
        <span>{phase ? phaseLabel(phase) : "等待开始"}</span>
        <span>{diarizationStatus?.enabled ? `说话人：${statusText(diarizationStatus.status)}` : "说话人：未开启"}</span>
      </div>

      <DiarizationBlock status={diarizationStatus} />
      {errorMessage ? <p className="job-progress-error">失败原因：{errorMessage}</p> : null}

      {(recentLogs.length || diarizationStatus?.logPath) ? (
        <details className="job-advanced-details">
          <summary>高级信息</summary>
          {recentLogs.length ? (
            <ol>
              {recentLogs.map((entry, index) => (
                <li key={`${entry.at || entry.time || entry.createdAt || "log"}-${index}`}>
                  {logTime(entry) ? <time>{logTime(entry)}</time> : null}
                  <span>{entry.message}</span>
                </li>
              ))}
            </ol>
          ) : null}
          {diarizationStatus?.logPath ? <code>{diarizationStatus.logPath}</code> : null}
        </details>
      ) : null}
    </section>
  );
}

function DiarizationBlock({ status }: { status?: DiarizationStatus }) {
  if (!status?.enabled) {
    return null;
  }

  const message = diarizationMessage(status);

  return (
    <div className="diarization-status-strip">
      <span>{message}</span>
      <span>{status.device ? deviceLabel(status.device) : "自动设备"}</span>
      <span>{formatDuration(status.elapsedSeconds || 0)}</span>
    </div>
  );
}

function clamp(value: number) {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
}

function statusText(status?: string) {
  const texts: Record<string, string> = {
    queued: "排队中",
    pending: "等待中",
    running: "处理中",
    writing: "写入中",
    timeout: "已停止",
    disabled: "未开启",
    pausing: "暂停中",
    paused: "已暂停",
    done: "完成",
    failed: "失败"
  };

  return texts[status || ""] || status || "等待中";
}

function phaseLabel(phase?: string) {
  const labels: Record<string, string> = {
    splitting: "切分音频",
    transcribing: "转写",
    punctuating: "断句和补标点",
    organizing_dialogue: "整理多人对话",
    waiting_diarization: "等待说话人标签",
    summarizing: "生成纪要",
    finalizing: "收尾",
    disabled: "未开启",
    loading_model: "加载模型",
    diarizing: "分析说话人",
    writing: "写入结果",
    done: "完成"
  };

  return labels[phase || ""] || phase || "等待中";
}

function deviceLabel(device?: string) {
  const labels: Record<string, string> = {
    auto: "自动",
    cpu: "CPU",
    mps: "Apple GPU",
    cuda: "CUDA"
  };

  return labels[device || ""] || device || "未知设备";
}

function diarizationMessage(status: DiarizationStatus) {
  if (status.status === "done") return status.message || "说话人标注完成";
  if (status.status === "failed") return status.error?.message || status.message || "说话人标注失败，纪要仍可使用";
  if (status.status === "timeout") return status.message || "说话人标注已超时停止";
  if (status.message) return status.message;
  if (status.progress?.message) return status.progress.message;
  return "正在分析说话人";
}

function formatDuration(seconds: number) {
  const total = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}分${String(rest).padStart(2, "0")}秒`;
}

function formatClock(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function logTime(entry: JobLogEntry) {
  const value = entry.at || entry.time || entry.createdAt;
  return value ? formatClock(value) : "";
}

function errorText(error?: JobError | string | null) {
  if (!error) return "";
  if (typeof error === "string") return error;
  return [error.message, error.details].filter(Boolean).join("：");
}
