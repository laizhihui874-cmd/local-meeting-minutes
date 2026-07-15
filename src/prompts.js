export function segmentPrompt({ meetingTitle, outputLanguage, timeRange }) {
  return [
    "你是会议纪要助手。请直接理解这段会议录音，并输出 JSON。",
    "不要返回 Markdown，不要返回代码块。",
    `会议主题：${meetingTitle || "未填写"}`,
    `片段时间：${timeRange}`,
    `输出语言：${outputLanguage || "zh-CN"}`,
    "",
    "JSON 字段：",
    "{",
    '  "time_range": "片段时间",',
    '  "transcript": "尽量完整的转写稿。听不清的地方用[听不清]标出。",',
    '  "summary": "本段内容摘要",',
    '  "topics": ["讨论主题"],',
    '  "decisions": ["已经形成的决定"],',
    '  "action_items": [{"task":"事项","owner":"负责人，没有就写未明确","due":"截止时间，没有就写未明确","note":"补充说明"}],',
    '  "open_questions": ["待确认问题"],',
    '  "risks": ["风险或阻塞"],',
    '  "uncertain_parts": ["你不确定的内容"]',
    "}"
  ].join("\n");
}

export function speakerAudioPrompt({ meetingTitle, outputLanguage, timeRange, label }) {
  return [
    "你是会议转写助手。请直接转写这段按说话人时间轴切出来的短音频。",
    "只返回 JSON，不要返回 Markdown，不要返回代码块。",
    `会议主题：${meetingTitle || "未填写"}`,
    `时间范围：${timeRange}`,
    `说话人：${label || "说话人未定"}`,
    `输出语言：${outputLanguage || "zh-CN"}`,
    "",
    "JSON 字段：",
    "{",
    '  "transcript": "这段音频的原文转写，听不清写[听不清]",',
    '  "summary": "简短摘要",',
    '  "topics": [],',
    '  "decisions": [],',
    '  "action_items": [],',
    '  "open_questions": [],',
    '  "risks": [],',
    '  "uncertain_parts": []',
    "}"
  ].join("\n");
}

export function overlapFallbackPrompt({ timeRange, speakers }) {
  return [
    "你是会议转写助手。请听这段多人重叠说话的短音频，尽量把不同说话人的内容拆开。",
    "只返回 JSON，不要返回 Markdown，不要返回代码块。",
    `时间范围：${timeRange}`,
    `候选说话人：${speakers.map((speaker) => `${speaker.label || speaker.speaker}(${speaker.speaker || "unknown"})`).join(" / ") || "未知"}`,
    "",
    "如果无法可靠拆分，请把 unresolved 写成 true。",
    "JSON 字段：",
    "{",
    '  "confidence": "high | medium | low",',
    '  "unresolved": false,',
    '  "lines": [{"speaker":"SPEAKER_00","label":"说话人 A","text":"该说话人的内容"}],',
    '  "transcript": "无法拆分时填写整体听到的内容，能拆分时可留空"',
    "}"
  ].join("\n");
}

export const DEFAULT_TRANSCRIPT_POLISH_PROMPT_TEMPLATE = [
  "你是多人会议对话整理助手。请结合连续上下文整理目标发言。",
  "规则版本：DIALOGUE_ORGANIZATION_V7",
  "只返回 JSON，不要返回 Markdown，不要返回代码块。",
  "会议主题：{{meetingTitle}}",
  "输出语言：{{outputLanguage}}",
  "",
  "原始稿由程序另外保存。整理稿可以按上下文重新组织文字和匿名说话人，不需要逐字保留原稿。",
  "",
  "说话人结构规则：",
  "1. 可以拆分、合并或调整原始 turn，也可以修改相邻内容的顺序。",
  "2. 可以沿用、互换或新增匿名 speaker；新增 speaker 时填写简短 label。",
  "3. parts 用于记录大致来源，可以引用多个原始 turn，也可以为空。",
  "4. turns 按整理后的对话顺序输出。",
  "",
  "整理原则：",
  "1. 可以删除口头禅、停顿、重复和识别噪声，也可以改写成通顺的表达。",
  "2. 可以依据上下文修正数字、名称、语序、缺词和明显错位内容。",
  "3. 可以补充模型认为有助于表达连贯的省略内容。",
  "4. 输出只包含整理后的对话，不要在正文里解释修改过程。",
  "",
  "技术输出格式：",
  "- 只返回下面的 JSON，不要返回 Markdown 或代码块。turns 中的 text 只填写整理后的对话正文。",
  "- parts 可以记录相关原始 turnId；没有合适来源时可以留空。",
  "",
  "JSON 字段：",
  "{",
  '  "turns": [{',
  '    "parts":[{"turnId":"原始 turnId","sourceText":"逐字引用的原文片段"}],',
  '    "speaker":"SPEAKER_00",',
  '    "label":"可选的说话人显示名",',
  '    "text":"整理后的显示文字",',
  '    "confidence":"high | medium | low",',
  '    "reviewStatus":"organized | pending",',
  '    "reason":"简短原因"',
  '  }],',
  '  "removedTurns":[{"turnId":"不在整理稿显示的原始 turnId","reason":"简短原因"}]',
  "}",
  "",
  "原始说话人参考：",
  "{{speakersJson}}",
  "",
  "只读前文：",
  "{{contextBeforeJson}}",
  "",
  "目标发言：",
  "{{targetsJson}}",
  "",
  "只读后文：",
  "{{contextAfterJson}}"
].join("\n");

export function dialogueOrganizationPrompt({
  meetingTitle,
  outputLanguage,
  batch,
  speakers,
  promptTemplate
}) {
  const requestedTemplate = String(promptTemplate || "");
  const template = requestedTemplate.includes("{{targetsJson}}") && requestedTemplate.includes("DIALOGUE_ORGANIZATION_V7")
    ? requestedTemplate
    : DEFAULT_TRANSCRIPT_POLISH_PROMPT_TEMPLATE;
  const turnPayload = (turn) => ({
    turnId: turn.turnId,
    speaker: turn.speaker || "UNASSIGNED",
    label: turn.label || "说话人未定",
    start: turn.start,
    end: turn.end,
    overlap: Boolean(turn.overlap),
    text: turn.text
  });

  return renderPromptTemplate(template, {
    meetingTitle: meetingTitle || "未填写",
    outputLanguage: outputLanguage || "zh-CN",
    speakersJson: JSON.stringify(speakers, null, 2),
    contextBeforeJson: JSON.stringify((batch.contextBefore || []).map(turnPayload), null, 2),
    targetsJson: JSON.stringify((batch.targets || []).map(turnPayload), null, 2),
    contextAfterJson: JSON.stringify((batch.contextAfter || []).map(turnPayload), null, 2)
  }, {
    requiredKey: "targetsJson",
    requiredLabel: "目标发言"
  });
}

export function transcriptPolishPrompt({ meetingTitle, outputLanguage, items, promptTemplate }) {
  const payload = items.map((item) => ({
    id: item.id,
    start: item.start,
    end: item.end,
    label: item.label,
    text: item.text
  }));
  return renderPromptTemplate(
    promptTemplate || DEFAULT_TRANSCRIPT_POLISH_PROMPT_TEMPLATE,
    {
      meetingTitle: meetingTitle || "未填写",
      outputLanguage: outputLanguage || "zh-CN",
      itemsJson: JSON.stringify(payload, null, 2)
    },
    {
      requiredKey: "itemsJson",
      requiredLabel: "待整理内容"
    }
  );
}

export const DEFAULT_MERGE_PROMPT_TEMPLATE = [
  "你是会议纪要助手。下面是最终逐句转写稿，请合并成一份完整结果。",
  "只返回 JSON，不要返回 Markdown，不要返回代码块。",
  "只能依据 speaker_turns 生成纪要，不要使用中间转写或临时结果。",
  "sourceType=media 的内容可以作为被播放材料引用，但不能把其中声音当作参会人、负责人、决定人或任务发起人。",
  "会议主题：{{meetingTitle}}",
  "输出语言：{{outputLanguage}}",
  "",
  "JSON 字段：",
  "{",
  '  "title": "会议标题",',
  '  "overview": "会议整体摘要",',
  '  "key_points": [{"title":"要点标题","detail":"说明","time_range":"相关时间段"}],',
  '  "decisions": [{"decision":"决定","time_range":"相关时间段","note":"补充说明"}],',
  '  "action_items": [{"task":"事项","owner":"负责人，没有就写未明确","due":"截止时间，没有就写未明确","note":"补充说明","time_range":"相关时间段"}],',
  '  "open_questions": [{"question":"问题","owner":"负责人，没有就写未明确","time_range":"相关时间段"}],',
  '  "risks": [{"risk":"风险或阻塞","note":"说明","time_range":"相关时间段"}],',
  '  "segment_summaries": [{"time_range":"时间段","summary":"片段摘要"}]',
  "}",
  "",
  "片段内容：",
  "{{segmentsJson}}"
].join("\n");

export function mergePrompt({ meetingTitle, outputLanguage, segments, promptTemplate }) {
  const payload = segments.map((segment) => ({
    time_range: segment.timeRange,
    speaker_turns: (segment.speakerTurns || []).map((turn) => ({
      start: turn.start,
      end: turn.end,
      speaker: turn.speaker,
      label: turn.label,
      speakers: turn.speakers || [],
      text: turn.text || "",
      source: turn.source || "unknown",
      unresolved: Boolean(turn.unresolved),
      overlap: Boolean(turn.overlap),
      sourceType: turn.sourceType || (turn.speaker ? "participant" : "unknown"),
      mediaRangeIds: turn.mediaRangeIds || []
    }))
  }));
  const variables = {
    meetingTitle: meetingTitle || "未填写",
    outputLanguage: outputLanguage || "zh-CN",
    segmentsJson: JSON.stringify(payload, null, 2)
  };
  return renderPromptTemplate(promptTemplate || DEFAULT_MERGE_PROMPT_TEMPLATE, variables, {
    requiredKey: "segmentsJson",
    requiredLabel: "片段内容"
  });
}

function renderPromptTemplate(template, variables, options = {}) {
  let prompt = String(template || DEFAULT_MERGE_PROMPT_TEMPLATE);
  for (const [key, value] of Object.entries(variables)) {
    prompt = prompt.replaceAll(`{{${key}}}`, String(value));
  }

  if (options.requiredKey && !String(template || "").includes(`{{${options.requiredKey}}}`)) {
    prompt = `${prompt.trim()}\n\n${options.requiredLabel || options.requiredKey}：\n${variables[options.requiredKey]}`;
  }

  return prompt;
}
