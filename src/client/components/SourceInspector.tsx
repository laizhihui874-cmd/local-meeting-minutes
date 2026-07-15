import { useMemo, useState } from "react";
import type { JobSegment, SpeakerTurn } from "../types";
import { MeetingAssistant } from "./MeetingAssistant";

type SourceInspectorProps = {
  jobId: string;
  segments: JobSegment[];
  onJumpToSource: (segmentIndex: number) => void;
  onAiAssist?: (action: "summarize" | "find-actions" | "check-risks", segmentIndex?: number) => void;
};

type SourceTab = "transcript" | "bookmarks" | "assistant";

export function SourceInspector({ jobId, segments, onJumpToSource, onAiAssist }: SourceInspectorProps) {
  const [tab, setTab] = useState<SourceTab>("transcript");
  const [query, setQuery] = useState("");

  const filteredSegments = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return segments;

    return segments.filter((segment) => {
      const haystack = [
        segment.timeRange,
        segment.summary,
        segment.transcript,
        ...(segment.speakerTurns || []).map((turn) => `${turn.label || turn.speaker || ""} ${turn.text || ""}`)
      ].join(" ").toLowerCase();
      return haystack.includes(keyword);
    });
  }, [segments, query]);

  const featuredSegment = filteredSegments[0] || segments[0];

  return (
    <aside className="source-inspector" aria-label="原文检查器">
      <header className="source-inspector-header">
        <div className="source-tab-list" role="tablist" aria-label="原文侧栏">
          <button type="button" role="tab" aria-selected={tab === "transcript"} onClick={() => setTab("transcript")}>
            转写内容
          </button>
          <button type="button" role="tab" aria-selected={tab === "bookmarks"} onClick={() => setTab("bookmarks")}>
            书签
          </button>
          <button type="button" role="tab" aria-selected={tab === "assistant"} onClick={() => setTab("assistant")}>
            AI 助手
          </button>
        </div>

        {tab !== "assistant" ? <label className="source-search">
          <span aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索转写内容..."
            aria-label="搜索转写内容"
          />
        </label> : null}
      </header>

      <div className="source-inspector-body">
        {tab === "transcript" ? (
          <TranscriptPanel
            segments={filteredSegments}
            onJumpToSource={onJumpToSource}
            onAiAssist={onAiAssist}
          />
        ) : null}

        {tab === "bookmarks" ? (
          <div className="source-empty-panel">
            <strong>暂无书签</strong>
            <p>从原文定位后，可以在这里保留关键片段。当前版本先展示转写定位。</p>
          </div>
        ) : null}

        {tab === "assistant" ? <MeetingAssistant jobId={jobId} focusedTimeRange={toRange(featuredSegment)} onJumpToSource={() => onJumpToSource(featuredSegment?.index || 0)} /> : null}
      </div>
    </aside>
  );
}

function toRange(segment?: JobSegment) {
  const match = String(segment?.timeRange || "").match(/(\d+):(\d+):(\d+).*?(\d+):(\d+):(\d+)/);
  if (!match) return null;
  const time = (hour: string, minute: string, second: string) => Number(hour) * 3600 + Number(minute) * 60 + Number(second);
  return { start: time(match[1], match[2], match[3]), end: time(match[4], match[5], match[6]), label: segment?.timeRange };
}

function TranscriptPanel({
  segments,
  onJumpToSource,
  onAiAssist
}: {
  segments: JobSegment[];
  onJumpToSource: (segmentIndex: number) => void;
  onAiAssist?: (action: "summarize" | "find-actions" | "check-risks", segmentIndex?: number) => void;
}) {
  if (!segments.length) {
    return (
      <p className="source-empty" role="status">
        暂无匹配的转写片段。
      </p>
    );
  }

  return (
    <ol className="source-segment-list">
      {segments.map((segment) => (
        <li key={segment.index} className="source-segment-card">
          <article>
            <header className="source-segment-header">
              <div>
                <time>{segment.timeRange || "时间未明确"}</time>
                <strong>片段 {segment.index + 1}</strong>
              </div>
              <button type="button" onClick={() => onJumpToSource(segment.index)}>
                跳到原文
              </button>
            </header>

            {segment.summary ? <p className="source-segment-summary">{segment.summary}</p> : null}

            <SpeakerTurns turns={segment.speakerTurns} fallbackTranscript={segment.transcript} />

            {segment.uncertainParts?.length ? (
              <details className="source-uncertain-parts">
                <summary>不确定内容</summary>
                <ul>
                  {segment.uncertainParts.map((part, index) => (
                    <li key={`${part}-${index}`}>{part}</li>
                  ))}
                </ul>
              </details>
            ) : null}

            <div className="source-segment-actions">
              <button type="button" onClick={() => onAiAssist?.("summarize", segment.index)}>
                补摘要
              </button>
              <button type="button" onClick={() => onAiAssist?.("find-actions", segment.index)}>
                找行动项
              </button>
            </div>
          </article>
        </li>
      ))}
    </ol>
  );
}

function AssistantPanel({
  featuredSegment,
  onAiAssist,
  compact = false
}: {
  featuredSegment?: JobSegment;
  onAiAssist?: (action: "summarize" | "find-actions" | "check-risks", segmentIndex?: number) => void;
  compact?: boolean;
}) {
  const segmentIndex = featuredSegment?.index;

  return (
    <section className={compact ? "source-ai-panel is-compact" : "source-ai-panel"} aria-label="AI 操作">
      {!compact ? (
        <div className="source-ai-head">
          <h3>AI 操作</h3>
          <p>{featuredSegment?.timeRange ? `当前片段：${featuredSegment.timeRange}` : "选择转写片段后可以定位处理。"}</p>
        </div>
      ) : null}

      <button type="button" onClick={() => onAiAssist?.("summarize", segmentIndex)}>
        <span aria-hidden="true">✦</span>
        <div>
          <strong>从原文补充</strong>
          <small>根据选中片段补充上下文</small>
        </div>
      </button>
      <button type="button" onClick={() => onAiAssist?.("find-actions", segmentIndex)}>
        <span aria-hidden="true">✓</span>
        <div>
          <strong>重新整理摘要</strong>
          <small>基于全文优化摘要内容</small>
        </div>
      </button>
      <button type="button" onClick={() => onAiAssist?.("check-risks", segmentIndex)}>
        <span aria-hidden="true">!</span>
        <div>
          <strong>查风险</strong>
          <small>从讨论中提取风险点</small>
        </div>
      </button>

      {featuredSegment ? (
        <div className="source-location-box">
          <span>来源定位</span>
          <strong>{featuredSegment.timeRange || `片段 ${featuredSegment.index + 1}`}</strong>
        </div>
      ) : null}
    </section>
  );
}

function SpeakerTurns({ turns, fallbackTranscript }: { turns: SpeakerTurn[]; fallbackTranscript?: string }) {
  const visibleTurns = turns?.length ? turns.slice(0, 6) : [];

  if (visibleTurns.length) {
    return (
      <ol className="speaker-turn-list" aria-label="说话人分段">
        {visibleTurns.map((turn, index) => (
          <li key={`${turn.start}-${turn.end}-${index}`} className="speaker-turn">
            <span className={`speaker-mini-avatar is-tone-${(index % 4) + 1}`} aria-hidden="true">
              {speakerInitial(turn)}
            </span>
            <div className="speaker-turn-body">
              <span className="speaker-turn-meta">
                <strong>{turn.label || turn.speaker || "说话人未定"}</strong>
                <time>{formatTurnRange(turn)}</time>
              </span>
              <p>{turn.text || "这一句还没有转写内容。"}</p>
            </div>
          </li>
        ))}
        {turns.length > visibleTurns.length ? (
          <li className="speaker-turn-more">还有 {turns.length - visibleTurns.length} 句，跳到原文查看完整内容。</li>
        ) : null}
      </ol>
    );
  }

  return <p className="source-transcript">{fallbackTranscript || "这一段还没有转写内容。"}</p>;
}

function formatTurnRange(turn: SpeakerTurn) {
  if (!Number.isFinite(Number(turn.start)) || !Number.isFinite(Number(turn.end))) {
    return "";
  }

  return `${formatSeconds(Number(turn.start))}-${formatSeconds(Number(turn.end))}`;
}

function formatSeconds(value: number) {
  const total = Math.max(0, Number(value) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = Math.floor(total % 60);
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function speakerInitial(turn: SpeakerTurn) {
  const label = turn.label || turn.speaker || "?";
  return label.replace(/^说话人\s*/u, "").slice(0, 1) || "?";
}
