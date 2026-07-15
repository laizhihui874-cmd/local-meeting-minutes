import { useMemo } from "react";

export type TimeRange = string | {
  start?: number;
  end?: number;
  label?: string;
};

export interface SpeakerTurn {
  turnId?: string;
  start?: number;
  end?: number;
  speaker?: string;
  label?: string;
  text?: string;
  estimated?: boolean;
  confidence?: number;
  score?: number;
  source?: string;
  unresolved?: boolean;
  overlap?: boolean;
  sourceText?: string;
  sourceParts?: Array<{ turnId: string; sourceText: string }>;
  sourceRefs?: Array<{ turnId: string; sourceText: string }>;
  unlinked?: boolean;
  sourceSpeakers?: Array<{ turnId?: string; speaker?: string | null; label?: string }>;
  organizedSpeaker?: string | null;
  organizedLabel?: string;
  manualSpeaker?: string | null;
  reviewStatus?: string;
  originalReviewStatus?: string;
  organizationStatus?: string;
  organizationReason?: string;
  organizationError?: string;
  organizationConfidence?: string;
  organizationRemovedText?: string[];
  organizationEditRatio?: number;
  organizationChangeType?: "punctuation" | "cleanup" | "substantive" | string;
  speakerSource?: string;
}

export interface TranscriptSegment {
  index?: number;
  status?: string;
  timeRange?: TimeRange;
  summary?: string;
  transcript?: string;
  error?: string;
  speakerTurns?: SpeakerTurn[];
  sourceSpeakerTurns?: SpeakerTurn[];
  removedSpeakerTurns?: SpeakerTurn[];
}

export type TranscriptFilter = "all" | "unresolved" | "overlap" | "focused";

export interface SpeakerSummary {
  id: string;
  name: string;
  turns: number;
  seconds: number;
  unresolved: number;
  overlap: number;
}

export interface TranscriptTimelineProps {
  segments: TranscriptSegment[];
  transcriptSearch?: string;
  filter?: TranscriptFilter;
  selectedSpeaker?: string | null;
  focusedSegmentIndex?: number | null;
  focusedTimeRange?: TimeRange | null;
  editable?: boolean;
  onReviewSpeakerTurn?: (turnId: string, action: "assign" | "confirm" | "reset", speakerId?: string) => void;
}

type TimelineRow = {
  segment: TranscriptSegment;
  segmentIndex: number;
  rowIndex: number;
  turn?: SpeakerTurn;
  text: string;
  timeLabel: string;
  status?: string;
};

export function TranscriptTimeline({
  segments,
  transcriptSearch = "",
  filter = "all",
  selectedSpeaker,
  focusedSegmentIndex,
  focusedTimeRange,
  editable = true,
  onReviewSpeakerTurn
}: TranscriptTimelineProps) {
  const query = transcriptSearch.trim().toLowerCase();
  const focusedTimeLabel = formatTimeRange(focusedTimeRange || undefined);
  const rows = useMemo(() => buildTimelineRows(segments), [segments]);
  const speakerOptions = useMemo(() => collectSpeakerOptions(segments), [segments]);
  const visibleRows = useMemo(() => rows
    .filter((row) => query ? rowMatchesQuery(row, query) : true)
    .filter((row) => rowMatchesFilter(row, filter, focusedSegmentIndex, focusedTimeLabel))
    .filter((row) => selectedSpeaker ? rowSpeakerName(row) === selectedSpeaker : true), [
    focusedSegmentIndex,
    focusedTimeLabel,
    filter,
    query,
    rows,
    selectedSpeaker
  ]);

  if (!segments.length) {
    return <p className="timeline-empty">任务创建后会在这里显示转写内容。</p>;
  }

  if (!visibleRows.length) {
    return <p className="timeline-empty">没有匹配的转写内容。</p>;
  }

  return (
    <div className="transcript-timeline" aria-label="转写时间线">
      {visibleRows.map((row) => (
        <article
          id={row.rowIndex === 0 ? `transcript-segment-${row.segment.index ?? row.segmentIndex}` : undefined}
          key={row.turn?.turnId || `${row.segment.index ?? row.segmentIndex}-${row.rowIndex}-${row.timeLabel}`}
          className={`transcript-segment${isFocusedRow(row, focusedSegmentIndex, focusedTimeLabel) ? " is-focused" : ""}`}
        >
          <TranscriptRowContent
            row={row}
            query={query}
            editable={editable}
            speakerOptions={speakerOptions}
            onReviewSpeakerTurn={onReviewSpeakerTurn}
          />
        </article>
      ))}
    </div>
  );
}

function buildTimelineRows(segments: TranscriptSegment[]): TimelineRow[] {
  return segments.flatMap((segment, segmentIndex) => {
    const turns = (segment.speakerTurns || []).filter((turn) => turn.text?.trim());
    if (turns.length) {
      return turns.map((turn, rowIndex) => ({
        segment,
        segmentIndex,
        rowIndex,
        turn,
        text: turn.text || "",
        timeLabel: formatTurnRange(turn) || formatTimeRange(segment.timeRange),
        status: segment.status
      }));
    }

    return [{
      segment,
      segmentIndex,
      rowIndex: 0,
      text: segment.transcript || segment.summary || segment.error || "",
      timeLabel: formatTimeRange(segment.timeRange),
      status: segment.status
    }];
  });
}

function isFocusedRow(row: TimelineRow, focusedSegmentIndex?: number | null, focusedTimeLabel?: string) {
  if (focusedSegmentIndex !== undefined && focusedSegmentIndex !== null && row.segment.index === focusedSegmentIndex) {
    return true;
  }

  return Boolean(focusedTimeLabel && (row.timeLabel === focusedTimeLabel || formatTimeRange(row.segment.timeRange) === focusedTimeLabel));
}

function TranscriptRowContent({
  row,
  query,
  editable,
  speakerOptions,
  onReviewSpeakerTurn
}: {
  row: TimelineRow;
  query: string;
  editable: boolean;
  speakerOptions: Array<{ id: string; label: string }>;
  onReviewSpeakerTurn?: TranscriptTimelineProps["onReviewSpeakerTurn"];
}) {
  const turn = row.turn;
  const name = rowSpeakerName(row);

  return (
    <div className="speaker-turn">
      <SpeakerAvatar name={name} />
      <div className="speaker-turn-main">
        <div className="speaker-turn-header">
          <strong>{name}</strong>
          <time className="speaker-turn-time-inline">{row.timeLabel || "时间未明确"}</time>
          {turn ? <span className="speaker-role-pill">{speakerRole(turn)}</span> : null}
          {turn?.organizationStatus === "accepted" ? <span className="speaker-role-pill">整理稿</span> : null}
          {turn?.unlinked ? <span className="speaker-confidence-pill is-warning">无原始引用</span> : null}
          {turn?.organizationStatus === "fallback" ? <span className="speaker-confidence-pill is-warning">已回退原文</span> : null}
          {turn ? <span className={`speaker-confidence-pill ${speakerStateClass(turn)}`}>{speakerStateText(turn)}</span> : <span className="speaker-confidence-pill is-muted">{statusText(row.status)}</span>}
        </div>
        {row.text.trim() ? (
          <p>
            <HighlightedText text={row.text} query={query} />
          </p>
        ) : (
          <p className="muted-text">等待转写内容。</p>
        )}
        {turn?.sourceText ? (
          <details className="transcript-source-compare">
            <summary>查看整理前后差异</summary>
            <div>
              <strong>原始标签</strong>
              <span>{sourceSpeakerLabels(turn)}</span>
            </div>
            <div>
              <strong>原始转写</strong>
              <p>{turn.sourceText}</p>
            </div>
            <div>
              <strong>整理稿</strong>
              <p>{turn.text}</p>
            </div>
            {turn.organizationError ? <span className="is-error">回退原因：{turn.organizationError}</span> : null}
            {turn.organizationRemovedText?.length ? <span>整理时删除：{turn.organizationRemovedText.join("、")}</span> : null}
            {turn.organizationChangeType === "substantive" ? <span>整理稿与原始转写不同</span> : null}
          </details>
        ) : null}
        {editable && turn?.turnId && onReviewSpeakerTurn && speakerOptions.length ? (
          <div className="speaker-review-row">
            <label>
              <span>说话人</span>
              <select
                aria-label={`修改 ${turn.label || turn.speaker || "当前行"} 的说话人`}
                value={turn.speaker || ""}
                onChange={(event) => event.currentTarget.value && onReviewSpeakerTurn(turn.turnId!, "assign", event.currentTarget.value)}
              >
                <option value="">说话人未定</option>
                {speakerOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
            {turn.reviewStatus === "pending" ? (
              <button type="button" onClick={() => onReviewSpeakerTurn(turn.turnId!, "confirm")}>确认当前标签</button>
            ) : null}
            {(turn.manualSpeaker || turn.reviewStatus === "confirmed") ? (
              <button type="button" onClick={() => onReviewSpeakerTurn(turn.turnId!, "reset")}>重置</button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function SpeakerAvatar({ name }: { name: string }) {
  return (
    <span className={`speaker-avatar ${avatarClass(name)}`} aria-hidden="true">
      {speakerInitial(name)}
    </span>
  );
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;

  const lowerText = text.toLowerCase();
  const index = lowerText.indexOf(query);
  if (index < 0) return <>{text}</>;

  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}

function rowMatchesQuery(row: TimelineRow, query: string) {
  const haystack = [
    row.timeLabel,
    row.status,
    row.segment.summary,
    row.segment.error,
    row.turn ? speakerName(row.turn) : "",
    row.text
  ].join(" ").toLowerCase();

  return haystack.includes(query);
}

function rowMatchesFilter(row: TimelineRow, filter: TranscriptFilter, focusedSegmentIndex?: number | null, focusedTimeLabel?: string) {
  if (filter === "all") return true;
  if (filter === "focused") return isFocusedRow(row, focusedSegmentIndex, focusedTimeLabel);
  if (filter === "overlap") return Boolean(row.turn?.overlap);
  if (filter === "unresolved") {
    return Boolean(row.turn?.reviewStatus === "pending" || row.turn?.unresolved || row.turn?.source === "unresolved" || row.text.includes("未能拆分"));
  }
  return true;
}

function rowSpeakerName(row: TimelineRow) {
  return row.turn ? speakerName(row.turn) : "转写内容";
}

export function summarizeSpeakers(segments: TranscriptSegment[]): SpeakerSummary[] {
  const summaries = new Map<string, SpeakerSummary>();

  for (const segment of segments) {
    for (const turn of segment.speakerTurns || []) {
      const name = speakerName(turn);
      const current = summaries.get(name) || {
        id: turn.speaker || "",
        name,
        turns: 0,
        seconds: 0,
        unresolved: 0,
        overlap: 0
      };
      current.turns += 1;
      current.seconds += Math.max(0, Number(turn.end) - Number(turn.start) || 0);
      if (turn.unresolved || turn.source === "unresolved") current.unresolved += 1;
      if (turn.overlap) current.overlap += 1;
      summaries.set(name, current);
    }
  }

  return [...summaries.values()].sort((a, b) => b.turns - a.turns || a.name.localeCompare(b.name));
}

export function formatTimeRange(timeRange?: TimeRange) {
  if (!timeRange) return "";
  if (typeof timeRange === "string") return timeRange;

  if (timeRange.label) return timeRange.label;
  if (Number.isFinite(Number(timeRange.start)) && Number.isFinite(Number(timeRange.end))) {
    return `${formatSeconds(timeRange.start)} - ${formatSeconds(timeRange.end)}`;
  }

  return "";
}

function formatTurnRange(turn: SpeakerTurn) {
  if (!Number.isFinite(Number(turn.start)) || !Number.isFinite(Number(turn.end))) {
    return "";
  }

  return `${formatSeconds(turn.start)} - ${formatSeconds(turn.end)}`;
}

function speakerName(turn: SpeakerTurn) {
  const label = turn.label?.trim();
  if (label) return label;

  const speaker = turn.speaker?.trim();
  if (!speaker) return "说话人未定";
  if (speaker.startsWith("说话人")) return speaker;

  return `说话人 ${speaker}`;
}

function speakerRole(turn: SpeakerTurn) {
  if (turn.overlap) return "重叠";
  return "说话人";
}

function speakerStateText(turn: SpeakerTurn) {
  if (turn.speakerSource === "manual" || turn.speakerSource === "manual_confirmation") return "人工确认";
  if (turn.reviewStatus === "pending") return "待确认";
  if (turn.organizationStatus === "accepted") return "模型整理";
  const confidence = Number(turn.confidence ?? turn.score);
  if (Number.isFinite(confidence)) {
    const percent = confidence <= 1 ? confidence * 100 : confidence;
    return `${Math.round(percent)}%`;
  }

  if (turn.unresolved || turn.source === "unresolved") return "待确认";
  if (turn.estimated) return "估算";
  return "已标注";
}

function speakerStateClass(turn: SpeakerTurn) {
  if (turn.reviewStatus === "pending") return "is-warning";
  if (turn.unresolved || turn.source === "unresolved") return "is-warning";
  if (turn.estimated) return "is-muted";
  return "is-good";
}

function collectSpeakerOptions(segments: TranscriptSegment[]) {
  const options = new Map<string, string>();
  for (const segment of segments) {
    for (const turn of [...(segment.sourceSpeakerTurns || []), ...(segment.speakerTurns || [])]) {
      if (!turn.speaker) continue;
      options.set(turn.speaker, turn.label || speakerName(turn));
    }
  }
  return [...options.entries()].map(([id, label]) => ({ id, label }));
}

function sourceSpeakerLabels(turn: SpeakerTurn) {
  const labels = [...new Set((turn.sourceSpeakers || []).map((item) => item.label || item.speaker).filter(Boolean))];
  return labels.length ? labels.join(" / ") : "说话人未定";
}

function speakerInitial(name: string) {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  if (trimmed.includes("未定") || trimmed.includes("待确认")) return "?";
  const letterMatch = trimmed.match(/[A-Z]$/i);
  if (letterMatch) return letterMatch[0].toUpperCase();
  return trimmed.slice(0, 1);
}

function avatarClass(name: string) {
  let hash = 0;
  for (const char of name) {
    hash = (hash + char.charCodeAt(0)) % 4;
  }
  return `is-tone-${hash + 1}`;
}

function formatSeconds(value?: number) {
  const total = Math.max(0, Math.round(Number(value) || 0));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function statusText(status?: string) {
  const texts: Record<string, string> = {
    queued: "排队",
    pending: "等待",
    running: "处理中",
    done: "完成",
    failed: "失败",
    paused: "已暂停",
    pausing: "准备暂停"
  };

  return texts[status || ""] || status || "等待";
}
