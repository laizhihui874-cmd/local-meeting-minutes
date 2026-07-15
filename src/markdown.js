export function buildTranscriptMarkdown({ job, segments, source = false }) {
  const lines = [
    `# ${job.config.meetingTitle || "会议转写稿"}${source ? "（原始转写）" : ""}`,
    "",
    `- 任务 ID：${job.id}`,
    `- 转写模型：${job.config.transcriptionModel || job.config.model}`,
    `- 转写整理模型：${job.config.transcriptPolishModel || ""}`,
    `- 纪要模型：${job.config.minutesModel || job.config.summaryModel}`,
    `- 说话人分离：${job.config.diarizationProvider || "none"}`,
    `- 生成时间：${new Date().toISOString()}`,
    ""
  ];

  for (const segment of segments) {
    lines.push(`## ${segment.timeRange}`);
    lines.push("");
    const turns = source && segment.sourceSpeakerTurns?.length
      ? segment.sourceSpeakerTurns
      : segment.speakerTurns;
    if (turns?.length) {
      for (const turn of turns) {
        lines.push(`- ${formatTurnTime(turn)} ${turnLabel(turn)}：${turn.text || "[该片段尚未转写]"}`);
      }
    } else {
      lines.push(segment.result?.transcript || "这一段没有生成转写内容。");
    }
    lines.push("");
  }

  return lines.join("\n");
}

export function buildMinutesMarkdown({ job, result }) {
  const lines = [
    `# ${result.title || job.config.meetingTitle || "会议纪要"}`,
    "",
    "## 会议信息",
    "",
    `- 任务 ID：${job.id}`,
    `- 转写模型：${job.config.transcriptionModel || job.config.model}`,
    `- 转写整理模型：${job.config.transcriptPolishModel || ""}`,
    `- 纪要模型：${job.config.minutesModel || job.config.summaryModel}`,
    `- 说话人分离：${job.config.diarizationProvider || "none"}`,
    `- 生成时间：${new Date().toISOString()}`,
    "",
    "## 核心摘要",
    "",
    result.overview || "未生成摘要。",
    "",
    "## 讨论要点",
    ""
  ];

  for (const item of result.key_points || []) {
    lines.push(`- **${item.title || "要点"}**（${item.time_range || "时间未明确"}）：${item.detail || ""}`);
  }

  lines.push("", "## 决策记录", "");
  for (const item of result.decisions || []) {
    lines.push(`- ${item.decision || ""}（${item.time_range || "时间未明确"}）${item.note ? `：${item.note}` : ""}`);
  }

  lines.push("", "## 行动项", "");
  lines.push("| 事项 | 负责人 | 截止时间 | 时间段 | 备注 |");
  lines.push("|---|---|---|---|---|");
  for (const item of result.action_items || []) {
    lines.push(`| ${cleanCell(item.task)} | ${cleanCell(item.owner)} | ${cleanCell(item.due)} | ${cleanCell(item.time_range)} | ${cleanCell(item.note)} |`);
  }

  lines.push("", "## 待确认问题", "");
  for (const item of result.open_questions || []) {
    lines.push(`- ${item.question || ""}（负责人：${item.owner || "未明确"}，${item.time_range || "时间未明确"}）`);
  }

  lines.push("", "## 风险与阻塞", "");
  for (const item of result.risks || []) {
    lines.push(`- ${item.risk || ""}（${item.time_range || "时间未明确"}）${item.note ? `：${item.note}` : ""}`);
  }

  lines.push("", "## 分段摘要", "");
  for (const item of result.segment_summaries || []) {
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

export function buildActionItemsMarkdown({ job, result }) {
  const lines = [
    `# ${job.config.meetingTitle || "会议"}行动项`,
    "",
    "| 事项 | 负责人 | 截止时间 | 时间段 | 备注 |",
    "|---|---|---|---|---|"
  ];

  for (const item of result.action_items || []) {
    lines.push(`| ${cleanCell(item.task)} | ${cleanCell(item.owner)} | ${cleanCell(item.due)} | ${cleanCell(item.time_range)} | ${cleanCell(item.note)} |`);
  }

  if (!result.action_items?.length) {
    lines.push("| 未提取到行动项 | 未明确 | 未明确 | 未明确 | |");
  }

  return lines.join("\n");
}

function cleanCell(value) {
  return String(value || "未明确").replace(/\|/g, "/").replace(/\n/g, " ");
}

function formatTurnTime(turn) {
  if (!Number.isFinite(Number(turn?.start)) || !Number.isFinite(Number(turn?.end))) {
    return "";
  }
  return `[${formatSeconds(turn.start)}-${formatSeconds(turn.end)}]`;
}

function formatSeconds(value) {
  const total = Math.max(0, Number(value) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = Math.floor(total % 60);
  const milliseconds = Math.round((total - Math.floor(total)) * 1000);
  return `${[hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":")}.${String(milliseconds).padStart(3, "0")}`;
}

function turnLabel(turn) {
  if (turn?.overlap && Array.isArray(turn.speakers) && turn.speakers.length) {
    const primary = turn.label || turn.speaker || "说话人未定";
    const others = turn.speakers
      .filter((speaker) => speaker.speaker && speaker.speaker !== turn.speaker)
      .map((speaker) => speaker.label || speaker.speaker);
    return others.length ? `${primary}（与 ${others.join(" / ")} 同时说话）` : primary;
  }
  return turn?.label || turn?.speaker || "说话人未定";
}
