import { useEffect, useState } from "react";
import { createMediaRange, deleteMediaRange, rebuildMediaDetection, updateMediaRange } from "../api";
import type { JobSummary, MediaCandidate, MediaRange } from "../types";

export function MediaDetectionPanel({
  job,
  onUpdated,
  onError
}: {
  job: JobSummary;
  onUpdated: (job: JobSummary) => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [manualStart, setManualStart] = useState(0);
  const [manualEnd, setManualEnd] = useState(10);
  const [drafts, setDrafts] = useState<Record<string, { start: number; end: number }>>({});
  const detection = job.mediaDetection || { status: "disabled", candidates: [], ranges: [] };

  useEffect(() => {
    const next: Record<string, { start: number; end: number }> = {};
    for (const item of [...(detection.candidates || []), ...(detection.ranges || [])]) {
      const id = "candidateId" in item ? item.candidateId : item.rangeId;
      if (id) next[id] = { start: Number(item.start), end: Number(item.end) };
    }
    setDrafts(next);
  }, [job.id, job.updatedAt]);

  if (!job.config?.containsPlayedMedia && detection.status === "disabled") return null;

  async function run(action: () => Promise<JobSummary>) {
    setBusy(true);
    try {
      onUpdated(await action());
    } catch (error) {
      onError(error instanceof Error ? error.message : "媒体范围操作失败。");
    } finally {
      setBusy(false);
    }
  }

  function edit(id: string, field: "start" | "end", value: number) {
    setDrafts((current) => ({
      ...current,
      [id]: { ...(current[id] || { start: 0, end: 0 }), [field]: value }
    }));
  }

  return (
    <details className="media-detection-panel" open>
      <summary>播放内容标记</summary>
      <div className="media-detection-toolbar">
        <p>程序只生成候选。确认或手工新增后，原始声学 speaker 会保留，显示标签改为“媒体内容”。</p>
        <button type="button" disabled={busy} onClick={() => run(() => rebuildMediaDetection(job.id))}>重新生成候选</button>
      </div>

      {(detection.candidates || []).map((candidate) => (
        <CandidateRow
          key={candidate.candidateId}
          jobId={job.id}
          candidate={candidate}
          draft={drafts[candidate.candidateId] || candidate}
          busy={busy}
          onEdit={edit}
          onConfirm={() => run(() => createMediaRange(job.id, {
            candidateId: candidate.candidateId,
            start: drafts[candidate.candidateId]?.start ?? candidate.start,
            end: drafts[candidate.candidateId]?.end ?? candidate.end
          }))}
          onReject={() => run(() => createMediaRange(job.id, { candidateId: candidate.candidateId, action: "reject" }))}
        />
      ))}

      {(detection.ranges || []).map((range) => (
        <RangeRow
          key={range.rangeId}
          range={range}
          draft={drafts[range.rangeId] || range}
          busy={busy}
          onEdit={edit}
          onSave={() => run(() => updateMediaRange(job.id, range.rangeId, drafts[range.rangeId] || range))}
          onDelete={() => run(() => deleteMediaRange(job.id, range.rangeId))}
        />
      ))}

      <div className="media-range-row is-manual">
        <span>手工新增</span>
        <TimeInput value={manualStart} onChange={setManualStart} />
        <span>至</span>
        <TimeInput value={manualEnd} onChange={setManualEnd} />
        <button type="button" disabled={busy} onClick={() => run(() => createMediaRange(job.id, { start: manualStart, end: manualEnd }))}>新增</button>
      </div>
    </details>
  );
}

function CandidateRow({
  jobId,
  candidate,
  draft,
  busy,
  onEdit,
  onConfirm,
  onReject
}: {
  jobId: string;
  candidate: MediaCandidate;
  draft: { start: number; end: number };
  busy: boolean;
  onEdit: (id: string, field: "start" | "end", value: number) => void;
  onConfirm: () => void;
  onReject: () => void;
}) {
  return (
    <div className="media-range-row">
      <audio controls preload="none" src={`/api/jobs/${encodeURIComponent(jobId)}/audio#t=${draft.start},${draft.end}`} />
      <TimeInput value={draft.start} onChange={(value) => onEdit(candidate.candidateId, "start", value)} />
      <span>至</span>
      <TimeInput value={draft.end} onChange={(value) => onEdit(candidate.candidateId, "end", value)} />
      <small>{candidate.confidence || "low"} · {(candidate.signals || []).join("、") || "候选"}</small>
      {candidate.status === "pending" ? (
        <>
          <button type="button" disabled={busy} onClick={onConfirm}>确认</button>
          <button type="button" disabled={busy} onClick={onReject}>拒绝</button>
        </>
      ) : <span>{candidate.status === "confirmed" ? "已确认" : "已拒绝"}</span>}
    </div>
  );
}

function RangeRow({
  range,
  draft,
  busy,
  onEdit,
  onSave,
  onDelete
}: {
  range: MediaRange;
  draft: { start: number; end: number };
  busy: boolean;
  onEdit: (id: string, field: "start" | "end", value: number) => void;
  onSave: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="media-range-row is-confirmed">
      <span>媒体内容</span>
      <TimeInput value={draft.start} onChange={(value) => onEdit(range.rangeId, "start", value)} />
      <span>至</span>
      <TimeInput value={draft.end} onChange={(value) => onEdit(range.rangeId, "end", value)} />
      <button type="button" disabled={busy} onClick={onSave}>保存</button>
      <button type="button" disabled={busy} onClick={onDelete}>删除</button>
    </div>
  );
}

function TimeInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return <input aria-label="秒数" type="number" min="0" step="0.1" value={Number.isFinite(value) ? value : 0} onChange={(event) => onChange(Number(event.currentTarget.value))} />;
}
