import { useCallback, useEffect, useRef, useState } from "react";
import {
  createJob,
  deleteJob,
  deleteJobs,
  deleteMinutesDraft,
  getJob,
  getCapabilities,
  getSettings,
  listJobs,
  pauseJob,
  retryJobStage,
  revertOrganizedTranscript,
  resumeJob,
  saveMinutesDraft,
  saveSettings,
  updateSpeakers,
  updateSpeakerTurn
} from "./api";
import { AboutDialog } from "./components/AboutDialog";
import { DocumentView } from "./components/DocumentView";
import type { MinutesDocument } from "./components/DocumentEditor";
import { ImportDialog } from "./components/ImportDialog";
import { MediaDetectionPanel } from "./components/MediaDetectionPanel";
import type { MinutesResult } from "./components/MinutesCards";
import { OrganizeView } from "./components/OrganizeView";
import { SettingsPanel, type SettingsSavePayload } from "./components/SettingsPanel";
import { Sidebar, type JobFilter } from "./components/Sidebar";
import type { TimeRange } from "./components/TranscriptTimeline";
import { Button, EmptyState, SegmentedControl } from "./components/ui";
import type { AppSettings, JobSegment, JobSummary, MinutesDraft } from "./types";
import type { AppCapabilities } from "./api";

type WorkspaceMode = "organize" | "document";
type MainView = "workspace" | "settings";

const APP_VERSION = "0.1.0";
const POLL_INTERVAL_MS = 1800;

const workspaceModeOptions = [
  { label: "整理视图", value: "organize" },
  { label: "文档视图", value: "document" }
] satisfies Array<{ label: string; value: WorkspaceMode }>;

export function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [capabilities, setCapabilities] = useState<AppCapabilities | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [currentJob, setCurrentJob] = useState<JobSummary | null>(null);
  const [mainView, setMainView] = useState<MainView>("workspace");
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("organize");
  const [filter, setFilter] = useState<JobFilter>("all");
  const [importOpen, setImportOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [submittingImport, setSubmittingImport] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [transcriptSearch, setTranscriptSearch] = useState("");
  const [focusedSegmentIndex, setFocusedSegmentIndex] = useState<number | null>(null);
  const [focusedTimeRange, setFocusedTimeRange] = useState<TimeRange | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(230);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [selectedJobIdsForDelete, setSelectedJobIdsForDelete] = useState<string[]>([]);
  const [deletingJobs, setDeletingJobs] = useState(false);
  const deletedJobIdsRef = useRef(new Set<string>());

  const refreshJobs = useCallback(async (preferredJobId?: string | null) => {
    const nextJobs = await listJobs();
    setJobs(nextJobs);

    const nextSelectedId = pickSelectedJobId(nextJobs, preferredJobId);
    setSelectedJobId(nextSelectedId);

    if (!nextSelectedId) {
      setCurrentJob(null);
      return null;
    }

    const nextJob = await getJob(nextSelectedId);
    setCurrentJob(nextJob);
    setJobs((current) => mergeJobIntoList(current, nextJob));
    return nextJob;
  }, []);

  const refreshSettings = useCallback(async () => {
    const nextSettings = await getSettings();
    setSettings(nextSettings);
    return nextSettings;
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadInitialData() {
      setLoading(true);
      setLoadError(null);
      try {
        const [nextSettings, nextJobs, nextCapabilities] = await Promise.all([getSettings(), listJobs(), getCapabilities()]);
        if (cancelled) return;

        setSettings(nextSettings);
        setCapabilities(nextCapabilities);
        setJobs(nextJobs);

        const nextSelectedId = pickSelectedJobId(nextJobs);
        setSelectedJobId(nextSelectedId);

        if (nextSelectedId) {
          const nextJob = await getJob(nextSelectedId);
          if (!cancelled) {
            setCurrentJob(nextJob);
            setJobs((current) => mergeJobIntoList(current, nextJob));
          }
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError(errorMessage(error));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadInitialData();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!currentJob || !shouldPollJob(currentJob)) {
      return undefined;
    }

    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const nextJob = await getJob(currentJob.id);
        if (cancelled) return;

        setCurrentJob(nextJob);
        setJobs((current) => mergeJobIntoList(current, nextJob));
      } catch (error) {
        if (!cancelled) {
          if (currentJob && deletedJobIdsRef.current.has(currentJob.id) && isHttpStatus(error, 404)) {
            return;
          }
          setLoadError(errorMessage(error));
        }
      }
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [currentJob]);

  useEffect(() => {
    if (!currentJob || !shouldPollJob(currentJob) || typeof EventSource === "undefined") return undefined;
    const source = new EventSource(`/api/jobs/${encodeURIComponent(currentJob.id)}/events`);
    const applyEvent = (event: MessageEvent<string>) => {
      try {
        const nextJob = JSON.parse(event.data) as JobSummary;
        setCurrentJob((value) => value?.id === nextJob.id ? nextJob : value);
        setJobs((current) => mergeJobIntoList(current, nextJob));
      } catch {
        // Polling remains available if an event frame is incomplete.
      }
    };
    source.addEventListener("snapshot", applyEvent as EventListener);
    source.addEventListener("job.updated", applyEvent as EventListener);
    return () => source.close();
  }, [currentJob?.id, currentJob?.status]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!resizingSidebar) return undefined;

    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    function handlePointerMove(event: PointerEvent) {
      setSidebarWidth(clampNumber(event.clientX, 230, 360));
    }

    function handlePointerUp() {
      setResizingSidebar(false);
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);

    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [resizingSidebar]);

  async function handleSelectJob(jobId: string) {
    setSelectedJobId(jobId);
    setMainView("workspace");
    setLoadError(null);
    try {
      const nextJob = await getJob(jobId);
      setCurrentJob(nextJob);
      setJobs((current) => mergeJobIntoList(current, nextJob));
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  async function handleImport(formData: FormData) {
    setSubmittingImport(true);
    setImportError(null);
    setLoadError(null);

    try {
      const job = await createJob(formData);
      setImportOpen(false);
      setMainView("workspace");
      setWorkspaceMode("organize");
      setSelectedJobId(job.id);
      setCurrentJob(job);
      setJobs((current) => mergeJobIntoList(current, job));
      setToast("任务已创建，开始处理录音。");
    } catch (error) {
      setImportError(errorMessage(error));
    } finally {
      setSubmittingImport(false);
    }
  }

  async function handlePause() {
    if (!currentJob) return;
    try {
      const nextJob = await pauseJob(currentJob.id);
      setCurrentJob(nextJob);
      setJobs((current) => mergeJobIntoList(current, nextJob));
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  async function handleResume() {
    if (!currentJob) return;
    try {
      const nextJob = await resumeJob(currentJob.id);
      setCurrentJob(nextJob);
      setJobs((current) => mergeJobIntoList(current, nextJob));
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  async function handleRetryStage(stage: string) {
    if (!currentJob) return;
    try {
      const nextJob = await retryJobStage(currentJob.id, stage);
      setCurrentJob(nextJob);
      setJobs((current) => mergeJobIntoList(current, nextJob));
      setToast("已开始重试失败阶段。");
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  async function handleRevertOrganized(revisionId: string) {
    if (!currentJob) return;
    try {
      const nextJob = await revertOrganizedTranscript(currentJob.id, revisionId);
      setCurrentJob(nextJob);
      setJobs((current) => mergeJobIntoList(current, nextJob));
      setToast("已切换整理稿版本。");
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  async function handleReviewSpeakerTurn(
    turnId: string,
    action: "assign" | "confirm" | "reset",
    speakerId?: string
  ) {
    if (!currentJob) return;
    try {
      const nextJob = await updateSpeakerTurn(currentJob.id, turnId, action, speakerId);
      setCurrentJob(nextJob);
      setJobs((current) => mergeJobIntoList(current, nextJob));
      setToast(action === "assign" ? "说话人已修改。" : action === "confirm" ? "当前标签已确认。" : "已恢复整理结果。");
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  async function handleSpeakerOperation(action: "merge" | "swap", firstSpeakerId: string, secondSpeakerId: string) {
    if (!currentJob) return;
    try {
      const nextJob = await updateSpeakers(currentJob.id, action, firstSpeakerId, secondSpeakerId);
      setCurrentJob(nextJob);
      setJobs((current) => mergeJobIntoList(current, nextJob));
      setToast(action === "merge" ? "说话人已合并。" : "说话人已互换。");
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }

  async function handleSaveSettings(payload: SettingsSavePayload) {
    setSavingSettings(true);
    setSettingsMessage("正在保存设置...");
    try {
      const nextSettings = await saveSettings(payload);
      setSettings(nextSettings);
      setSettingsMessage("已保存到 data/app-settings.json。");
      setToast("设置已保存。");
    } catch (error) {
      setSettingsMessage(errorMessage(error));
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleReloadSettings() {
    setSettingsMessage("正在读取设置...");
    try {
      await refreshSettings();
      setSettingsMessage("已重新读取设置。");
    } catch (error) {
      setSettingsMessage(errorMessage(error));
    }
  }

  async function handleSaveDraft(jobId: string, draft: MinutesDocument) {
    setSavingDraft(true);
    try {
      const nextJob = await saveMinutesDraft(jobId, draft as unknown as MinutesDraft);
      setCurrentJob(nextJob);
      setJobs((current) => mergeJobIntoList(current, nextJob));
      setToast("编辑稿已保存。");
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleRestoreOriginal(jobId: string) {
    setSavingDraft(true);
    try {
      const nextJob = await deleteMinutesDraft(jobId);
      setCurrentJob(nextJob);
      setJobs((current) => mergeJobIntoList(current, nextJob));
      setToast("已恢复 AI 原稿。");
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleDeleteJob(jobId: string) {
    const job = jobs.find((item) => item.id === jobId);
    const title = job?.config?.meetingTitle || `会议任务 ${jobId.slice(0, 8)}`;
    if (!window.confirm(`确定删除“${title}”吗？原始音频、切片、模型响应和导出文件都会删除。`)) {
      return;
    }

    await performDeleteJobs([jobId]);
  }

  async function handleDeleteSelectedJobs() {
    if (!selectedJobIdsForDelete.length) return;
    if (!window.confirm(`确定删除选中的 ${selectedJobIdsForDelete.length} 个会议任务吗？原始音频、切片、模型响应和导出文件都会删除。`)) {
      return;
    }

    await performDeleteJobs(selectedJobIdsForDelete);
  }

  async function performDeleteJobs(jobIds: string[]) {
    const uniqueJobIds = [...new Set(jobIds.filter(Boolean))];
    if (!uniqueJobIds.length) return;

    setDeletingJobs(true);
    setLoadError(null);
    try {
      const result = uniqueJobIds.length === 1 ? await deleteJob(uniqueJobIds[0]) : await deleteJobs(uniqueJobIds);
      for (const jobId of result.deletedJobIds) {
        deletedJobIdsRef.current.add(jobId);
      }
      const preferredJobId = applyDeletedJobs(result.deletedJobIds);
      setSelectedJobIdsForDelete((current) => current.filter((id) => !result.deletedJobIds.includes(id)));

      if (result.failed.length) {
        const message = result.failed.map((item) => `${item.id.slice(0, 8)}：${item.error}`).join("；");
        setLoadError(`部分任务未删除：${message}`);
      }

      if (result.deletedJobIds.length) {
        setToast(`已删除 ${result.deletedJobIds.length} 个会议任务。`);
        await refreshJobs(preferredJobId);
      }
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setDeletingJobs(false);
    }
  }

  function applyDeletedJobs(deletedJobIds: string[]) {
    if (!deletedJobIds.length) return currentJob?.id || selectedJobId || null;

    const nextJobs = jobs.filter((job) => !deletedJobIds.includes(job.id));
    setJobs(nextJobs);

    if (currentJob && deletedJobIds.includes(currentJob.id)) {
      const nextSelectedId = pickSelectedJobId(nextJobs);
      setSelectedJobId(nextSelectedId);
      setCurrentJob(null);
      return nextSelectedId;
    }

    return selectedJobId && nextJobs.some((job) => job.id === selectedJobId)
      ? selectedJobId
      : pickSelectedJobId(nextJobs);
  }

  function handleToggleJobForDelete(jobId: string, checked: boolean) {
    setSelectedJobIdsForDelete((current) => {
      if (checked) {
        return current.includes(jobId) ? current : [...current, jobId];
      }
      return current.filter((id) => id !== jobId);
    });
  }

  function handleSelectVisibleJobsForDelete(jobIds: string[], checked: boolean) {
    setSelectedJobIdsForDelete((current) => {
      if (!checked) {
        return current.filter((id) => !jobIds.includes(id));
      }
      const next = new Set(current);
      for (const jobId of jobIds) {
        next.add(jobId);
      }
      return [...next];
    });
  }

  async function handleCopyTranscript() {
    if (!currentJob) return;

    const text = buildTranscriptText(currentJob);
    if (!text.trim()) {
      setToast("当前还没有可复制的转写内容。");
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
      setToast("转写已复制。");
    } catch {
      setToast("浏览器没有开放剪贴板权限，请手动选择复制。");
    }
  }

  function handleJumpToTimeRange(timeRange: TimeRange) {
    const segmentIndex = findSegmentIndexByTimeRange(currentJob?.segments || [], timeRange);
    jumpToOrganizeSegment(segmentIndex, timeRange);
  }

  function handleJumpFromDocument(jobId: string, segmentIndex?: number) {
    if (jobId !== currentJob?.id) {
      void handleSelectJob(jobId);
    }
    const segment = currentJob?.segments?.[Number(segmentIndex)];
    jumpToOrganizeSegment(segmentIndex ?? null, segment?.timeRange || null);
  }

  function jumpToOrganizeSegment(segmentIndex?: number | null, timeRange?: TimeRange | null) {
    setMainView("workspace");
    setWorkspaceMode("organize");
    setFocusedSegmentIndex(segmentIndex ?? null);
    setFocusedTimeRange(timeRange ?? null);
    setTranscriptSearch(segmentIndex === null || segmentIndex === undefined ? formatTimeRangeForSearch(timeRange) : "");
    window.setTimeout(() => {
      if (segmentIndex !== null && segmentIndex !== undefined) {
        document.getElementById(`transcript-segment-${segmentIndex}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }, 60);
  }

  function handleAiAssist(jobId: string, action: "summarize" | "find-actions" | "check-risks", segmentIndex?: number) {
    const label = {
      summarize: "重整摘要",
      "find-actions": "查找行动项",
      "check-risks": "检查风险"
    }[action];
    setToast(segmentIndex === undefined ? `${label}会在后续接入。` : `${label}：片段 ${segmentIndex + 1} 会在后续接入。`);
    if (jobId !== currentJob?.id) {
      void handleSelectJob(jobId);
    }
  }

  const activeMinutes = (currentJob?.minutesDraft || currentJob?.minutes || null) as MinutesResult | null;

  function applyUpdatedJob(job: JobSummary) {
    setCurrentJob(job);
    setJobs((current) => mergeJobIntoList(current, job));
  }

  return (
    <main className="app-shell">
      <DesktopTitleBar
        mainView={mainView}
        workspaceMode={workspaceMode}
        currentJob={currentJob}
        onModeChange={setWorkspaceMode}
        onOpenImport={() => setImportOpen(true)}
        onOpenSettings={() => setMainView("settings")}
        onOpenAbout={() => setAboutOpen(true)}
      />

      <section
        className={`app-body${resizingSidebar ? " is-resizing" : ""}`}
        style={{ gridTemplateColumns: `${sidebarWidth}px 8px minmax(0, 1fr)` }}
      >
        <Sidebar
          jobs={jobs}
          selectedJobId={selectedJobId}
          filter={filter}
          onFilterChange={setFilter}
          onSelectJob={handleSelectJob}
          onOpenImport={() => setImportOpen(true)}
          onOpenSettings={() => setMainView("settings")}
          onOpenAbout={() => setAboutOpen(true)}
          selectedJobIdsForDelete={selectedJobIdsForDelete}
          deletingJobs={deletingJobs}
          onToggleJobForDelete={handleToggleJobForDelete}
          onSelectVisibleJobsForDelete={handleSelectVisibleJobsForDelete}
          onDeleteJob={handleDeleteJob}
          onDeleteSelectedJobs={handleDeleteSelectedJobs}
        />

        <div
          className="app-resizer"
          role="separator"
          aria-label="调整会议库宽度"
          aria-orientation="vertical"
          aria-valuemin={230}
          aria-valuemax={360}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          onPointerDown={(event) => {
            event.preventDefault();
            setResizingSidebar(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              setSidebarWidth((width) => clampNumber(width - 16, 230, 360));
            }
            if (event.key === "ArrowRight") {
              event.preventDefault();
              setSidebarWidth((width) => clampNumber(width + 16, 230, 360));
            }
          }}
        />

        <section className={`workspace-main is-${mainView}-view${loadError ? " has-alert" : ""}`} aria-label="会议纪要工作区">
        {mainView === "settings" ? (
          <header className="workspace-main-header">
            <div className="workspace-title-block">
              <div className="workspace-title-row">
                <h1>设置</h1>
              </div>
            </div>

            <div className="workspace-header-actions">
              <Button variant="secondary" onClick={() => setMainView("workspace")}>
                返回工作台
              </Button>
            </div>
          </header>
        ) : null}

        {loadError ? (
          <div className="app-alert" role="alert">
            {loadError}
          </div>
        ) : null}

        <section className="workspace-content">
          {loading ? (
            <EmptyState title="正在读取本地任务" description="稍等一下，前端正在从 Express API 读取设置和任务列表。" icon="…" />
          ) : mainView === "settings" ? (
            <SettingsPanel
              settings={settings}
              saving={savingSettings}
              saveMessage={settingsMessage}
              onSaveSettings={handleSaveSettings}
              onReloadSettings={handleReloadSettings}
              onOpenImport={() => setImportOpen(true)}
            />
          ) : currentJob ? (
            workspaceMode === "organize" ? (
              <>
              <MediaDetectionPanel job={currentJob} onUpdated={applyUpdatedJob} onError={setLoadError} />
              <OrganizeView
                jobId={currentJob.id}
                createdAt={currentJob.createdAt}
                meetingTitle={currentJob.config?.meetingTitle}
                outputLanguage={currentJob.config?.outputLanguage}
                status={currentJob.status}
                phase={currentJob.phase}
                progress={currentJob.progress}
                logs={currentJob.log}
                error={currentJob.error}
                diarizationStatus={currentJob.diarizationStatus}
                transcriptOrganization={currentJob.transcriptOrganization}
                stages={currentJob.stages}
                metrics={currentJob.metrics}
                organizedTranscript={currentJob.organizedTranscript}
                segments={currentJob.segments || []}
                minutes={activeMinutes}
                transcriptSearch={transcriptSearch}
                focusedSegmentIndex={focusedSegmentIndex}
                focusedTimeRange={focusedTimeRange}
                onTranscriptSearchChange={(value) => {
                  setTranscriptSearch(value);
                  setFocusedSegmentIndex(null);
                  setFocusedTimeRange(null);
                }}
                onCopyTranscript={handleCopyTranscript}
                onPause={handlePause}
                onResume={handleResume}
                onRetryStage={handleRetryStage}
                onRevertOrganized={handleRevertOrganized}
                onJumpToSource={handleJumpToTimeRange}
                onNotice={setToast}
                onReviewSpeakerTurn={handleReviewSpeakerTurn}
                onSpeakerOperation={handleSpeakerOperation}
              />
              </>
            ) : (
              <DocumentView
                job={currentJob}
                isSaving={savingDraft}
                onSaveDraft={handleSaveDraft}
                onRestoreOriginal={handleRestoreOriginal}
                onBackToOrganize={() => setWorkspaceMode("organize")}
                onJumpToSource={handleJumpFromDocument}
                onAiAssist={handleAiAssist}
              />
            )
          ) : (
            <EmptyState
              title="还没有会议任务"
              description="导入一段会议录音后，这里会显示处理进度、转写时间线和可编辑纪要。"
              icon="+"
              action={<Button variant="primary" onClick={() => setImportOpen(true)}>导入音频</Button>}
            />
          )}
        </section>
      </section>
      </section>

      <ImportDialog
        open={importOpen}
        defaults={settings}
        capabilities={capabilities}
        submitting={submittingImport}
        error={importError}
        onClose={() => {
          if (!submittingImport) {
            setImportOpen(false);
            setImportError(null);
          }
        }}
        onSubmit={handleImport}
      />
      <AboutDialog open={aboutOpen} version={APP_VERSION} onClose={() => setAboutOpen(false)} />
      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </main>
  );
}

function DesktopTitleBar({
  mainView,
  workspaceMode,
  currentJob,
  onModeChange,
  onOpenImport,
  onOpenSettings,
  onOpenAbout
}: {
  mainView: MainView;
  workspaceMode: WorkspaceMode;
  currentJob: JobSummary | null;
  onModeChange: (mode: WorkspaceMode) => void;
  onOpenImport: () => void;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="desktop-titlebar" aria-label="应用工具栏">
      <div className="desktop-title">MeetQuill</div>
      <div className="desktop-center-controls">
        {mainView === "workspace" ? (
          <SegmentedControl
            label="工作视图"
            options={workspaceModeOptions}
            value={workspaceMode}
            onChange={onModeChange}
          />
        ) : null}
      </div>
      <div className="desktop-actions">
        <Button variant="secondary" onClick={onOpenImport}>导入音频</Button>
        <ExportShortcut job={currentJob} />
        <div className="desktop-more-wrap">
          <button
            className="more-button"
            type="button"
            aria-label="更多操作"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            更多
          </button>
          {menuOpen ? (
            <div className="desktop-more-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenSettings();
                }}
              >
                设置
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenAbout();
                }}
              >
                关于
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}

function ExportShortcut({ job }: { job: JobSummary | null }) {
  const enabled = Boolean(job?.files?.minutes);
  return enabled && job ? (
    <a className="export-shortcut" href={`/api/jobs/${encodeURIComponent(job.id)}/files/minutes`}>
      导出
    </a>
  ) : (
    <span className="export-shortcut is-disabled" aria-disabled="true">
      导出
    </span>
  );
}

function pickSelectedJobId(jobs: JobSummary[], preferredJobId?: string | null) {
  if (preferredJobId && jobs.some((job) => job.id === preferredJobId)) {
    return preferredJobId;
  }
  return jobs[0]?.id || null;
}

function mergeJobIntoList(jobs: JobSummary[], job: JobSummary) {
  const existingIndex = jobs.findIndex((item) => item.id === job.id);
  if (existingIndex < 0) {
    return [job, ...jobs].sort(sortJobsByCreatedAt);
  }

  const nextJobs = [...jobs];
  nextJobs[existingIndex] = job;
  return nextJobs.sort(sortJobsByCreatedAt);
}

function sortJobsByCreatedAt(a: JobSummary, b: JobSummary) {
  return b.createdAt.localeCompare(a.createdAt);
}

function shouldPollJob(job: JobSummary) {
  return !["done", "partial", "failed"].includes(job.status || "");
}

function formatFullDate(value?: string) {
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

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "请求失败。";
}

function isHttpStatus(error: unknown, status: number) {
  return Boolean(error && typeof error === "object" && "status" in error && (error as { status?: number }).status === status);
}

function buildTranscriptText(job: JobSummary) {
  return (job.segments || [])
    .map((segment) => {
      const title = `片段 ${segment.index + 1} ${segment.timeRange || ""}`.trim();
      const turns = (segment.speakerTurns || [])
        .filter((turn) => turn.text?.trim())
        .map((turn) => `${turn.label || turn.speaker || "说话人未定"}：${turn.text}`)
        .join("\n");
      return [title, turns || segment.transcript || ""].filter(Boolean).join("\n");
    })
    .filter(Boolean)
    .join("\n\n");
}

function findSegmentIndexByTimeRange(segments: JobSegment[], timeRange: TimeRange) {
  const label = formatTimeRangeForSearch(timeRange);
  const parsedTarget = parseRange(label);

  if (parsedTarget) {
    const matched = segments.find((segment) => {
      const parsedSegment = parseRange(segment.timeRange || "");
      return parsedSegment ? rangesOverlap(parsedSegment, parsedTarget) : false;
    });
    if (matched) return matched.index;
  }

  const exact = segments.find((segment) => segment.timeRange === label);
  return exact?.index ?? null;
}

function formatTimeRangeForSearch(timeRange?: TimeRange | null) {
  if (!timeRange) return "";
  if (typeof timeRange === "string") return timeRange;
  if (timeRange.label) return timeRange.label;
  if (Number.isFinite(Number(timeRange.start)) && Number.isFinite(Number(timeRange.end))) {
    return `${formatSeconds(Number(timeRange.start))}-${formatSeconds(Number(timeRange.end))}`;
  }
  return "";
}

function parseRange(value: string) {
  const [start, end] = value.split("-").map((part) => part.trim());
  const startSeconds = parseTimestamp(start);
  const endSeconds = parseTimestamp(end);
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) {
    return null;
  }
  return {
    start: startSeconds,
    end: endSeconds
  };
}

function rangesOverlap(a: { start: number; end: number }, b: { start: number; end: number }) {
  return Math.max(a.start, b.start) <= Math.min(a.end, b.end);
}

function parseTimestamp(value?: string) {
  if (!value) return Number.NaN;
  const parts = value.split(":").map((part) => Number(part));
  if (parts.length === 2 && parts.every(Number.isFinite)) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3 && parts.every(Number.isFinite)) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return Number.NaN;
}

function formatSeconds(value: number) {
  const total = Math.max(0, Math.round(value));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}
