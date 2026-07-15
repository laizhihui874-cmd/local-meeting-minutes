import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { JobStage } from "../types";
import type { DiarizationStatus, JobError, JobLogEntry } from "./JobProgressPanel";
import { MinutesCards, type MinutesResult } from "./MinutesCards";
import { MeetingAssistant } from "./MeetingAssistant";
import {
  formatTimeRange,
  summarizeSpeakers,
  TranscriptTimeline,
  type SpeakerSummary,
  type TimeRange,
  type TranscriptFilter,
  type TranscriptSegment
} from "./TranscriptTimeline";

export interface OrganizeViewProps {
  jobId?: string;
  createdAt?: string;
  meetingTitle?: string;
  outputLanguage?: string;
  status?: string;
  phase?: string;
  progress?: number;
  logs?: JobLogEntry[];
  error?: JobError | string | null;
  diarizationStatus?: DiarizationStatus;
  transcriptOrganization?: {
    status?: string;
    batches?: number;
    completedBatches?: number;
    fallbackBatches?: number;
    pendingTurns?: number;
    removedDuplicateTurns?: number;
  };
  stages?: Record<string, JobStage>;
  metrics?: {
    firstSourceMs?: number;
    requests?: number;
    retries?: number;
    peakRssBytes?: number;
    jobDiskBytes?: number;
  };
  organizedTranscript?: {
    activeRevisionId?: string | null;
    revisions?: Array<{ revisionId: string; createdAt?: string; model?: string | null }>;
  };
  segments: TranscriptSegment[];
  minutes: MinutesResult | null;
  transcriptSearch?: string;
  focusedSegmentIndex?: number | null;
  focusedTimeRange?: TimeRange | null;
  pauseDisabled?: boolean;
  resumeDisabled?: boolean;
  onTranscriptSearchChange?: (value: string) => void;
  onCopyTranscript: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onRetryStage?: (stage: string) => void;
  onRevertOrganized?: (revisionId: string) => void;
  onJumpToSource: (timeRange: TimeRange) => void;
  onNotice?: (message: string) => void;
  onReviewSpeakerTurn?: (turnId: string, action: "assign" | "confirm" | "reset", speakerId?: string) => void;
  onSpeakerOperation?: (action: "merge" | "swap", firstSpeakerId: string, secondSpeakerId: string) => void;
}

export function OrganizeView({
  jobId,
  createdAt,
  meetingTitle,
  outputLanguage,
  status,
  phase,
  progress,
  logs,
  error,
  diarizationStatus,
  transcriptOrganization,
  stages,
  metrics,
  organizedTranscript,
  segments,
  minutes,
  transcriptSearch = "",
  focusedSegmentIndex,
  focusedTimeRange,
  pauseDisabled,
  resumeDisabled,
  onTranscriptSearchChange,
  onCopyTranscript,
  onPause,
  onResume,
  onRetryStage,
  onRevertOrganized,
  onJumpToSource,
  onNotice,
  onReviewSpeakerTurn,
  onSpeakerOperation
}: OrganizeViewProps) {
  const segmentCount = segments.length;
  const [transcriptWidth, setTranscriptWidth] = useState(470);
  const [paneDrag, setPaneDrag] = useState<{ startX: number; startWidth: number } | null>(null);
  const [transcriptMode, setTranscriptMode] = useState<"transcript" | "speakers">("transcript");
  const [transcriptVersion, setTranscriptVersion] = useState<"organized" | "source">("source");
  const [transcriptFilter, setTranscriptFilter] = useState<TranscriptFilter>("all");
  const [selectedSpeaker, setSelectedSpeaker] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [rightPanel, setRightPanel] = useState<"minutes" | "assistant">("minutes");
  const speakers = useMemo(() => summarizeSpeakers(segments), [segments]);
  const displayedSegments = useMemo(() => transcriptVersion === "source"
    ? segments.map((segment) => ({
        ...segment,
        speakerTurns: segment.sourceSpeakerTurns?.length ? segment.sourceSpeakerTurns : segment.speakerTurns
      }))
    : segments, [segments, transcriptVersion]);
  const audioDownloadUrl = jobId ? `/api/jobs/${encodeURIComponent(jobId)}/audio/download` : "";

  useEffect(() => {
    setTranscriptVersion("source");
  }, [jobId]);

  useEffect(() => {
    if (!paneDrag) return undefined;
    const currentDrag = paneDrag;

    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    function handlePointerMove(event: PointerEvent) {
      setTranscriptWidth(clampNumber(currentDrag.startWidth + event.clientX - currentDrag.startX, 400, 680));
    }

    function handlePointerUp() {
      setPaneDrag(null);
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);

    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [paneDrag]);

  return (
    <section
      className={`organize-view${paneDrag ? " is-resizing" : ""}`}
      aria-label="整理视图"
      style={{ gridTemplateColumns: `${transcriptWidth}px 8px minmax(0, 1fr)` }}
    >
      <section className="organize-left-pane" aria-labelledby="organize-transcript-title">
        <header className="transcript-board-header">
          <div>
            <div className="transcript-title-line">
              <h2 id="organize-transcript-title">{meetingTitle || "会议纪要"}</h2>
              {status ? (
                <span className={`transcript-status-pill is-${statusTone(status)}`}>
                  <span aria-hidden="true" />
                  {statusLabel(status)}
                </span>
              ) : null}
            </div>
            <div className="transcript-meeting-meta" aria-label="会议元信息">
              <span>{formatMeetingDate(createdAt)}</span>
              <span>{segmentCount} 个转写片段</span>
              <span>{outputLanguage || "默认语言"}</span>
            </div>
          </div>
          <button className="transcript-star-button" type="button" aria-label="收藏会议">☆</button>
        </header>

        <div className="transcript-tool-row">
          <div className="transcript-tabs" role="tablist" aria-label="转写视图">
            <button
              className={transcriptMode === "transcript" ? "is-active" : ""}
              type="button"
              role="tab"
              aria-selected={transcriptMode === "transcript"}
              onClick={() => setTranscriptMode("transcript")}
            >
              转写内容
            </button>
            <button
              className={transcriptMode === "speakers" ? "is-active" : ""}
              type="button"
              role="tab"
              aria-selected={transcriptMode === "speakers"}
              onClick={() => setTranscriptMode("speakers")}
            >
              说话人
            </button>
          </div>

          <div className="transcript-version-toggle" role="group" aria-label="转写版本">
            <button
              type="button"
              className={transcriptVersion === "organized" ? "is-active" : ""}
              onClick={() => setTranscriptVersion("organized")}
            >
              整理稿
            </button>
            <button
              type="button"
              className={transcriptVersion === "source" ? "is-active" : ""}
              onClick={() => setTranscriptVersion("source")}
            >
              原始转写
            </button>
          </div>

          {transcriptVersion === "organized" && (organizedTranscript?.revisions?.length || 0) > 1 ? (
            <label className="transcript-revision-select">
              <span>版本</span>
              <select
                value={organizedTranscript?.activeRevisionId || ""}
                onChange={(event) => event.currentTarget.value && onRevertOrganized?.(event.currentTarget.value)}
              >
                {organizedTranscript?.revisions?.slice().reverse().map((revision) => (
                  <option value={revision.revisionId} key={revision.revisionId}>
                    {formatRevisionLabel(revision.createdAt, revision.model)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <label className="transcript-search" aria-label="搜索转写内容">
            <span aria-hidden="true" />
            <input
              value={transcriptSearch}
              onChange={(event) => onTranscriptSearchChange?.(event.currentTarget.value)}
              placeholder="搜索转写内容..."
            />
          </label>

          <div className="transcript-menu-wrap">
            <button
              className={`transcript-filter-button${transcriptFilter !== "all" || selectedSpeaker ? " is-active" : ""}`}
              type="button"
              aria-label="筛选转写"
              aria-expanded={filterOpen}
              onClick={() => {
                setFilterOpen((open) => !open);
                setMoreOpen(false);
              }}
            >
              筛选
            </button>
            {filterOpen ? (
              <div className="transcript-menu" role="menu">
                <button type="button" role="menuitem" className={transcriptFilter === "all" && !selectedSpeaker ? "is-selected" : ""} onClick={() => applyFilter("all")}>全部转写</button>
                <button type="button" role="menuitem" className={transcriptFilter === "unresolved" ? "is-selected" : ""} onClick={() => applyFilter("unresolved")}>只看待确认</button>
                <button type="button" role="menuitem" className={transcriptFilter === "overlap" ? "is-selected" : ""} onClick={() => applyFilter("overlap")}>只看重叠说话</button>
                <button type="button" role="menuitem" className={transcriptFilter === "focused" ? "is-selected" : ""} onClick={() => applyFilter("focused")}>只看当前引用</button>
              </div>
            ) : null}
          </div>
          <div className="transcript-menu-wrap">
            <button
              className="transcript-more-button"
              type="button"
              aria-label="更多转写操作"
              aria-expanded={moreOpen}
              onClick={() => {
                setMoreOpen((open) => !open);
                setFilterOpen(false);
              }}
            >
              更多
            </button>
            {moreOpen ? (
              <div className="transcript-menu transcript-menu--right" role="menu">
                <button type="button" role="menuitem" onClick={handleCopyTranscript}>复制全部转写</button>
                <a role="menuitem" href={audioDownloadUrl || undefined} aria-disabled={!audioDownloadUrl} onClick={(event) => !audioDownloadUrl && event.preventDefault()}>下载源音频</a>
                {jobId ? <a role="menuitem" href={`/api/jobs/${encodeURIComponent(jobId)}/files/transcript`}>下载转写稿</a> : null}
                {jobId ? <a role="menuitem" href={`/api/jobs/${encodeURIComponent(jobId)}/files/sourceTranscript`}>下载原始转写</a> : null}
                <button type="button" role="menuitem" onClick={clearTranscriptTools}>清空搜索和筛选</button>
              </div>
            ) : null}
          </div>
        </div>

        <div className="timeline-wrap">
          {transcriptMode === "speakers" ? (
            <SpeakerOverview
              speakers={speakers}
              selectedSpeaker={selectedSpeaker}
              onSelectSpeaker={(speaker) => {
                setSelectedSpeaker(speaker.name);
                setTranscriptMode("transcript");
                setTranscriptFilter("all");
                setFilterOpen(false);
              }}
              onClear={() => setSelectedSpeaker(null)}
              onSpeakerOperation={onSpeakerOperation}
            />
          ) : (
            <TranscriptTimeline
              segments={displayedSegments}
              transcriptSearch={transcriptSearch}
              filter={transcriptFilter}
              selectedSpeaker={selectedSpeaker}
              focusedSegmentIndex={focusedSegmentIndex}
              focusedTimeRange={focusedTimeRange}
              editable={transcriptVersion === "organized"}
              onReviewSpeakerTurn={onReviewSpeakerTurn}
            />
          )}
        </div>

        <TranscriptAudioBar
          jobId={jobId}
          segments={segments}
          focusedTimeRange={focusedTimeRange}
          onCopyTranscript={handleCopyTranscript}
          onNotice={onNotice}
        />

        <details className="transcript-status-summary">
          <summary>处理状态：{statusLabel(status)} · {Math.round(Number(progress) || 0)}%</summary>
          <div>
            <span>{phase ? `阶段：${phase}` : "阶段：等待"}</span>
            <span>{diarizationStatus?.enabled ? "说话人标注已开启" : "说话人标注未开启"}</span>
            {transcriptOrganization?.status ? (
              <span>
                对话整理：{organizationStatusLabel(transcriptOrganization.status)}，
                {transcriptOrganization.completedBatches || 0}/{transcriptOrganization.batches || 0} 批，
                待确认 {transcriptOrganization.pendingTurns || 0}，
                回退 {transcriptOrganization.fallbackBatches || 0}
              </span>
            ) : null}
            {error ? <span className="is-error">处理提示：{typeof error === "string" ? error : error.message}</span> : null}
            {metrics ? (
              <span>
                {metrics.firstSourceMs ? `首段 ${formatMetricDuration(metrics.firstSourceMs)} · ` : ""}
                请求 {metrics.requests || 0} 次
                {metrics.retries ? ` · 重试 ${metrics.retries} 次` : ""}
                {metrics.peakRssBytes ? ` · 内存峰值 ${formatBytes(metrics.peakRssBytes)}` : ""}
                {metrics.jobDiskBytes ? ` · 任务文件 ${formatBytes(metrics.jobDiskBytes)}` : ""}
              </span>
            ) : null}
            {logs?.slice(-2).map((entry, index) => entry.message ? <span key={index}>{entry.message}</span> : null)}
            {stages ? (
              <div className="stage-progress-list" aria-label="处理阶段">
                {Object.entries(stages).map(([name, stage]) => (
                  <div className={`stage-progress-row is-${stage.status}`} key={name}>
                    <strong>{stageName(name)}</strong>
                    <span>{stageStatus(stage.status)}</span>
                    <span>{stageProgress(stage)}</span>
                    <span>{stageTime(stage)}</span>
                    {stage.status === "failed" && onRetryStage ? (
                      <button type="button" onClick={() => onRetryStage(name)}>重试</button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
            <button type="button" onClick={onPause} disabled={pauseDisabled}>暂停</button>
            <button type="button" onClick={onResume} disabled={resumeDisabled}>继续</button>
          </div>
        </details>
      </section>

      <div
        className="pane-resizer"
        role="separator"
        aria-label="调整转写和纪要宽度"
        aria-orientation="vertical"
        aria-valuemin={400}
        aria-valuemax={680}
        aria-valuenow={transcriptWidth}
        tabIndex={0}
        onPointerDown={(event) => {
          event.preventDefault();
          setPaneDrag({ startX: event.clientX, startWidth: transcriptWidth });
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
              setTranscriptWidth((width) => clampNumber(width - 20, 400, 680));
          }
          if (event.key === "ArrowRight") {
            event.preventDefault();
              setTranscriptWidth((width) => clampNumber(width + 20, 400, 680));
          }
        }}
      />

      <aside className="organize-right-pane" aria-label="会议内容面板">
        <div className="right-pane-tabs"><button type="button" className={rightPanel === "minutes" ? "is-active" : ""} onClick={() => setRightPanel("minutes")}>纪要</button><button type="button" className={rightPanel === "assistant" ? "is-active" : ""} onClick={() => setRightPanel("assistant")}>AI 助手</button></div>
        {rightPanel === "assistant" && jobId ? <MeetingAssistant jobId={jobId} focusedTimeRange={focusedTimeRange} onJumpToSource={onJumpToSource} onNotice={onNotice} /> : <MinutesCards minutes={minutes} meetingTitle={meetingTitle} onJumpToSource={onJumpToSource} />}
      </aside>
    </section>
  );

  function applyFilter(nextFilter: TranscriptFilter) {
    setTranscriptFilter(nextFilter);
    if (nextFilter !== "all") {
      setSelectedSpeaker(null);
    }
    setFilterOpen(false);
  }

  function clearTranscriptTools() {
    setTranscriptFilter("all");
    setSelectedSpeaker(null);
    onTranscriptSearchChange?.("");
    setMoreOpen(false);
  }

  function handleCopyTranscript() {
    onCopyTranscript();
    setMoreOpen(false);
  }
}

function stageName(name: string) {
  return ({
    audioPreparation: "音频准备",
    transcription: "转写",
    diarization: "说话人",
    alignment: "时间对齐",
    organization: "整理稿",
    minutes: "纪要",
    export: "导出"
  } as Record<string, string>)[name] || name;
}

function formatMetricDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.round(Number(milliseconds || 0) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function formatBytes(bytes: number) {
  const value = Math.max(0, Number(bytes || 0));
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatRevisionLabel(createdAt?: string, model?: string | null) {
  const date = createdAt ? new Date(createdAt) : null;
  const time = date && !Number.isNaN(date.getTime())
    ? date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "历史版本";
  return model ? `${time} · ${model}` : time;
}

function stageStatus(status?: string) {
  return ({
    pending: "等待",
    running: "处理中",
    done: "完成",
    partial: "部分完成",
    failed: "失败",
    skipped: "跳过",
    disabled: "未启用"
  } as Record<string, string>)[status || ""] || status || "等待";
}

function stageProgress(stage: JobStage) {
  const processed = Number(stage.processed || 0);
  const total = Number(stage.total || 0);
  return total > 0 ? `${processed}/${total}` : stage.message || "";
}

function stageTime(stage: JobStage) {
  const elapsedMs = stage.status === "running" && stage.startedAt
    ? Date.now() - new Date(stage.startedAt).getTime()
    : Number(stage.elapsedMs || 0);
  const processed = Number(stage.processed || 0);
  const total = Number(stage.total || 0);
  const remainingMs = processed > 0 && total > processed ? (elapsedMs / processed) * (total - processed) : 0;
  const elapsed = formatStageDuration(elapsedMs);
  return remainingMs > 0 ? `${elapsed}，约剩 ${formatStageDuration(remainingMs)}` : elapsed;
}

function formatStageDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function TranscriptAudioBar({
  jobId,
  segments,
  focusedTimeRange,
  onCopyTranscript,
  onNotice
}: {
  jobId?: string;
  segments: TranscriptSegment[];
  focusedTimeRange?: TimeRange | null;
  onCopyTranscript: () => void;
  onNotice?: (message: string) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const estimatedDuration = useMemo(() => transcriptDuration(segments), [segments]);
  const [duration, setDuration] = useState(estimatedDuration);
  const [current, setCurrent] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const audioSrc = jobId ? `/api/jobs/${encodeURIComponent(jobId)}/audio` : undefined;
  const displayDuration = duration || estimatedDuration;

  useEffect(() => {
    setDuration((currentDuration) => currentDuration || estimatedDuration);
  }, [estimatedDuration]);

  useEffect(() => {
    setDuration(estimatedDuration);
    setCurrent(0);
    setPlaying(false);

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
  }, [audioSrc]);

  return (
    <div className="transcript-player" aria-label="转写音频播放条">
      {audioSrc ? (
        <audio
          ref={audioRef}
          src={audioSrc}
          preload="metadata"
          onLoadedMetadata={(event) => setDuration(event.currentTarget.duration || estimatedDuration)}
          onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => onNotice?.("源音频暂时无法播放，可以用下载源音频确认文件。")}
        />
      ) : null}
      <button className="player-play-button" type="button" aria-label={playing ? "暂停" : "播放"} onClick={togglePlay}>
        {playing ? "Ⅱ" : "▶"}
      </button>
      <div className="player-main">
        <div className="player-meta">
          <strong>{formatPlayerTime(current)} / {formatPlayerTime(displayDuration || 0)}</strong>
          <button type="button" onClick={cyclePlaybackRate}>{playbackRate.toFixed(1)}×</button>
        </div>
        <button className="waveform" type="button" aria-label="跳转音频位置" onClick={seekByWaveform}>
          {Array.from({ length: 54 }, (_, index) => (
            <span
              key={index}
              className={waveformClass(index, current, displayDuration)}
              style={{ height: `${8 + ((index * 7) % 18)}px` }}
            />
          ))}
        </button>
      </div>
      <div className="player-actions">
        <button type="button" aria-label="跳到当前引用" title="跳到当前引用" onClick={seekToFocusedTime}>
          <PlayerActionIcon kind="locate" />
        </button>
        {jobId ? (
          <a className="player-download-button" aria-label="下载源音频" title="下载源音频" href={`/api/jobs/${encodeURIComponent(jobId)}/audio/download`}>
            <PlayerActionIcon kind="download" />
          </a>
        ) : (
          <button type="button" aria-label="下载源音频" title="下载源音频" disabled>
            <PlayerActionIcon kind="download" />
          </button>
        )}
        <button type="button" aria-label="复制转写" title="复制转写" onClick={onCopyTranscript}>
          <PlayerActionIcon kind="copy" />
        </button>
      </div>
    </div>
  );

  async function togglePlay() {
    const audio = audioRef.current;
    if (!audio) {
      onNotice?.("当前任务还没有可播放的源音频。");
      return;
    }

    try {
      if (audio.paused) {
        await audio.play();
      } else {
        audio.pause();
      }
    } catch {
      onNotice?.("浏览器没有开始播放源音频，请检查音频文件是否可用。");
    }
  }

  function cyclePlaybackRate() {
    const rates = [1, 1.25, 1.5, 2];
    const currentIndex = rates.indexOf(playbackRate);
    const nextRate = rates[(currentIndex + 1) % rates.length];
    setPlaybackRate(nextRate);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextRate;
    }
  }

  function seekByWaveform(event: MouseEvent<HTMLButtonElement>) {
    const audio = audioRef.current;
    if (!audio || !displayDuration) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = clampNumber((event.clientX - rect.left) / rect.width, 0, 1);
    audio.currentTime = ratio * displayDuration;
    setCurrent(audio.currentTime);
  }

  function seekToFocusedTime() {
    const audio = audioRef.current;
    if (!audio) {
      onNotice?.("当前任务还没有可播放的源音频。");
      return;
    }
    const seconds = startSeconds(focusedTimeRange) ?? firstSegmentStart(segments) ?? 0;
    audio.currentTime = clampNumber(seconds, 0, displayDuration || seconds);
    setCurrent(audio.currentTime);
    onNotice?.("已跳到当前引用附近。");
  }
}

function PlayerActionIcon({ kind }: { kind: "locate" | "download" | "copy" }) {
  if (kind === "locate") {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <path d="M10 3v2.2M10 14.8V17M3 10h2.2M14.8 10H17" />
        <circle cx="10" cy="10" r="4.4" />
        <circle cx="10" cy="10" r="1.2" />
      </svg>
    );
  }

  if (kind === "download") {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <path d="M10 3v8.2" />
        <path d="M6.8 8.4 10 11.6l3.2-3.2" />
        <path d="M4.4 14.4v1.4c0 .7.5 1.2 1.2 1.2h8.8c.7 0 1.2-.5 1.2-1.2v-1.4" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <rect x="7" y="5" width="8" height="10" rx="1.4" />
      <path d="M5 13.2V4.6C5 3.7 5.7 3 6.6 3h6.2" />
    </svg>
  );
}

function waveformClass(index: number, current: number, duration: number) {
  if (!duration) return "";
  const ratio = index / 53;
  const currentRatio = current / duration;
  if (Math.abs(ratio - currentRatio) < 0.015) return "is-playhead";
  if (ratio < currentRatio) return "is-played";
  if (index === 28) return "is-marker";
  return "";
}

function startSeconds(timeRange?: TimeRange | null) {
  if (!timeRange) return null;
  if (typeof timeRange === "object" && Number.isFinite(Number(timeRange.start))) {
    return Number(timeRange.start);
  }
  const label = formatTimeRange(timeRange);
  const start = label.split("-")[0]?.trim();
  const parsed = parseClock(start || "");
  return Number.isFinite(parsed) ? parsed : null;
}

function firstSegmentStart(segments: TranscriptSegment[]) {
  for (const segment of segments) {
    const parsed = startSeconds(segment.timeRange);
    if (parsed !== null) return parsed;
  }
  return null;
}

function SpeakerOverview({
  speakers,
  selectedSpeaker,
  onSelectSpeaker,
  onClear,
  onSpeakerOperation
}: {
  speakers: SpeakerSummary[];
  selectedSpeaker: string | null;
  onSelectSpeaker: (speaker: SpeakerSummary) => void;
  onClear: () => void;
  onSpeakerOperation?: (action: "merge" | "swap", firstSpeakerId: string, secondSpeakerId: string) => void;
}) {
  const available = speakers.filter((speaker) => speaker.id);
  const [firstSpeakerId, setFirstSpeakerId] = useState(available[0]?.id || "");
  const [secondSpeakerId, setSecondSpeakerId] = useState(available[1]?.id || "");
  if (!speakers.length) {
    return <p className="timeline-empty">还没有识别到说话人。</p>;
  }

  return (
    <div className="speaker-overview" aria-label="说话人列表">
      <div className="speaker-overview-head">
        <strong>{speakers.length} 位说话人</strong>
        {selectedSpeaker ? <button type="button" onClick={onClear}>清除筛选</button> : null}
      </div>
      {available.length > 1 && onSpeakerOperation ? (
        <div className="speaker-operation-row">
          <select value={firstSpeakerId} onChange={(event) => setFirstSpeakerId(event.currentTarget.value)}>
            {available.map((speaker) => <option value={speaker.id} key={speaker.id}>{speaker.name}</option>)}
          </select>
          <select value={secondSpeakerId} onChange={(event) => setSecondSpeakerId(event.currentTarget.value)}>
            {available.map((speaker) => <option value={speaker.id} key={speaker.id}>{speaker.name}</option>)}
          </select>
          <button type="button" disabled={!firstSpeakerId || !secondSpeakerId || firstSpeakerId === secondSpeakerId} onClick={() => onSpeakerOperation("merge", firstSpeakerId, secondSpeakerId)}>合并</button>
          <button type="button" disabled={!firstSpeakerId || !secondSpeakerId || firstSpeakerId === secondSpeakerId} onClick={() => onSpeakerOperation("swap", firstSpeakerId, secondSpeakerId)}>互换</button>
        </div>
      ) : null}
      {speakers.map((speaker) => (
        <button
          type="button"
          key={speaker.name}
          className={`speaker-overview-item${selectedSpeaker === speaker.name ? " is-selected" : ""}`}
          onClick={() => onSelectSpeaker(speaker)}
        >
          <span className="speaker-overview-avatar" aria-hidden="true">{speaker.name.slice(-1)}</span>
          <span>
            <strong>{speaker.name}</strong>
            <small>{speaker.turns} 段 · {formatPlayerTime(speaker.seconds)}</small>
          </span>
          {speaker.unresolved ? <em>{speaker.unresolved} 个待确认</em> : null}
        </button>
      ))}
    </div>
  );
}

function transcriptDuration(segments: TranscriptSegment[]) {
  const ends = segments.flatMap((segment) => [
    parseTimeRangeEnd(segment.timeRange),
    ...(segment.speakerTurns || []).map((turn) => Number(turn.end) || 0)
  ]);
  return Math.max(0, ...ends.filter(Number.isFinite));
}

function parseTimeRangeEnd(timeRange?: TimeRange) {
  if (!timeRange) return 0;
  if (typeof timeRange === "object") return Number(timeRange.end) || 0;
  const label = formatTimeRange(timeRange);
  const end = label.split("-").pop()?.trim();
  return parseClock(end || "");
}

function parseClock(value: string) {
  const parts = value.split(":").map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function formatPlayerTime(seconds: number) {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function formatMeetingDate(value?: string) {
  if (!value) return "时间未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function statusLabel(status?: string) {
  const labels: Record<string, string> = {
    queued: "排队中",
    running: "处理中",
    pausing: "暂停中",
    paused: "已暂停",
    waiting_diarization: "等待说话人",
    done: "已完成",
    failed: "失败"
  };
  return labels[status || ""] || status || "等待中";
}

function statusTone(status?: string) {
  if (status === "done") return "done";
  if (status === "failed") return "failed";
  if (status === "paused" || status === "pausing") return "paused";
  return "active";
}

function organizationStatusLabel(status?: string) {
  const labels: Record<string, string> = {
    pending: "等待",
    running: "处理中",
    done: "完成",
    partial: "部分使用原文",
    skipped: "无内容"
  };
  return labels[status || ""] || status || "等待";
}

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
