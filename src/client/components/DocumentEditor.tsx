import { useEffect, useMemo, useState, type ElementType, type ReactNode } from "react";

export type MinutesDecision = {
  decision?: string;
  time_range?: string;
  note?: string;
};

export type MinutesActionItem = {
  task?: string;
  owner?: string;
  due?: string;
  time_range?: string;
  note?: string;
};

export type MinutesOpenQuestion = {
  question?: string;
  owner?: string;
  time_range?: string;
};

export type MinutesRisk = {
  risk?: string;
  time_range?: string;
  note?: string;
};

export type MinutesDocument = {
  title: string;
  overview: string;
  key_points: Array<Record<string, unknown>>;
  decisions: MinutesDecision[];
  action_items: MinutesActionItem[];
  open_questions: MinutesOpenQuestion[];
  risks: MinutesRisk[];
  segment_summaries: Array<Record<string, unknown>>;
};

export type DocumentMeta = {
  meetingTitle?: string;
  createdAt?: string;
  updatedAt?: string;
  segmentCount?: number;
  outputLanguage?: string;
  status?: string;
};

type DocumentEditorProps = {
  value: MinutesDocument | null;
  meta?: DocumentMeta;
  isDraft?: boolean;
  isSaving?: boolean;
  onSaveDraft: (draft: MinutesDocument) => void | Promise<void>;
  onRestoreOriginal: () => void | Promise<void>;
  onBackToOrganize: () => void;
};

type EditableSection = "decisions" | "action_items" | "open_questions" | "risks";

export function DocumentEditor({
  value,
  meta,
  isDraft = false,
  isSaving = false,
  onSaveDraft,
  onRestoreOriginal,
  onBackToOrganize
}: DocumentEditorProps) {
  const initialValue = useMemo(() => normalizeMinutesDocument(value), [value]);
  const [draft, setDraft] = useState<MinutesDocument>(initialValue);
  const [editMode, setEditMode] = useState(false);

  useEffect(() => {
    setDraft(initialValue);
  }, [initialValue]);

  const hasContent = Boolean(value);
  const documentTitle = draft.title || meta?.meetingTitle || "会议纪要";

  return (
    <section className="document-editor" aria-label="会议纪要文档">
      <header className="document-editor-header">
        <div className="document-title-block">
          <p className="eyebrow">文档视图</p>
          <strong>{editMode ? "正在编辑" : "正在预览"}</strong>
          <div className="document-meta-line">
            <span className="document-draft-state">{isDraft ? "编辑稿" : "AI 原稿"}</span>
            <span>{formatDateTime(meta?.createdAt)}</span>
            <span>{meta?.segmentCount || 0} 段</span>
            <span>{meta?.outputLanguage || "默认语言"}</span>
          </div>
        </div>

        <div className="document-editor-actions">
          <button type="button" onClick={onBackToOrganize}>
            返回整理视图
          </button>
          <button type="button" onClick={() => setEditMode((active) => !active)} disabled={!hasContent}>
            {editMode ? "预览" : "编辑"}
          </button>
          <button type="button" onClick={onRestoreOriginal} disabled={!isDraft || isSaving}>
            恢复 AI 原稿
          </button>
          <button type="button" onClick={() => onSaveDraft(draft)} disabled={!hasContent || isSaving}>
            {isSaving ? "保存中..." : "保存编辑稿"}
          </button>
        </div>
      </header>

      {!hasContent ? (
        <div className="document-empty" role="status">
          会议纪要还没有生成。
        </div>
      ) : (
        <div className="document-editor-body">
          <div className="document-toolbar" aria-label="文档工具栏">
            <span className="document-toolbar-group">
              <span className="document-tool-chip">{editMode ? "正文内编辑" : "Markdown 预览"}</span>
              <span className="document-tool-chip">结构化纪要</span>
            </span>
            <span className="document-save-note">{editMode ? "修改后点击保存编辑稿。" : "原始 AI 结果不会被覆盖。"}</span>
          </div>

          <article className="document-paper">
            <section className="document-title-section" id="doc-title">
              {editMode ? (
                <label className="document-title-field">
                  <span>标题</span>
                  <input
                    value={draft.title}
                    placeholder={meta?.meetingTitle || "会议纪要"}
                    onChange={(event) => updateDraft(setDraft, { title: event.target.value })}
                  />
                </label>
              ) : (
                <h1 className="document-main-title">{documentTitle}</h1>
              )}
              <div className="document-main-meta">
                <span>{isDraft ? "编辑稿" : "AI 原稿"}</span>
                <span>{formatDateTime(meta?.createdAt)}</span>
                <span>{meta?.segmentCount || 0} 段</span>
                <span>{meta?.outputLanguage || "默认语言"}</span>
              </div>
            </section>

            <section className="document-section document-info-card" id="doc-info">
              <SectionTitle icon="i" title="会议信息" />
              <dl className="document-info-grid">
                <div>
                  <dt>会议主题</dt>
                  <dd>{documentTitle}</dd>
                </div>
                <div>
                  <dt>生成时间</dt>
                  <dd>{formatDateTime(meta?.createdAt)}</dd>
                </div>
                <div>
                  <dt>更新时间</dt>
                  <dd>{formatDateTime(meta?.updatedAt)}</dd>
                </div>
                <div>
                  <dt>转写片段</dt>
                  <dd>{meta?.segmentCount || 0} 段</dd>
                </div>
                <div>
                  <dt>输出语言</dt>
                  <dd>{meta?.outputLanguage || "默认语言"}</dd>
                </div>
                <div>
                  <dt>任务状态</dt>
                  <dd>{meta?.status || "未明确"}</dd>
                </div>
              </dl>
            </section>

            <section className="document-section" id="doc-summary">
              <SectionTitle icon="✦" title="摘要" />
              {editMode ? (
                <label className="document-inline-field">
                  <span>摘要（支持 Markdown）</span>
                  <textarea
                    rows={7}
                    value={draft.overview}
                    onChange={(event) => updateDraft(setDraft, { overview: event.target.value })}
                  />
                </label>
              ) : (
                <MarkdownView text={draft.overview || "未生成摘要。"} />
              )}
            </section>

            <section className="document-section" id="doc-key-points">
              <SectionTitle icon="•" title="讨论要点" />
              {editMode ? (
                <EditableKeyPoints items={draft.key_points} onChange={setDraft} />
              ) : draft.key_points.length ? (
                <div className="document-note-list">
                  {draft.key_points.map((item, index) => (
                    <article key={`key-point-${index}`} className="document-note-card">
                      <div>
                        <strong>{textFrom(item.title ?? item.point ?? item.topic) || `要点 ${index + 1}`}</strong>
                        {textFrom(item.time_range ?? item.timeRange) ? <span>{textFrom(item.time_range ?? item.timeRange)}</span> : null}
                      </div>
                      <MarkdownView text={textFrom(item.detail ?? item.summary ?? item.note)} fallback="暂无说明。" />
                    </article>
                  ))}
                </div>
              ) : (
                <p className="document-list-empty">暂无讨论要点。</p>
              )}
            </section>

            <section className="document-section" id="doc-decisions">
              <SectionTitle icon="✓" title="决策" />
              {editMode ? (
                <EditableList
                  title="决策"
                  items={draft.decisions}
                  emptyItem={{ decision: "", time_range: "", note: "" }}
                  section="decisions"
                  fields={[
                    ["decision", "决策"],
                    ["time_range", "时间段"],
                    ["note", "备注"]
                  ]}
                  onChange={setDraft}
                />
              ) : (
                <DocumentTable
                  headers={["决策", "时间段", "备注"]}
                  rows={draft.decisions.map((item) => [
                    item.decision || "未填写",
                    item.time_range || "未明确",
                    item.note || ""
                  ])}
                  emptyText="暂无决策。"
                />
              )}
            </section>

            <section className="document-section" id="doc-actions">
              <SectionTitle icon="◎" title="行动项" />
              {editMode ? (
                <EditableList
                  title="行动项"
                  items={draft.action_items}
                  emptyItem={{ task: "", owner: "未明确", due: "未明确", time_range: "", note: "" }}
                  section="action_items"
                  fields={[
                    ["task", "事项"],
                    ["owner", "负责人"],
                    ["due", "截止时间"],
                    ["time_range", "时间段"],
                    ["note", "备注"]
                  ]}
                  onChange={setDraft}
                />
              ) : (
                <DocumentTable
                  headers={["任务", "负责人", "截止时间", "时间段", "备注"]}
                  rows={draft.action_items.map((item) => [
                    item.task || "未填写",
                    item.owner || "未明确",
                    item.due || "未明确",
                    item.time_range || "未明确",
                    item.note || ""
                  ])}
                  emptyText="暂无行动项。"
                />
              )}
            </section>

            <section className="document-section" id="doc-questions">
              <SectionTitle icon="?" title="待确认问题" />
              {editMode ? (
                <EditableList
                  title="待确认问题"
                  items={draft.open_questions}
                  emptyItem={{ question: "", owner: "未明确", time_range: "" }}
                  section="open_questions"
                  fields={[
                    ["question", "问题"],
                    ["owner", "负责人"],
                    ["time_range", "时间段"]
                  ]}
                  onChange={setDraft}
                />
              ) : draft.open_questions.length ? (
                <ul className="document-check-list">
                  {draft.open_questions.map((item, index) => (
                    <li key={`question-${index}`}>
                      <span aria-hidden="true" />
                      <div>
                        <MarkdownView text={item.question || "未填写问题"} />
                        <small>
                          {item.owner || "未明确"} · {item.time_range || "时间未明确"}
                        </small>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="document-list-empty">暂无待确认问题。</p>
              )}
            </section>

            <section className="document-section" id="doc-risks">
              <SectionTitle icon="!" title="风险" />
              {editMode ? (
                <EditableList
                  title="风险"
                  items={draft.risks}
                  emptyItem={{ risk: "", time_range: "", note: "" }}
                  section="risks"
                  fields={[
                    ["risk", "风险"],
                    ["time_range", "时间段"],
                    ["note", "说明"]
                  ]}
                  onChange={setDraft}
                />
              ) : draft.risks.length ? (
                <div className="document-note-list is-risk">
                  {draft.risks.map((item, index) => (
                    <article key={`risk-${index}`} className="document-note-card">
                      <div>
                        <strong>{item.risk || `风险 ${index + 1}`}</strong>
                        {item.time_range ? <span>{item.time_range}</span> : null}
                      </div>
                      <MarkdownView text={item.note || ""} fallback="暂无说明。" />
                    </article>
                  ))}
                </div>
              ) : (
                <p className="document-list-empty">暂无风险。</p>
              )}
            </section>

            {draft.segment_summaries.length ? (
              <section className="document-section" id="doc-segments">
                <SectionTitle icon="§" title="分段摘要" />
                <div className="document-note-list">
                  {draft.segment_summaries.map((item, index) => (
                    <article key={`segment-summary-${index}`} className="document-note-card">
                      <div>
                        <strong>{textFrom(item.time_range ?? item.timeRange) || `片段 ${index + 1}`}</strong>
                      </div>
                      <MarkdownView text={textFrom(item.summary ?? item.detail)} fallback="暂无摘要。" />
                    </article>
                  ))}
                </div>
              </section>
            ) : null}
          </article>
        </div>
      )}
    </section>
  );
}

function SectionTitle({ icon, title }: { icon: string; title: string }) {
  return (
    <div className="document-section-title">
      <span aria-hidden="true">{icon}</span>
      <h3>{title}</h3>
    </div>
  );
}

function EditableKeyPoints({
  items,
  onChange
}: {
  items: Array<Record<string, unknown>>;
  onChange: React.Dispatch<React.SetStateAction<MinutesDocument>>;
}) {
  return (
    <section className="document-list-section" aria-label="讨论要点编辑">
      <div className="document-list-header">
        <h3>讨论要点</h3>
        <button type="button" onClick={() => addKeyPoint(onChange)}>
          添加
        </button>
      </div>

      {items.length ? (
        <ol className="document-edit-list">
          {items.map((item, index) => (
            <li key={index} className="document-edit-item">
              <label className="document-field">
                <span>标题</span>
                <input
                  value={textFrom(item.title ?? item.point ?? item.topic)}
                  onChange={(event) => updateKeyPoint(onChange, index, "title", event.target.value)}
                />
              </label>
              <label className="document-field">
                <span>时间段</span>
                <input
                  value={textFrom(item.time_range ?? item.timeRange)}
                  onChange={(event) => updateKeyPoint(onChange, index, "time_range", event.target.value)}
                />
              </label>
              <label className="document-field document-field-wide">
                <span>说明（支持 Markdown）</span>
                <textarea
                  rows={4}
                  value={textFrom(item.detail ?? item.summary ?? item.note)}
                  onChange={(event) => updateKeyPoint(onChange, index, "detail", event.target.value)}
                />
              </label>
              <button type="button" onClick={() => removeKeyPoint(onChange, index)}>
                删除
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="document-list-empty">暂无讨论要点。</p>
      )}
    </section>
  );
}

function DocumentTable({ headers, rows, emptyText }: { headers: string[]; rows: string[][]; emptyText: string }) {
  if (!rows.length) {
    return <p className="document-list-empty">{emptyText}</p>;
  }

  return (
    <div className="document-table-wrap">
      <table className="document-table">
        <thead>
          <tr>
            {headers.map((header) => <th key={header}>{header}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => (
                <td key={`${rowIndex}-${cellIndex}`}>
                  <MarkdownView text={cell} fallback={cellIndex === 0 ? "未填写" : ""} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MarkdownView({ text, fallback = "" }: { text?: string; fallback?: string }) {
  const source = text?.trim() || fallback;
  return <div className="markdown-rendered">{renderMarkdownBlocks(source)}</div>;
}

function renderMarkdownBlocks(source: string) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith("```")) {
        codeLines.push(lines[index]);
        index += 1;
      }
      index += 1;
      blocks.push(<pre key={`code-${index}`}><code>{codeLines.join("\n")}</code></pre>);
      continue;
    }

    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const Tag = `h${Math.min(level + 2, 6)}` as ElementType;
      blocks.push(<Tag key={`heading-${index}`}>{renderInlineMarkdown(heading[2])}</Tag>);
      index += 1;
      continue;
    }

    if (isTableStart(lines, index)) {
      const tableLines: string[] = [lines[index]];
      index += 2;
      while (index < lines.length && lines[index].includes("|")) {
        tableLines.push(lines[index]);
        index += 1;
      }
      blocks.push(<MarkdownTable key={`table-${index}`} lines={tableLines} />);
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^>\s?/, ""));
        index += 1;
      }
      blocks.push(<blockquote key={`quote-${index}`}>{renderInlineMarkdown(quoteLines.join(" "))}</blockquote>);
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ""));
        index += 1;
      }
      blocks.push(
        <ul key={`ul-${index}`}>
          {items.map((item, itemIndex) => {
            const task = /^\[( |x|X)\]\s+(.+)$/.exec(item);
            return (
              <li key={itemIndex}>
                {task ? <input type="checkbox" checked={task[1].toLowerCase() === "x"} readOnly /> : null}
                {renderInlineMarkdown(task ? task[2] : item)}
              </li>
            );
          })}
        </ul>
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+\.\s+/, ""));
        index += 1;
      }
      blocks.push(<ol key={`ol-${index}`}>{items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(item)}</li>)}</ol>);
      continue;
    }

    const paragraphLines: string[] = [line.trim()];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !isSpecialMarkdownLine(lines, index)
    ) {
      paragraphLines.push(lines[index].trim());
      index += 1;
    }
    blocks.push(<p key={`p-${index}`}>{renderInlineMarkdown(paragraphLines.join(" "))}</p>);
  }

  return blocks;
}

function MarkdownTable({ lines }: { lines: string[] }) {
  const [head, ...body] = lines.map(parseTableRow);

  return (
    <div className="markdown-table-wrap">
      <table>
        <thead>
          <tr>{head.map((cell, index) => <th key={index}>{renderInlineMarkdown(cell)}</th>)}</tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => <td key={cellIndex}>{renderInlineMarkdown(cell)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\[([^\]]+)\]\((https?:\/\/[^)]+|#[^)]+|\/[^)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    if (token.startsWith("`")) {
      nodes.push(<code key={`code-${match.index}`}>{token.slice(1, -1)}</code>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a key={`link-${match.index}`} href={match[3]} target={match[3].startsWith("http") ? "_blank" : undefined} rel="noreferrer">
          {match[2]}
        </a>
      );
    } else if (match[4]) {
      nodes.push(<strong key={`strong-${match.index}`}>{match[4]}</strong>);
    } else if (match[5]) {
      nodes.push(<em key={`em-${match.index}`}>{match[5]}</em>);
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function isTableStart(lines: string[], index: number) {
  return Boolean(lines[index]?.includes("|") && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1] || ""));
}

function isSpecialMarkdownLine(lines: string[], index: number) {
  const line = lines[index] || "";
  return (
    line.trim().startsWith("```") ||
    /^(#{1,4})\s+/.test(line) ||
    /^>\s?/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+\.\s+/.test(line) ||
    isTableStart(lines, index)
  );
}

function parseTableRow(line: string) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

type EditableListProps<T extends Record<string, string | undefined>> = {
  title: string;
  items: T[];
  emptyItem: T;
  section: EditableSection;
  fields: Array<[keyof T, string]>;
  onChange: React.Dispatch<React.SetStateAction<MinutesDocument>>;
};

function EditableList<T extends Record<string, string | undefined>>({
  title,
  items,
  emptyItem,
  section,
  fields,
  onChange
}: EditableListProps<T>) {
  return (
    <section className="document-list-section" aria-label={title}>
      <div className="document-list-header">
        <h3>{title}</h3>
        <button type="button" onClick={() => addItem(onChange, section, emptyItem)}>
          添加
        </button>
      </div>

      {items.length ? (
        <ol className="document-edit-list">
          {items.map((item, index) => (
            <li key={index} className="document-edit-item">
              {fields.map(([field, label]) => (
                <label key={String(field)} className="document-field">
                  <span>{label}</span>
                  <input
                    value={String(item[field] || "")}
                    onChange={(event) => updateItem(onChange, section, index, String(field), event.target.value)}
                  />
                </label>
              ))}
              <button type="button" onClick={() => removeItem(onChange, section, index)}>
                删除
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="document-list-empty">暂无内容。</p>
      )}
    </section>
  );
}

export function normalizeMinutesDocument(value: unknown): MinutesDocument {
  const source = isObject(value) ? value : {};

  return {
    title: stringField(source.title),
    overview: stringField(source.overview ?? source.summary),
    key_points: objectArray(source.key_points),
    decisions: objectArray(source.decisions).map((item) => ({
      decision: stringField(item.decision ?? item.title ?? item.text),
      time_range: stringField(item.time_range ?? item.timeRange),
      note: stringField(item.note)
    })),
    action_items: objectArray(source.action_items ?? source.actionItems).map((item) => ({
      task: stringField(item.task ?? item.title ?? item.text),
      owner: stringField(item.owner) || "未明确",
      due: stringField(item.due) || "未明确",
      time_range: stringField(item.time_range ?? item.timeRange),
      note: stringField(item.note)
    })),
    open_questions: objectArray(source.open_questions ?? source.openQuestions).map((item) => ({
      question: stringField(item.question ?? item.title ?? item.text),
      owner: stringField(item.owner) || "未明确",
      time_range: stringField(item.time_range ?? item.timeRange)
    })),
    risks: objectArray(source.risks).map((item) => ({
      risk: stringField(item.risk ?? item.title ?? item.text),
      time_range: stringField(item.time_range ?? item.timeRange),
      note: stringField(item.note)
    })),
    segment_summaries: objectArray(source.segment_summaries)
  };
}

function updateDraft(
  setDraft: React.Dispatch<React.SetStateAction<MinutesDocument>>,
  patch: Partial<MinutesDocument>
) {
  setDraft((current) => ({
    ...current,
    ...patch
  }));
}

function addKeyPoint(setDraft: React.Dispatch<React.SetStateAction<MinutesDocument>>) {
  setDraft((current) => ({
    ...current,
    key_points: [...current.key_points, { title: "", detail: "", time_range: "" }]
  }));
}

function updateKeyPoint(
  setDraft: React.Dispatch<React.SetStateAction<MinutesDocument>>,
  index: number,
  field: string,
  value: string
) {
  setDraft((current) => ({
    ...current,
    key_points: current.key_points.map((item, itemIndex) => (
      itemIndex === index ? { ...item, [field]: value } : item
    ))
  }));
}

function removeKeyPoint(
  setDraft: React.Dispatch<React.SetStateAction<MinutesDocument>>,
  index: number
) {
  setDraft((current) => ({
    ...current,
    key_points: current.key_points.filter((_, itemIndex) => itemIndex !== index)
  }));
}

function addItem<T extends Record<string, string | undefined>>(
  setDraft: React.Dispatch<React.SetStateAction<MinutesDocument>>,
  section: EditableSection,
  item: T
) {
  setDraft((current) => ({
    ...current,
    [section]: [...current[section], item]
  }));
}

function updateItem(
  setDraft: React.Dispatch<React.SetStateAction<MinutesDocument>>,
  section: EditableSection,
  index: number,
  field: string,
  value: string
) {
  setDraft((current) => ({
    ...current,
    [section]: current[section].map((item, itemIndex) => (
      itemIndex === index ? { ...item, [field]: value } : item
    ))
  }));
}

function removeItem(
  setDraft: React.Dispatch<React.SetStateAction<MinutesDocument>>,
  section: EditableSection,
  index: number
) {
  setDraft((current) => ({
    ...current,
    [section]: current[section].filter((_, itemIndex) => itemIndex !== index)
  }));
}

function formatDateTime(value?: string) {
  if (!value) return "未明确";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function textFrom(value: unknown) {
  return typeof value === "string" ? value : "";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function objectArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

function stringField(value: unknown) {
  return typeof value === "string" ? value : "";
}
