export type JobStatus = "queued" | "running" | "pausing" | "paused" | "waiting_diarization" | "done" | "failed" | string;

export type SidebarJob = {
  id: string;
  status?: JobStatus;
  progress?: number | null;
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string;
  title?: string;
  name?: string;
  error?: string | { message?: string | null } | null;
  config?: {
    meetingTitle?: string;
  } | null;
  segments?: Array<{
    status?: string;
  }>;
};

type JobListProps = {
  jobs: SidebarJob[];
  selectedJobId?: string | null;
  selectedJobIdsForDelete: string[];
  totalJobs: number;
  filterLabel: string;
  deletingJobs: boolean;
  onSelectJob: (jobId: string) => void;
  onOpenImport: () => void;
  onToggleJobForDelete: (jobId: string, checked: boolean) => void;
  onSelectVisibleJobsForDelete: (jobIds: string[], checked: boolean) => void;
  onDeleteJob: (jobId: string) => void;
  onDeleteSelectedJobs: () => void;
};

export function JobList({
  jobs,
  selectedJobId,
  selectedJobIdsForDelete,
  totalJobs,
  filterLabel,
  deletingJobs,
  onSelectJob,
  onOpenImport,
  onToggleJobForDelete,
  onSelectVisibleJobsForDelete,
  onDeleteJob,
  onDeleteSelectedJobs
}: JobListProps) {
  if (totalJobs === 0) {
    return (
      <div className="job-list-empty" role="status">
        <strong>还没有会议任务</strong>
        <span>导入一段音频后，这里会显示处理进度和结果。</span>
        <button type="button" onClick={onOpenImport}>
          导入音频
        </button>
      </div>
    );
  }

  if (jobs.length === 0) {
    return (
      <div className="job-list-empty" role="status">
        <strong>没有{filterLabel}任务</strong>
        <span>切换筛选条件可以查看其他会议任务。</span>
      </div>
    );
  }

  const deletableJobs = jobs.filter(canDeleteJob);
  const visibleDeletableIds = deletableJobs.map((job) => job.id);
  const selectedVisibleCount = visibleDeletableIds.filter((id) => selectedJobIdsForDelete.includes(id)).length;
  const allVisibleSelected = Boolean(visibleDeletableIds.length && selectedVisibleCount === visibleDeletableIds.length);
  const selectedCount = selectedJobIdsForDelete.length;

  return (
    <div className="job-list-wrap">
      <div className="job-bulk-actions" aria-label="会议批量操作">
        <label>
          <input
            type="checkbox"
            checked={allVisibleSelected}
            disabled={!visibleDeletableIds.length || deletingJobs}
            onChange={(event) => onSelectVisibleJobsForDelete(visibleDeletableIds, event.currentTarget.checked)}
          />
          <span>全选</span>
        </label>
        <button type="button" disabled={!selectedCount || deletingJobs} onClick={onDeleteSelectedJobs}>
          {deletingJobs ? "删除中" : selectedCount ? `删除选中 ${selectedCount}` : "删除选中"}
        </button>
      </div>

      <ol className="job-list" aria-label="会议任务列表">
        {jobs.map((job) => (
          <li key={job.id}>
            <JobListItem
              job={job}
              selected={job.id === selectedJobId}
              checked={selectedJobIdsForDelete.includes(job.id)}
              deletingJobs={deletingJobs}
              onSelectJob={onSelectJob}
              onToggleJobForDelete={onToggleJobForDelete}
              onDeleteJob={onDeleteJob}
            />
          </li>
        ))}
      </ol>
    </div>
  );
}

export default JobList;

type JobListItemProps = {
  job: SidebarJob;
  selected: boolean;
  checked: boolean;
  deletingJobs: boolean;
  onSelectJob: (jobId: string) => void;
  onToggleJobForDelete: (jobId: string, checked: boolean) => void;
  onDeleteJob: (jobId: string) => void;
};

function JobListItem({
  job,
  selected,
  checked,
  deletingJobs,
  onSelectJob,
  onToggleJobForDelete,
  onDeleteJob
}: JobListItemProps) {
  const title = getJobTitle(job);
  const progress = clampProgress(job.progress);
  const status = job.status || "queued";
  const error = getErrorMessage(job.error);
  const timeLabel = formatJobTime(job);
  const segmentText = getSegmentText(job);
  const canDelete = canDeleteJob(job);

  return (
    <div
      className={`job-list-item is-${getStatusTone(status)}${selected ? " is-selected" : ""}`}
      aria-current={selected ? "true" : undefined}
    >
      <input
        className="job-select-checkbox"
        type="checkbox"
        checked={checked}
        disabled={!canDelete || deletingJobs}
        aria-label={`选择 ${title}`}
        onChange={(event) => onToggleJobForDelete(job.id, event.currentTarget.checked)}
      />
      <button className="job-item-main" type="button" onClick={() => onSelectJob(job.id)}>
        <span className="job-item-header">
          <strong title={title}>{title}</strong>
          <span className="job-status-dot" aria-label={statusText(status)} />
        </span>

        <span className="job-item-meta">
          <span>{timeLabel}</span>
          <span>{statusText(status)}</span>
        </span>

        {status !== "done" ? (
          <span className="job-progress-row" aria-label={`进度 ${progress}%`}>
            <span className="job-progress-bar">
              <span style={{ width: `${progress}%` }} />
            </span>
            <span>{progress}%</span>
          </span>
        ) : null}

        {segmentText ? <span className="job-item-detail">{segmentText}</span> : null}
        {error ? <span className="job-item-error">{error}</span> : null}
      </button>
      <button
        className="job-delete-button"
        type="button"
        disabled={!canDelete || deletingJobs}
        title={canDelete ? "删除会议任务" : "处理中任务不能删除"}
        aria-label={`删除 ${title}`}
        onClick={() => onDeleteJob(job.id)}
      >
        删除
      </button>
    </div>
  );
}

export function getJobTitle(job: SidebarJob) {
  return job.title || job.name || job.config?.meetingTitle || `会议任务 ${job.id.slice(0, 8)}`;
}

function getSegmentText(job: SidebarJob) {
  if (!job.segments?.length) {
    return "";
  }

  const done = job.segments.filter((segment) => segment.status === "done").length;
  return `${done}/${job.segments.length} 个片段完成`;
}

function getErrorMessage(error: SidebarJob["error"]) {
  if (!error) {
    return "";
  }

  if (typeof error === "string") {
    return error;
  }

  return error.message || "";
}

function formatJobTime(job: SidebarJob) {
  const value = job.updatedAt || job.completedAt || job.createdAt;
  if (!value) {
    return "时间未知";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function clampProgress(value?: number | null) {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(100, Math.round(Number(value))));
}

function statusText(status?: string) {
  const texts: Record<string, string> = {
    queued: "排队中",
    running: "处理中",
    pausing: "暂停中",
    paused: "已暂停",
    waiting_diarization: "等待说话人",
    done: "已完成",
    failed: "失败"
  };

  return texts[status || ""] || status || "等待中";
}

function getStatusTone(status?: string) {
  if (status === "done") {
    return "done";
  }

  if (status === "failed") {
    return "failed";
  }

  if (status === "queued" || status === "paused") {
    return "waiting";
  }

  return "active";
}

function canDeleteJob(job: SidebarJob) {
  return !["queued", "running", "pausing", "waiting_diarization"].includes(job.status || "");
}
