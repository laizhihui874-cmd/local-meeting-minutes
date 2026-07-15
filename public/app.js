const appWindow = document.querySelector("#appWindow");
const form = document.querySelector("#jobForm");
const keyStatus = document.querySelector("#keyStatus");
const transcriptionModelInput = document.querySelector("#transcriptionModel");
const minutesModelInput = document.querySelector("#minutesModel");
const baseUrlInput = document.querySelector("#baseUrl");
const jobIdLabel = document.querySelector("#jobIdLabel");
const progressFill = document.querySelector("#progressFill");
const progressText = document.querySelector("#progressText");
const stateBox = document.querySelector("#stateBox");
const downloads = document.querySelector("#downloads");
const segmentsEl = document.querySelector("#segments");
const previewPanel = document.querySelector("#previewPanel");
const taskControls = document.querySelector("#taskControls");
const pauseButton = document.querySelector("#pauseButton");
const resumeButton = document.querySelector("#resumeButton");
const submitButton = form.querySelector("button[type='submit']");
const tabButtons = [...document.querySelectorAll("[data-preview-tab]")];
const settingsTabs = [...document.querySelectorAll(".settings-tab")];
const settingsPanes = [...document.querySelectorAll("[data-settings-pane]")];
const settingsForm = document.querySelector("#settingsForm");
const reloadSettingsButton = document.querySelector("#reloadSettingsButton");
const saveSettingsButton = document.querySelector("#saveSettingsButton");
const settingsSaveStatus = document.querySelector("#settingsSaveStatus");
const settingsMeetingTitleInput = document.querySelector("#settingsMeetingTitle");
const settingsProviderInput = document.querySelector("#settingsProvider");
const settingsApiKeyStatusInput = document.querySelector("#settingsApiKeyStatus");
const settingsBaseUrlInput = document.querySelector("#settingsBaseUrlInput");
const settingsApiKeyInput = document.querySelector("#settingsApiKeyInput");
const clearSavedApiKeyInput = document.querySelector("#clearSavedApiKey");
const settingsSegmentMinutesInput = document.querySelector("#settingsSegmentMinutes");
const settingsOutputLanguageInput = document.querySelector("#settingsOutputLanguage");
const settingsTranscriptionModelInput = document.querySelector("#settingsTranscriptionModel");
const settingsMinutesModelInput = document.querySelector("#settingsMinutesModel");
const settingsDiarizationProviderInput = document.querySelector("#settingsDiarizationProvider");
const settingsDiarizationModeInput = document.querySelector("#settingsDiarizationMode");
const settingsDiarizationDeviceInput = document.querySelector("#settingsDiarizationDevice");
const settingsDiarizationTimeoutMinutesInput = document.querySelector("#settingsDiarizationTimeoutMinutes");
const settingsSpeakerCountInput = document.querySelector("#settingsSpeakerCount");
const viewButtons = [...document.querySelectorAll("[data-view]")];
const navButtons = [...document.querySelectorAll(".nav-button[data-view], .meeting-item[data-view], .wide-action[data-view], .back-button[data-view]")];
const homeView = document.querySelector("#homeView");
const workspaceView = document.querySelector("#workspaceView");
const settingsView = document.querySelector("#settingsView");
const sidebarToggle = document.querySelector("#sidebarToggle");
const importDialog = document.querySelector("#importDialog");
const aboutDialog = document.querySelector("#aboutDialog");
const searchInput = document.querySelector("#meetingSearch");
const copyTranscriptButton = document.querySelector("#copyTranscriptButton");
const fileInput = document.querySelector("#audio");
const selectFileButton = document.querySelector(".select-file-button");

let pollTimer = null;
let currentJob = null;
let activeTab = "merged";
let transcriptSearch = "";

loadConfig();
renderTranscript(null);
renderPreview(null);
updateCopyButton(null);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearPoll();
  submitButton.disabled = true;
  currentJob = null;
  showView("workspace");
  stateBox.classList.remove("failed");
  stateBox.innerHTML = '<div class="task-status-card"><strong>正在上传录音并创建任务。</strong></div>';
  downloads.hidden = true;
  segmentsEl.innerHTML = '<p class="empty-state">正在等待第一段转写。</p>';
  previewPanel.innerHTML = '<p class="empty-state">任务创建后会在这里显示纪要预览。</p>';
  setProgress(0);
  updateControls(null);
  updateCopyButton(null);

  try {
    const response = await fetch("/api/jobs", {
      method: "POST",
      body: new FormData(form)
    });
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "创建任务失败。");
    }

    if (importDialog.open) {
      importDialog.close();
    }

    renderJob(payload);
    pollJob(payload.id);
  } catch (error) {
    showError(error.message);
  } finally {
    submitButton.disabled = false;
  }
});

pauseButton.addEventListener("click", async () => {
  if (!currentJob) return;
  await sendJobCommand("pause");
});

resumeButton.addEventListener("click", async () => {
  if (!currentJob) return;
  await sendJobCommand("resume");
});

sidebarToggle.addEventListener("click", () => {
  appWindow.classList.toggle("expanded-sidebar");
});

for (const button of viewButtons) {
  button.addEventListener("click", () => {
    showView(button.dataset.view);
  });
}

for (const button of [
  "#startNavButton",
  "#importNavButton",
  "#expandedStartButton",
  "#expandedImportButton",
  "#floatingStartButton",
  "#floatingImportButton",
  "#settingsImportButton"
]) {
  document.querySelector(button)?.addEventListener("click", openImportDialog);
}

for (const button of ["#aboutNavButton", "#expandedAboutButton"]) {
  document.querySelector(button)?.addEventListener("click", () => {
    aboutDialog.showModal();
  });
}

document.querySelector("#closeImportDialog").addEventListener("click", () => importDialog.close());
document.querySelector("#cancelImportDialog").addEventListener("click", () => importDialog.close());
document.querySelector("#closeAboutDialog").addEventListener("click", () => aboutDialog.close());

importDialog.addEventListener("click", (event) => {
  if (event.target === importDialog) importDialog.close();
});

aboutDialog.addEventListener("click", (event) => {
  if (event.target === aboutDialog) aboutDialog.close();
});

fileInput.addEventListener("change", () => {
  const fileName = fileInput.files?.[0]?.name;
  selectFileButton.textContent = fileName || "选择音频文件";
});

searchInput.addEventListener("input", () => {
  transcriptSearch = searchInput.value.trim().toLowerCase();
  renderTranscript(currentJob);
  if (transcriptSearch) {
    showView("workspace");
  }
});

copyTranscriptButton.addEventListener("click", async () => {
  const text = buildTranscriptText(currentJob);
  if (!text) return;

  try {
    await navigator.clipboard.writeText(text);
    copyTranscriptButton.textContent = "已复制";
    window.setTimeout(() => {
      copyTranscriptButton.textContent = "复制";
    }, 1200);
  } catch {
    copyTranscriptButton.textContent = "复制失败";
    window.setTimeout(() => {
      copyTranscriptButton.textContent = "复制";
    }, 1200);
  }
});

for (const button of tabButtons) {
  button.addEventListener("click", () => {
    activeTab = button.dataset.previewTab;
    updateTabs();
    renderPreview(currentJob);
  });
}

for (const tab of settingsTabs) {
  tab.addEventListener("click", () => {
    showSettingsPane(tab.dataset.settingsTab);
  });
}

settingsForm.addEventListener("submit", saveSettings);

reloadSettingsButton.addEventListener("click", () => {
  loadConfig({ announce: true });
});

clearSavedApiKeyInput.addEventListener("change", () => {
  if (clearSavedApiKeyInput.checked) {
    settingsApiKeyInput.value = "";
  }
});

async function loadConfig({ announce = false } = {}) {
  if (announce) {
    settingsSaveStatus.textContent = "正在读取设置...";
  }

  try {
    const response = await fetch("/api/settings");
    const config = await response.json();
    if (!response.ok) {
      throw new Error(config.error || "读取设置失败。");
    }

    applySettings(config);
    if (announce) {
      settingsSaveStatus.textContent = "已重新读取设置。";
    }
  } catch (error) {
    keyStatus.textContent = "配置读取失败";
    settingsApiKeyStatusInput.value = "读取失败";
    settingsSaveStatus.textContent = error.message || "读取设置失败。";
  }
}

async function saveSettings(event) {
  event.preventDefault();
  saveSettingsButton.disabled = true;
  settingsSaveStatus.textContent = "正在保存设置...";

  try {
    const response = await fetch("/api/settings", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(buildSettingsPayload())
    });
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "保存设置失败。");
    }

    applySettings(payload);
    settingsSaveStatus.textContent = "已保存到 data/app-settings.json。";
  } catch (error) {
    settingsSaveStatus.textContent = error.message || "保存设置失败。";
  } finally {
    saveSettingsButton.disabled = false;
  }
}

function buildSettingsPayload() {
  return {
    meetingTitle: settingsMeetingTitleInput.value.trim(),
    baseUrl: settingsBaseUrlInput.value.trim(),
    apiKey: settingsApiKeyInput.value.trim(),
    clearApiKey: clearSavedApiKeyInput.checked,
    segmentMinutes: settingsSegmentMinutesInput.value,
    outputLanguage: settingsOutputLanguageInput.value,
    transcriptionModel: settingsTranscriptionModelInput.value.trim(),
    minutesModel: settingsMinutesModelInput.value.trim(),
    diarizationProvider: settingsDiarizationProviderInput.value,
    diarizationMode: settingsDiarizationModeInput.value,
    diarizationDevice: settingsDiarizationDeviceInput.value,
    diarizationTimeoutMinutes: settingsDiarizationTimeoutMinutesInput.value,
    speakerCount: settingsSpeakerCountInput.value
  };
}

function applySettings(config) {
  const meetingTitle = config.meetingTitle || "会议纪要";
  const segmentMinutes = config.segmentMinutes || 5;
  const outputLanguage = config.outputLanguage || "zh-CN";
  const diarizationProvider = config.diarizationProvider || "none";
  const diarizationMode = config.diarizationMode || "auto";
  const diarizationDevice = config.diarizationDevice || "auto";
  const diarizationTimeoutMinutes = config.diarizationTimeoutMinutes || 30;
  const speakerCount = config.speakerCount ?? 0;

  form.elements.meetingTitle.value = meetingTitle;
  form.elements.segmentMinutes.value = segmentMinutes;
  setSelectValue(form.elements.outputLanguage, outputLanguage, "zh-CN");
  transcriptionModelInput.value = config.defaultTranscriptionModel || "";
  minutesModelInput.value = config.defaultMinutesModel || "";
  setSelectValue(form.elements.diarizationProvider, diarizationProvider, "none");
  setSelectValue(form.elements.diarizationMode, diarizationMode, "auto");
  setSelectValue(form.elements.diarizationDevice, diarizationDevice, "auto");
  form.elements.diarizationTimeoutMinutes.value = diarizationTimeoutMinutes;
  form.elements.speakerCount.value = speakerCount;
  baseUrlInput.value = config.baseUrl || "";
  keyStatus.textContent = apiKeyStatusText(config, false);

  settingsMeetingTitleInput.value = meetingTitle;
  settingsProviderInput.value = config.provider || "openrouter";
  settingsApiKeyStatusInput.value = apiKeyStatusText(config, true);
  settingsBaseUrlInput.value = config.baseUrl || "";
  settingsApiKeyInput.value = "";
  clearSavedApiKeyInput.checked = false;
  settingsSegmentMinutesInput.value = segmentMinutes;
  setSelectValue(settingsOutputLanguageInput, outputLanguage, "zh-CN");
  settingsTranscriptionModelInput.value = config.defaultTranscriptionModel || "";
  settingsMinutesModelInput.value = config.defaultMinutesModel || "";
  setSelectValue(settingsDiarizationProviderInput, diarizationProvider, "none");
  setSelectValue(settingsDiarizationModeInput, diarizationMode, "auto");
  setSelectValue(settingsDiarizationDeviceInput, diarizationDevice, "auto");
  settingsDiarizationTimeoutMinutesInput.value = diarizationTimeoutMinutes;
  settingsSpeakerCountInput.value = speakerCount;
}

function apiKeyStatusText(config, detailed) {
  if (config.hasSavedApiKey) {
    return detailed ? "已保存到 data/app-settings.json" : "已保存 API key";
  }
  if (config.hasEnvApiKey) {
    return detailed ? ".env 已配置" : ".env 已配置 API key";
  }
  return detailed ? "未配置，可在这里保存或导入时填写" : "需要填写 API key";
}

function setSelectValue(select, value, fallback) {
  const values = [...select.options].map((option) => option.value);
  select.value = values.includes(value) ? value : fallback;
}

async function sendJobCommand(command) {
  try {
    const response = await fetch(`/api/jobs/${currentJob.id}/${command}`, {
      method: "POST"
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "操作失败。");
    }
    renderJob(payload);
  } catch (error) {
    showError(error.message);
  }
}

function pollJob(jobId) {
  pollTimer = window.setInterval(async () => {
    try {
      const response = await fetch(`/api/jobs/${jobId}`);
      const job = await response.json();
      if (!response.ok) {
        throw new Error(job.error || "读取任务失败。");
      }
      renderJob(job);
      if ((job.status === "done" || job.status === "failed") && !shouldKeepPolling(job)) {
        clearPoll();
      }
    } catch (error) {
      showError(error.message);
      clearPoll();
    }
  }, 1800);
}

function renderJob(job) {
  currentJob = job;
  showView("workspace");
  jobIdLabel.textContent = job.status === "running" ? `处理中 · ${job.id}` : job.id;
  setProgress(job.progress || 0);
  updateControls(job);
  updateCopyButton(job);

  if (job.status === "failed") {
    stateBox.classList.add("failed");
    stateBox.innerHTML = renderStateBox(job);
  } else if (job.status === "done") {
    stateBox.classList.remove("failed");
    stateBox.innerHTML = renderStateBox(job);
    showDownloads(job);
  } else {
    stateBox.classList.remove("failed");
    downloads.hidden = true;
    stateBox.innerHTML = renderStateBox(job);
  }

  renderTranscript(job);
  renderPreview(job);
}

function shouldKeepPolling(job) {
  if (!job?.diarizationStatus?.enabled || job.status === "failed") {
    return false;
  }

  return ["pending", "running", "writing", "timeout"].includes(job.diarizationStatus.status);
}

function renderStateBox(job) {
  const latestLog = job.log?.at(-1)?.message;
  let title = latestLog || statusText(job.status);
  let detail = "";

  if (job.status === "failed") {
    title = job.error?.message || "任务失败。";
  } else if (job.status === "done" && shouldKeepPolling(job)) {
    title = "纪要已生成，说话人标签还在后台补齐。";
    detail = "转写稿和纪要可以先使用，说话人完成后会自动刷新。";
  } else if (job.status === "done") {
    title = "处理完成。";
    detail = `转写模型：${job.config.transcriptionModel || job.config.model}，纪要模型：${job.config.minutesModel || job.config.summaryModel}`;
  } else if (job.diarizationStatus?.enabled && ["running", "writing"].includes(job.diarizationStatus.status)) {
    detail = "转写已开始，说话人标签完成后会自动补上。";
  }

  return `
    <div class="task-status-card">
      <div class="task-status-main">
        <strong>${escapeHtml(title)}</strong>
        ${detail ? `<span>${escapeHtml(detail)}</span>` : ""}
      </div>
      ${renderDiarizationStatus(job)}
    </div>
  `;
}

function renderDiarizationStatus(job) {
  const status = job?.diarizationStatus;
  if (!status?.enabled) {
    return "";
  }

  const isActive = ["pending", "running", "writing"].includes(status.status);
  const progress = Number(status.progress?.percent);
  const progressValue = Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : null;
  const phase = phaseLabel(status.phase);
  const device = deviceLabel(status.device || job.config?.diarizationDevice);
  const elapsed = formatDuration(status.elapsedSeconds || 0);
  const heartbeat = status.heartbeatAt ? formatClock(status.heartbeatAt) : "";
  const message = diarizationMessage(status);
  const provider = providerLabel(job.config?.diarizationProvider || job.diarization?.provider || "none");
  const sourceSeparation = sourceSeparationLabel(job.sourceSeparation);

  return `
    <section class="diarization-status ${isActive ? "active" : ""}" aria-label="说话人分离状态">
      <div class="status-spin" aria-hidden="true"></div>
      <div class="diarization-status-body">
        <div class="status-title-row">
          <strong>${escapeHtml(provider)} · ${escapeHtml(device)}</strong>
          <span>${escapeHtml(statusText(status.status))}</span>
        </div>
        <p>${escapeHtml(message)}</p>
        <div class="status-grid">
          <span>阶段：${escapeHtml(phase)}</span>
          <span>已运行：${escapeHtml(elapsed)}</span>
          ${status.pid ? `<span>PID：${escapeHtml(status.pid)}</span>` : ""}
          ${heartbeat ? `<span>心跳：${escapeHtml(heartbeat)}</span>` : ""}
          ${sourceSeparation ? `<span>声源分离：${escapeHtml(sourceSeparation)}</span>` : ""}
        </div>
        ${progressValue !== null ? `
          <div class="mini-progress" aria-label="说话人分离阶段进度">
            <i style="width: ${progressValue}%"></i>
          </div>
        ` : ""}
        ${status.logPath ? `<small>日志：${escapeHtml(status.logPath)}</small>` : ""}
      </div>
    </section>
  `;
}

function diarizationMessage(status) {
  if (status.status === "done") {
    return status.message || "本地说话人分离完成。";
  }
  if (status.status === "failed") {
    return status.error?.message || status.message || "本地说话人分离已跳过，纪要继续生成。";
  }
  if (status.status === "timeout") {
    return status.message || "本地说话人分离超过时间限制，已停止。";
  }
  if (status.message) {
    return status.message;
  }
  return `正在本地分析说话人，已运行 ${formatDuration(status.elapsedSeconds || 0)}。`;
}

function updateControls(job) {
  if (!job || ["done", "failed"].includes(job.status)) {
    taskControls.hidden = true;
    return;
  }

  taskControls.hidden = false;
  pauseButton.disabled = !["queued", "running"].includes(job.status);
  resumeButton.disabled = !["paused", "pausing"].includes(job.status);
}

function renderTranscript(job) {
  if (!job) {
    segmentsEl.innerHTML = '<p class="empty-state">还没有任务结果。</p>';
    return;
  }

  segmentsEl.innerHTML = renderSegments(job.segments || [], transcriptSearch);
}

function renderPreview(job) {
  if (!job) {
    previewPanel.innerHTML = '<p class="empty-state">处理完成后，这里会显示结构化纪要。</p>';
    return;
  }

  if (activeTab === "markdown") {
    previewPanel.innerHTML = renderMarkdownPreview(job);
    return;
  }

  if (activeTab === "speakers") {
    previewPanel.innerHTML = renderSpeakerTimeline(job);
    return;
  }

  previewPanel.innerHTML = renderMergedResult(job);
}

function renderSegments(segments, query = "") {
  if (!segments.length) {
    return '<p class="empty-state">任务创建后会在这里显示每段转写。</p>';
  }

  const visibleSegments = query
    ? segments.filter((segment) => {
        const haystack = [
          segment.timeRange,
          segment.status,
          segment.error,
          segment.summary,
          segment.transcript,
          ...(segment.speakerTurns || []).map((turn) => `${turn.label || ""} ${turn.text || ""}`)
        ].join(" ").toLowerCase();
        return haystack.includes(query);
      })
    : segments;

  if (!visibleSegments.length) {
    return '<p class="empty-state">没有匹配的转写内容。</p>';
  }

  return visibleSegments.map((segment) => {
    const transcript = segment.transcript || "";
    const summary = segment.error || segment.summary || "等待处理。";
    const detail = transcript ? `
      <details class="segment-detail" open>
        <summary>查看转写</summary>
        ${renderSegmentTranscript(segment)}
      </details>
    ` : "";

    return `
      <article class="segment">
        <time>${escapeHtml(segment.timeRange || "")}</time>
        <div class="segment-body">
          <span class="segment-status">${escapeHtml(statusText(segment.status))}</span>
          ${renderSpeakerChips(segment.speakerSegments || [])}
          <p>${escapeHtml(summary)}</p>
          ${detail}
        </div>
      </article>
    `;
  }).join("");
}

function renderSegmentTranscript(segment) {
  if (segment.speakerTurns?.length) {
    return `
      <div class="speaker-transcript">
        ${segment.speakerTurns.map((turn) => `
          <div class="speaker-line">
            <span class="speaker-line-meta">${escapeHtml(formatTurnRange(turn))}</span>
            <strong>${escapeHtml(turnLabel(turn))}</strong>
            <p>${escapeHtml(turn.text || turn.error || "等待转写。")}</p>
          </div>
        `).join("")}
      </div>
    `;
  }

  return `<pre>${escapeHtml(segment.transcript || "")}</pre>`;
}

function renderSpeakerTimeline(job) {
  const diarization = job.diarization;
  if (!diarization || diarization.provider === "none") {
    return '<p class="empty-state">当前任务没有开启说话人分离。</p>';
  }

  if (!diarization.segments?.length) {
    return renderDiarizationStatus(job) || '<p class="empty-state">说话人分离还没有结果。</p>';
  }

  return `
    <div class="speaker-panel">
      <div class="speaker-summary">
        <strong>${escapeHtml(providerLabel(diarization.provider))}</strong>
        <span>${diarization.speakers.length} 个说话人标签</span>
      </div>
      <div class="speaker-chips">
        ${diarization.speakers.map((speaker) => `
          <span class="speaker-chip">${escapeHtml(speaker.label)} <small>${escapeHtml(speaker.speaker)}</small></span>
        `).join("")}
      </div>
      <div class="speaker-timeline">
        ${diarization.segments.map((segment) => `
          <article class="speaker-turn">
            <time>${formatSecondsMs(segment.start)} - ${formatSecondsMs(segment.end)}</time>
            <strong>${escapeHtml(segment.label || segment.speaker)}</strong>
          </article>
        `).join("")}
      </div>
    </div>
  `;
}

function renderMergedResult(job) {
  if (!job.minutes) {
    const doneCount = (job.segments || []).filter((segment) => segment.status === "done").length;
    const waitingForDiarization = job.phase === "waiting_diarization";
    return `
      <div class="summary-placeholder">
        <strong>摘要还没生成</strong>
        <p>${waitingForDiarization
          ? `已完成 ${doneCount}/${job.segments?.length || 0} 段转写，正在等待说话人标签合并到转写正文。`
          : `已完成 ${doneCount}/${job.segments?.length || 0} 段转写。合并结果会在全部片段转写完成后出现。`}</p>
      </div>
    `;
  }

  const minutes = job.minutes;
  return `
    <div class="merged-result">
      <h3>${escapeHtml(minutes.title || job.config.meetingTitle || "会议纪要")}</h3>
      <p>${escapeHtml(minutes.overview || "未生成摘要。")}</p>
      ${renderList("讨论要点", minutes.key_points, (item) => `${item.title || "要点"}：${item.detail || ""}（${item.time_range || "时间未明确"}）`)}
      ${renderList("决策记录", minutes.decisions, (item) => `${item.decision || ""}（${item.time_range || "时间未明确"}）${item.note ? `：${item.note}` : ""}`)}
      ${renderList("行动项", minutes.action_items, (item) => `${item.task || ""}｜负责人：${item.owner || "未明确"}｜截止：${item.due || "未明确"}`)}
      ${renderList("待确认问题", minutes.open_questions, (item) => `${item.question || ""}（${item.time_range || "时间未明确"}）`)}
    </div>
  `;
}

function renderMarkdownPreview(job) {
  const markdown = job.minutes ? buildMinutesMarkdown(job) : buildMinutesTemplate(job);
  return `
    <div class="markdown-preview">
      <pre>${escapeHtml(markdown)}</pre>
    </div>
  `;
}

function renderList(title, items = [], formatter) {
  if (!items.length) return "";
  return `
    <section>
      <h4>${escapeHtml(title)}</h4>
      <ul>
        ${items.map((item) => `<li>${escapeHtml(formatter(item))}</li>`).join("")}
      </ul>
    </section>
  `;
}

function buildMinutesTemplate(job) {
  return [
    `# ${job?.config?.meetingTitle || "会议纪要"}`,
    "",
    "## 会议信息",
    "",
    "- 会议主题：",
    "- 会议时间：",
    "- 参会人：",
    "",
    "## 核心摘要",
    "",
    "等待全部片段转写完成后生成。",
    "",
    "## 讨论要点",
    "",
    "## 决策记录",
    "",
    "## 行动项",
    "",
    "| 事项 | 负责人 | 截止时间 | 时间段 | 备注 |",
    "|---|---|---|---|---|",
    "",
    "## 待确认问题",
    "",
    "## 风险与阻塞",
    "",
    "## 分段摘要"
  ].join("\n");
}

function buildMinutesMarkdown(job) {
  const minutes = job.minutes;
  const lines = [
    `# ${minutes.title || job.config.meetingTitle || "会议纪要"}`,
    "",
    "## 会议信息",
    "",
    `- 任务 ID：${job.id}`,
    `- 转写模型：${job.config.transcriptionModel || job.config.model}`,
    `- 纪要模型：${job.config.minutesModel || job.config.summaryModel}`,
    `- 说话人分离：${job.config.diarizationProvider || "none"}`,
    "",
    "## 核心摘要",
    "",
    minutes.overview || "未生成摘要。",
    "",
    "## 讨论要点",
    ""
  ];

  for (const item of minutes.key_points || []) {
    lines.push(`- **${item.title || "要点"}**（${item.time_range || "时间未明确"}）：${item.detail || ""}`);
  }

  lines.push("", "## 决策记录", "");
  for (const item of minutes.decisions || []) {
    lines.push(`- ${item.decision || ""}（${item.time_range || "时间未明确"}）${item.note ? `：${item.note}` : ""}`);
  }

  lines.push("", "## 行动项", "");
  lines.push("| 事项 | 负责人 | 截止时间 | 时间段 | 备注 |");
  lines.push("|---|---|---|---|---|");
  for (const item of minutes.action_items || []) {
    lines.push(`| ${cleanCell(item.task)} | ${cleanCell(item.owner)} | ${cleanCell(item.due)} | ${cleanCell(item.time_range)} | ${cleanCell(item.note)} |`);
  }

  lines.push("", "## 待确认问题", "");
  for (const item of minutes.open_questions || []) {
    lines.push(`- ${item.question || ""}（负责人：${item.owner || "未明确"}，${item.time_range || "时间未明确"}）`);
  }

  lines.push("", "## 风险与阻塞", "");
  for (const item of minutes.risks || []) {
    lines.push(`- ${item.risk || ""}（${item.time_range || "时间未明确"}）${item.note ? `：${item.note}` : ""}`);
  }

  lines.push("", "## 分段摘要", "");
  for (const item of minutes.segment_summaries || []) {
    lines.push(`- ${item.time_range || "时间未明确"}：${item.summary || ""}`);
  }

  if (job.diarization?.speakers?.length) {
    lines.push("", "## 说话人标签", "");
    for (const speaker of job.diarization.speakers) {
      lines.push(`- ${speaker.speaker}：${speaker.label}`);
    }
  }

  return lines.join("\n");
}

function showDownloads(job) {
  downloads.hidden = false;
  document.querySelector("#minutesLink").href = `/api/jobs/${job.id}/files/minutes`;
  document.querySelector("#transcriptLink").href = `/api/jobs/${job.id}/files/transcript`;
  document.querySelector("#actionsLink").href = `/api/jobs/${job.id}/files/actions`;
  const diarizationLink = document.querySelector("#diarizationLink");
  diarizationLink.hidden = !job.files?.diarization;
  diarizationLink.href = `/api/jobs/${job.id}/files/diarization`;
  document.querySelector("#jsonLink").href = `/api/jobs/${job.id}/files/json`;
}

function showView(viewName) {
  const views = {
    home: homeView,
    workspace: workspaceView,
    settings: settingsView
  };

  for (const [name, view] of Object.entries(views)) {
    const isActive = name === viewName;
    view.hidden = !isActive;
    view.classList.toggle("active", isActive);
  }

  for (const button of navButtons) {
    const isActive = button.dataset.view === viewName;
    button.classList.toggle("active", isActive);
    if (button.classList.contains("nav-button")) {
      button.setAttribute("aria-current", isActive ? "page" : "false");
    }
  }
}

function openImportDialog() {
  if (!importDialog.open) {
    importDialog.showModal();
  }
}

function showSettingsPane(tabName = "overview") {
  for (const tab of settingsTabs) {
    const isActive = tab.dataset.settingsTab === tabName;
    tab.classList.toggle("active", isActive);
    tab.setAttribute("aria-selected", String(isActive));
  }

  for (const pane of settingsPanes) {
    const isActive = pane.dataset.settingsPane === tabName;
    pane.hidden = !isActive;
    pane.classList.toggle("active", isActive);
  }
}

function setProgress(value) {
  const safeValue = Math.max(0, Math.min(100, Number(value) || 0));
  progressFill.style.width = `${safeValue}%`;
  progressText.textContent = `${safeValue}%`;
}

function showError(message) {
  showView("workspace");
  stateBox.classList.add("failed");
  stateBox.textContent = message;
}

function clearPoll() {
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function updateTabs() {
  for (const button of tabButtons) {
    const isActive = button.dataset.previewTab === activeTab;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-selected", String(isActive));
  }
}

function updateCopyButton(job) {
  copyTranscriptButton.disabled = !buildTranscriptText(job);
}

function buildTranscriptText(job) {
  return (job?.segments || [])
    .filter((segment) => segment.transcript)
    .map((segment) => {
      if (segment.speakerTurns?.length) {
        return [
          `[${segment.timeRange || ""}]`,
          ...segment.speakerTurns.map((turn) => `${formatTurnRange(turn)} ${turnLabel(turn)}：${turn.text || turn.error || ""}`)
        ].join("\n");
      }

      return `[${segment.timeRange || ""}] ${segment.transcript}`;
    })
    .join("\n\n");
}

function statusText(status) {
  const texts = {
    queued: "排队",
    pending: "等待",
    running: "处理中",
    writing: "写入中",
    timeout: "已停止",
    disabled: "未开启",
    pausing: "准备暂停",
    paused: "已暂停",
    done: "完成",
    failed: "失败"
  };
  return texts[status] || status || "等待";
}

function renderSpeakerChips(speakerSegments) {
  const labels = [...new Map(speakerSegments.map((segment) => [segment.speaker, segment.label || segment.speaker])).values()];
  if (!labels.length) return "";
  return `
    <div class="speaker-chips segment-speakers">
      ${labels.map((label) => `<span class="speaker-chip">${escapeHtml(label)}</span>`).join("")}
    </div>
  `;
}

function providerLabel(provider) {
  const labels = {
    "pyannote-local": "pyannote 本地",
    "nemo-local": "NeMo 本地",
    none: "未开启"
  };
  return labels[provider] || provider;
}

function sourceSeparationLabel(sourceSeparation) {
  if (!sourceSeparation || sourceSeparation.status === "not_checked") return "";
  if (sourceSeparation.status === "available") return `${sourceSeparation.provider || "本地"} 可用`;
  if (sourceSeparation.status === "unavailable") return "未安装";
  return sourceSeparation.status;
}

function formatTurnRange(turn) {
  if (!Number.isFinite(Number(turn?.start)) || !Number.isFinite(Number(turn?.end))) {
    return "";
  }
  return `${formatSecondsMs(turn.start)}-${formatSecondsMs(turn.end)}`;
}

function turnLabel(turn) {
  if (turn?.overlap && Array.isArray(turn.speakers) && turn.speakers.length) {
    return `重叠说话：${turn.speakers.map((speaker) => speaker.label || speaker.speaker).join(" / ")}`;
  }
  return turn?.label || turn?.speaker || "说话人未定";
}

function phaseLabel(phase) {
  const labels = {
    pending: "等待启动",
    normalizing: "准备音频",
    starting: "启动进程",
    loading_model: "加载模型",
    selecting_device: "选择设备",
    running_pipeline: "分析整段录音",
    transcribing_speaker_turns: "转写说话人片段",
    speech_activity: "分析语音活动",
    speaker_embedding: "提取声纹",
    clustering: "聚类说话人",
    writing_output: "写入说话人时间轴",
    device_failed: "设备回退",
    timeout: "已停止",
    failed: "失败",
    done: "已完成"
  };
  return labels[phase] || phase || "处理中";
}

function deviceLabel(device) {
  const labels = {
    auto: "自动",
    mps: "MPS",
    cpu: "CPU",
    cuda: "CUDA"
  };
  return labels[String(device || "auto").toLowerCase()] || device || "自动";
}

function formatDuration(value) {
  return formatSeconds(value);
}

function formatClock(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function formatSeconds(value) {
  const total = Math.max(0, Number(value) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = Math.floor(total % 60);
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function formatSecondsMs(value) {
  const total = Math.max(0, Number(value) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = Math.floor(total % 60);
  const milliseconds = Math.round((total - Math.floor(total)) * 1000);
  return `${[hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":")}.${String(milliseconds).padStart(3, "0")}`;
}

function cleanCell(value) {
  return String(value || "未明确").replace(/\|/g, "/").replace(/\n/g, " ");
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
