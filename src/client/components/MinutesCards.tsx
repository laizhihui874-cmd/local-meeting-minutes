import type { TimeRange } from "./TranscriptTimeline";
import { formatTimeRange } from "./TranscriptTimeline";

type LooseItem = string | Record<string, unknown>;

export interface MinutesResult {
  title?: string;
  overview?: string;
  summary?: string;
  time_range?: unknown;
  timeRange?: unknown;
  key_points?: LooseItem[];
  keyPoints?: LooseItem[];
  decisions?: LooseItem[];
  action_items?: LooseItem[];
  actionItems?: LooseItem[];
  open_questions?: LooseItem[];
  openQuestions?: LooseItem[];
  risks?: LooseItem[];
}

export interface MinutesCardsProps {
  minutes: MinutesResult | null;
  meetingTitle?: string;
  onJumpToSource: (timeRange: TimeRange) => void;
}

interface CardItem {
  title: string;
  detail?: string;
  meta?: string;
  owner?: string;
  due?: string;
  status?: string;
  priority?: string;
  timeRange?: TimeRange;
}

export function MinutesCards({
  minutes,
  meetingTitle,
  onJumpToSource
}: MinutesCardsProps) {
  if (!minutes) {
    return (
      <div className="minutes-placeholder">
        <strong>摘要还没生成</strong>
        <p>转写完成后，这里会显示会议摘要、要点、决策和行动项。</p>
      </div>
    );
  }

  const riskItems = [
    ...normalizeRisks(minutes.risks),
    ...normalizeQuestions(minutes.open_questions || minutes.openQuestions)
  ];

  const sections = [
    {
      title: "会议总结",
      items: [{
        title: minutes.title || meetingTitle || "会议纪要",
        detail: minutes.overview || minutes.summary || "未生成总结。",
        timeRange: sourceTimeRange(minutes)
      }]
    },
    { title: "决策事项", items: normalizeDecisions(minutes.decisions) },
    { title: "行动项", items: normalizeActions(minutes.action_items || minutes.actionItems) },
    { title: "风险与问题", items: riskItems }
  ];

  return (
    <div className="minutes-cards">
      {sections.map((section) => (
        <section key={section.title} className={`minutes-section ${sectionClass(section.title)}`}>
          <div className="minutes-section-header">
            <span className="minutes-section-icon" aria-hidden="true" />
            <h3>{section.title}</h3>
          </div>
          {section.items.length ? (
            <SectionItems sectionTitle={section.title} items={section.items} onJumpToSource={onJumpToSource} />
          ) : (
            <p className="minutes-empty">暂无内容。</p>
          )}
        </section>
      ))}
    </div>
  );
}

function SectionItems({
  sectionTitle,
  items,
  onJumpToSource
}: {
  sectionTitle: string;
  items: CardItem[];
  onJumpToSource: (timeRange: TimeRange) => void;
}) {
  if (sectionTitle === "会议总结") {
    const summary = items[0];
    return (
      <article className="minutes-summary-panel">
        <div className="minutes-summary-main">
          <strong>{summary.title}</strong>
          {summary.detail ? <p>{summary.detail}</p> : null}
        </div>
        <div className="minutes-summary-meta">
          <span>{formatTimeRange(summary.timeRange) || "全场会议"}</span>
          <button
            type="button"
            onClick={() => summary.timeRange && onJumpToSource(summary.timeRange)}
            disabled={!summary.timeRange}
            className="source-button"
          >
            查看原文
          </button>
        </div>
      </article>
    );
  }

  if (sectionTitle === "决策事项") {
    return (
      <div className="minutes-table is-decisions">
        <div className="minutes-table-head">
          <span>决策内容</span>
          <span>决策人</span>
          <span>决策时间</span>
        </div>
        {items.map((item, index) => (
          <div key={`${sectionTitle}-${index}`} className="minutes-table-row">
            <strong>{item.title}</strong>
            <span>{item.owner || "未明确"}</span>
            <span>{formatTimeRange(item.timeRange) || "未明确"}</span>
          </div>
        ))}
      </div>
    );
  }

  if (sectionTitle === "行动项") {
    return (
      <div className="minutes-table is-actions">
        <div className="minutes-table-head">
          <span>任务</span>
          <span>负责人</span>
          <span>截止时间</span>
          <span>优先级</span>
          <span>状态</span>
        </div>
        {items.map((item, index) => (
          <div key={`${sectionTitle}-${index}`} className="minutes-table-row">
            <strong>{item.title}</strong>
            <span>{item.owner || "未明确"}</span>
            <span>{item.due || "未明确"}</span>
            <span className={`priority-pill is-${priorityTone(item.priority)}`}>{item.priority || "中"}</span>
            <span className="status-pill is-progress">{item.status || "待处理"}</span>
          </div>
        ))}
      </div>
    );
  }

  if (sectionTitle === "风险与问题") {
    return (
      <ul className="minutes-risk-list">
        {items.map((item, index) => (
          <li key={`${sectionTitle}-${index}`}>
            <div>
              <strong>{item.title}</strong>
              {item.detail ? <p>{item.detail}</p> : null}
              {item.meta ? <small>{item.meta}</small> : null}
            </div>
            {item.timeRange ? (
              <button type="button" className="source-button" onClick={() => onJumpToSource(item.timeRange!)}>
                查看原文
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="minutes-item-list">
      {items.map((item, index) => (
        <article key={`${sectionTitle}-${index}`} className="minutes-item">
          <div className="minutes-item-body">
            <strong>{item.title}</strong>
            {item.detail ? <p>{item.detail}</p> : null}
            {item.meta ? <small>{item.meta}</small> : null}
            {item.timeRange ? <small>{formatTimeRange(item.timeRange)}</small> : null}
          </div>
          <button
            type="button"
            onClick={() => item.timeRange && onJumpToSource(item.timeRange)}
            disabled={!item.timeRange}
            className="source-button"
          >
            查看原文
          </button>
        </article>
      ))}
    </div>
  );
}

function sectionClass(title: string) {
  const classes: Record<string, string> = {
    会议总结: "is-summary",
    决策事项: "is-decision",
    行动项: "is-action",
    风险与问题: "is-risk"
  };

  return classes[title] || "";
}

function normalizeKeyPoints(items: LooseItem[] = []): CardItem[] {
  return items.map((item) => {
    if (typeof item === "string") return { title: item };

    return {
      title: asText(item.title ?? item.point ?? item.topic) || "要点",
      detail: asText(item.detail ?? item.summary ?? item.note),
      timeRange: sourceTimeRange(item)
    };
  });
}

function normalizeDecisions(items: LooseItem[] = []): CardItem[] {
  return items.map((item) => {
    if (typeof item === "string") return { title: item };

    return {
      title: asText(item.decision ?? item.title) || "决策",
      detail: asText(item.note ?? item.detail),
      owner: asText(item.owner ?? item.decider ?? item.assignee),
      timeRange: sourceTimeRange(item)
    };
  });
}

function normalizeActions(items: LooseItem[] = []): CardItem[] {
  return items.map((item) => {
    if (typeof item === "string") return { title: item };

    return {
      title: asText(item.task ?? item.title ?? item.action) || "行动项",
      detail: asText(item.note ?? item.detail),
      owner: asText(item.owner ?? item.assignee) || "未明确",
      due: asText(item.due ?? item.deadline) || "未明确",
      status: asText(item.status) || "待处理",
      priority: asText(item.priority),
      timeRange: sourceTimeRange(item)
    };
  });
}

function normalizeQuestions(items: LooseItem[] = []): CardItem[] {
  return items.map((item) => {
    if (typeof item === "string") return { title: item, meta: "待确认问题" };

    return {
      title: asText(item.question ?? item.title) || "待确认问题",
      meta: asText(item.owner) ? `待确认问题 · 负责人：${asText(item.owner)}` : "待确认问题",
      timeRange: sourceTimeRange(item)
    };
  });
}

function normalizeRisks(items: LooseItem[] = []): CardItem[] {
  return items.map((item) => {
    if (typeof item === "string") return { title: item, meta: "风险" };

    return {
      title: asText(item.risk ?? item.title) || "风险",
      detail: asText(item.note ?? item.detail),
      meta: "风险",
      timeRange: sourceTimeRange(item)
    };
  });
}

function priorityTone(priority?: string) {
  if (!priority) return "medium";
  if (/高|high|urgent/i.test(priority)) return "high";
  if (/低|low/i.test(priority)) return "low";
  return "medium";
}

function asText(value: unknown) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function sourceTimeRange(item: Record<string, unknown> | MinutesResult): TimeRange | undefined {
  const source = item as Record<string, unknown>;
  return asTimeRange(
    source.time_range ??
      source.timeRange ??
      source.source_time_range ??
      source.sourceTimeRange ??
      source.sourceRange ??
      source.range
  );
}

function asTimeRange(value: unknown): TimeRange | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") return value as TimeRange;
  return undefined;
}
