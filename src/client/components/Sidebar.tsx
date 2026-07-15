import { BrandMark } from "./BrandMark";
import { JobList, type SidebarJob } from "./JobList";

export type JobFilter = "all" | "processing" | "active" | "done" | "failed";

type SidebarProps = {
  jobs: SidebarJob[];
  selectedJobId?: string | null;
  filter: JobFilter;
  onFilterChange: (filter: JobFilter) => void;
  onSelectJob: (jobId: string) => void;
  onOpenImport: () => void;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
  selectedJobIdsForDelete: string[];
  deletingJobs: boolean;
  onToggleJobForDelete: (jobId: string, checked: boolean) => void;
  onSelectVisibleJobsForDelete: (jobIds: string[], checked: boolean) => void;
  onDeleteJob: (jobId: string) => void;
  onDeleteSelectedJobs: () => void;
};

const FILTERS: Array<{ value: JobFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "processing", label: "处理中" },
  { value: "done", label: "已完成" },
  { value: "failed", label: "失败" }
];

export function Sidebar({
  jobs,
  selectedJobId,
  filter,
  onFilterChange,
  onSelectJob,
  onOpenImport,
  onOpenSettings,
  onOpenAbout,
  selectedJobIdsForDelete,
  deletingJobs,
  onToggleJobForDelete,
  onSelectVisibleJobsForDelete,
  onDeleteJob,
  onDeleteSelectedJobs
}: SidebarProps) {
  const normalizedFilter = filter === "active" ? "processing" : filter;
  const filteredJobs = jobs.filter((job) => matchesFilter(job, filter));
  const filterLabel = FILTERS.find((item) => item.value === normalizedFilter)?.label || "当前筛选";
  const completedCount = jobs.filter((job) => job.status === "done").length;
  const processingCount = jobs.filter((job) => job.status !== "done" && job.status !== "failed").length;
  const failedCount = jobs.filter((job) => job.status === "failed").length;

  return (
    <aside className="workspace-sidebar" aria-label="会议任务工作台">
      <div className="sidebar-brand">
        <span className="sidebar-project-mark" aria-hidden="true">
          <BrandMark />
        </span>
        <strong>会议库</strong>
      </div>

      <section className="sidebar-primary-actions" aria-label="主要操作">
        <button className="sidebar-record-button" type="button" onClick={onOpenImport}>
          导入音频
        </button>
      </section>

      <section className="sidebar-section" aria-labelledby="meeting-library-title">
        <div className="sidebar-section-title">
          <h2 id="meeting-library-title">会议库</h2>
        </div>
        <nav className="library-list" aria-label="会议库分类">
          <LibraryItem label="全部会议" count={jobs.length} active={normalizedFilter === "all"} onClick={() => onFilterChange("all")} />
          <LibraryItem label="处理中" count={processingCount} active={normalizedFilter === "processing"} onClick={() => onFilterChange("processing")} />
          <LibraryItem label="已完成" count={completedCount} active={normalizedFilter === "done"} onClick={() => onFilterChange("done")} />
          <LibraryItem label="失败任务" count={failedCount} active={normalizedFilter === "failed"} onClick={() => onFilterChange("failed")} />
        </nav>
      </section>

      <section className="sidebar-section sidebar-job-section" aria-labelledby="meeting-jobs-title">
        <div className="sidebar-section-title">
          <h2 id="meeting-jobs-title">最近会议</h2>
          <span>{filteredJobs.length}/{jobs.length}</span>
        </div>
        <JobList
          jobs={filteredJobs}
          selectedJobId={selectedJobId}
          selectedJobIdsForDelete={selectedJobIdsForDelete}
          totalJobs={jobs.length}
          filterLabel={filterLabel}
          deletingJobs={deletingJobs}
          onSelectJob={onSelectJob}
          onOpenImport={onOpenImport}
          onToggleJobForDelete={onToggleJobForDelete}
          onSelectVisibleJobsForDelete={onSelectVisibleJobsForDelete}
          onDeleteJob={onDeleteJob}
          onDeleteSelectedJobs={onDeleteSelectedJobs}
        />
      </section>

      <nav className="sidebar-footer" aria-label="应用入口">
        <button type="button" onClick={onOpenSettings}>
          <span className="sidebar-footer-icon is-settings" aria-hidden="true" />
          设置
        </button>
        <button type="button" onClick={onOpenAbout}>
          <span className="sidebar-footer-icon is-about" aria-hidden="true" />
          关于
        </button>
      </nav>
    </aside>
  );
}

export default Sidebar;

function LibraryItem({
  label,
  count,
  active,
  onClick
}: {
  label: string;
  count: number;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button className={`library-item${active ? " is-active" : ""}`} type="button" onClick={onClick}>
      <span>{label}</span>
      <strong>{count}</strong>
    </button>
  );
}

function matchesFilter(job: SidebarJob, filter: JobFilter) {
  if (filter === "all") {
    return true;
  }

  if (filter === "done") {
    return job.status === "done";
  }

  if (filter === "failed") {
    return job.status === "failed";
  }

  return job.status !== "done" && job.status !== "failed";
}
