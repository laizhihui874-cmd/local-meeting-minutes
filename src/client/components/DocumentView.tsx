import { useEffect, useState } from "react";
import type { JobSummary } from "../types";
import { DocumentEditor, type MinutesDocument, normalizeMinutesDocument } from "./DocumentEditor";
import { SourceInspector } from "./SourceInspector";

type DocumentJob = JobSummary & {
  minutesDraft?: unknown;
};

type DocumentViewProps = {
  job: DocumentJob | null;
  isSaving?: boolean;
  onSaveDraft: (jobId: string, draft: MinutesDocument) => void | Promise<void>;
  onRestoreOriginal: (jobId: string) => void | Promise<void>;
  onBackToOrganize: () => void;
  onJumpToSource: (jobId: string, segmentIndex?: number) => void;
  onAiAssist?: (jobId: string, action: "summarize" | "find-actions" | "check-risks", segmentIndex?: number) => void;
};

export function DocumentView({
  job,
  isSaving = false,
  onSaveDraft,
  onRestoreOriginal,
  onBackToOrganize,
  onJumpToSource,
  onAiAssist
}: DocumentViewProps) {
  const [sourceWidth, setSourceWidth] = useState(430);
  const [dragState, setDragState] = useState<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    if (!dragState) return undefined;
    const currentDrag = dragState;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    function handlePointerMove(event: PointerEvent) {
      setSourceWidth(clampNumber(currentDrag.startWidth - (event.clientX - currentDrag.startX), 340, 620));
    }

    function handlePointerUp() {
      setDragState(null);
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);

    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [dragState]);

  if (!job) {
    return (
      <section className="document-view-empty" aria-label="文档视图">
        <h2>请选择一个会议任务</h2>
        <p>选择任务后，这里会显示纪要编辑区和右侧原文。</p>
        <button type="button" onClick={onBackToOrganize}>
          返回整理视图
        </button>
      </section>
    );
  }

  const hasDraft = Boolean(job.minutesDraft);
  const activeMinutes = normalizeMinutesDocument(hasDraft ? job.minutesDraft : job.minutes);

  return (
    <section
      className={`document-view-shell${dragState ? " is-resizing" : ""}`}
      aria-label="文档视图"
      style={{ gridTemplateColumns: `minmax(0, 1fr) 8px ${sourceWidth}px` }}
    >
      <DocumentEditor
        value={activeMinutes}
        meta={{
          meetingTitle: job.config?.meetingTitle,
          createdAt: job.createdAt,
          updatedAt: job.updatedAt,
          segmentCount: job.segments?.length || 0,
          outputLanguage: job.config?.outputLanguage,
          status: job.status
        }}
        isDraft={hasDraft}
        isSaving={isSaving}
        onSaveDraft={(draft) => onSaveDraft(job.id, draft)}
        onRestoreOriginal={() => onRestoreOriginal(job.id)}
        onBackToOrganize={onBackToOrganize}
      />
      <div
        className="document-pane-resizer"
        role="separator"
        aria-label="调整文档和原文栏宽度"
        aria-orientation="vertical"
        aria-valuemin={340}
        aria-valuemax={620}
        aria-valuenow={sourceWidth}
        tabIndex={0}
        onPointerDown={(event) => {
          event.preventDefault();
          setDragState({ startX: event.clientX, startWidth: sourceWidth });
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            setSourceWidth((width) => clampNumber(width + 20, 340, 620));
          }
          if (event.key === "ArrowRight") {
            event.preventDefault();
            setSourceWidth((width) => clampNumber(width - 20, 340, 620));
          }
        }}
      />
      <SourceInspector
        jobId={job.id}
        segments={job.segments || []}
        onJumpToSource={(segmentIndex) => onJumpToSource(job.id, segmentIndex)}
        onAiAssist={(action, segmentIndex) => onAiAssist?.(job.id, action, segmentIndex)}
      />
    </section>
  );
}

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
