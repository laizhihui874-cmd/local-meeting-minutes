#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";

const args = parseArgs(process.argv.slice(2));
if (!args.job || !args.windows || !args.output) {
  console.error("用法：npm run eval:prepare -- --job data/jobs/<id>/job.json --windows evaluation/speaker-sample-windows.json --output data/evaluation/<name>");
  process.exitCode = 2;
} else {
  await createPack(args);
}

async function createPack({ job: jobFile, windows: windowsFile, output }) {
  const job = await readJson(jobFile);
  const settings = await readJson(windowsFile);
  const windows = normalizeWindows(settings.windows);
  if (!windows.length) throw new Error("没有可用的抽样时间段。");
  const audioPath = path.resolve(String(job.files?.original || ""));
  await fs.access(audioPath);

  const outputDir = path.resolve(output);
  const clipsDir = path.join(outputDir, "clips");
  await fs.mkdir(clipsDir, { recursive: true });
  const turns = sourceTurns(job);
  const preparedWindows = [];

  for (let index = 0; index < windows.length; index += 1) {
    const window = windows[index];
    const clipName = `${String(index + 1).padStart(2, "0")}-${safeName(window.id)}.mp3`;
    const clipPath = path.join(clipsDir, clipName);
    await createClip(audioPath, clipPath, window.start, window.end - window.start);
    preparedWindows.push({
      ...window,
      audio: `clips/${clipName}`,
      turns: turns
        .filter((turn) => overlaps(turn, window))
        .map((turn) => ({
          start: round(Math.max(turn.start, window.start)),
          end: round(Math.min(turn.end, window.end)),
          speaker: turn.speaker || "UNASSIGNED",
          text: turn.text,
          windowId: window.id,
          candidateSpeaker: turn.speaker || null
        }))
    });
  }

  const template = {
    sampleId: settings.sampleId || `${job.id}-speaker-sample`,
    sourceJobId: job.id,
    sourceAudio: path.basename(audioPath),
    durationSeconds: round(windows.reduce((total, window) => total + window.end - window.start, 0)),
    instructions: "逐段播放后修改 speaker、文字和时间。speaker 用 REF_A、REF_B 等匿名标签，同一个人跨片段保持同一标签。",
    windows: preparedWindows.map(({ turns: _turns, ...window }) => window),
    turns: preparedWindows.flatMap((window) => window.turns)
  };

  await fs.writeFile(path.join(outputDir, "reference.template.json"), `${JSON.stringify(template, null, 2)}\n`, "utf8");
  await fs.writeFile(path.join(outputDir, "index.html"), annotationHtml(template), "utf8");
  await fs.writeFile(path.join(outputDir, "README.md"), readme(template, jobFile), "utf8");
  process.stdout.write(`已生成 ${preparedWindows.length} 个片段，共 ${template.durationSeconds} 秒：${outputDir}\n`);
}

function sourceTurns(job) {
  return (job.segments || [])
    .flatMap((segment) => segment.sourceSpeakerTurns?.length ? segment.sourceSpeakerTurns : segment.speakerTurns || [])
    .map((turn) => ({
      start: Number(turn.start),
      end: Number(turn.end),
      speaker: String(turn.speaker || "").trim() || null,
      text: String(turn.text || "").trim()
    }))
    .filter((turn) => Number.isFinite(turn.start) && Number.isFinite(turn.end) && turn.end > turn.start)
    .sort((left, right) => left.start - right.start);
}

function normalizeWindows(values) {
  const windows = (Array.isArray(values) ? values : []).map((window, index) => ({
    id: String(window.id || `window-${index + 1}`),
    start: Number(window.start),
    end: Number(window.end),
    focus: String(window.focus || "人工核对")
  })).filter((window) => Number.isFinite(window.start) && Number.isFinite(window.end) && window.end > window.start);
  windows.sort((left, right) => left.start - right.start);
  for (let index = 1; index < windows.length; index += 1) {
    if (windows[index].start < windows[index - 1].end) throw new Error(`抽样时间段重叠：${windows[index - 1].id} / ${windows[index].id}`);
  }
  return windows;
}

function createClip(input, output, start, duration) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-ss", String(start), "-i", input, "-t", String(duration),
      "-vn", "-ac", "1", "-ar", "16000", "-codec:a", "libmp3lame", "-q:a", "4", output
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(stderr || `ffmpeg 退出码：${code}`)));
  });
}

function annotationHtml(template) {
  const data = JSON.stringify(template).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>说话人抽样标注</title><style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:1180px;margin:24px auto;padding:0 18px;color:#222;background:#f7f7f5}h1{font-size:24px}p{line-height:1.6}.bar{position:sticky;top:0;background:#f7f7f5;padding:12px 0;border-bottom:1px solid #ddd;z-index:2}.window{background:#fff;border:1px solid #ddd;border-radius:10px;padding:16px;margin:16px 0}audio{width:100%}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border-top:1px solid #eee;padding:6px;text-align:left}input{width:100%;box-sizing:border-box;padding:7px}input[type=number]{min-width:90px}.speaker{min-width:110px}.text{min-width:360px}button{padding:8px 12px;margin-right:8px}small{color:#666}
</style></head><body><h1>说话人抽样标注</h1><p>播放每个片段，修正时间、匿名说话人和文字。同一个人跨片段使用同一个标签，例如 REF_A。表格内容来自当前结果，只能作为待核对内容。</p><div class="bar"><button id="export">导出 reference.json</button><span id="count"></span></div><main id="app"></main><datalist id="speakers"><option value="REF_A"><option value="REF_B"><option value="REF_C"><option value="REF_D"><option value="REF_E"><option value="REF_F"><option value="UNASSIGNED"></datalist>
<script>const template=${data};const app=document.querySelector('#app');
for(const w of template.windows){const section=document.createElement('section');section.className='window';section.dataset.id=w.id;section.innerHTML='<h2>'+escapeHtml(w.id)+'</h2><small>'+format(w.start)+'–'+format(w.end)+' · '+escapeHtml(w.focus)+'</small><audio controls preload="metadata" src="'+encodeURI(w.audio)+'"></audio><table><thead><tr><th>开始秒</th><th>结束秒</th><th>说话人</th><th>文字</th><th></th></tr></thead><tbody></tbody></table><button class="add" type="button">增加一行</button>';const body=section.querySelector('tbody');for(const turn of template.turns.filter(t=>t.windowId===w.id))addRow(body,turn);section.querySelector('.add').onclick=()=>addRow(body,{start:w.start,end:w.start+1,speaker:'UNASSIGNED',text:'',windowId:w.id});app.append(section)}updateCount();
function addRow(body,t){const row=document.createElement('tr');row.innerHTML='<td><input type="number" step="0.001" class="start"></td><td><input type="number" step="0.001" class="end"></td><td><input class="speaker" list="speakers"></td><td><input class="text"></td><td><button class="remove" type="button">删除</button></td>';row.querySelector('.start').value=t.start;row.querySelector('.end').value=t.end;row.querySelector('.speaker').value=t.speaker||'UNASSIGNED';row.querySelector('.text').value=t.text||'';row.querySelector('.remove').onclick=()=>{row.remove();updateCount()};body.append(row);updateCount()}
document.querySelector('#export').onclick=()=>{const turns=[];for(const section of document.querySelectorAll('.window'))for(const row of section.querySelectorAll('tbody tr'))turns.push({start:Number(row.querySelector('.start').value),end:Number(row.querySelector('.end').value),speaker:row.querySelector('.speaker').value.trim(),text:row.querySelector('.text').value.trim(),windowId:section.dataset.id});const output={...template,turns};delete output.instructions;const blob=new Blob([JSON.stringify(output,null,2)+'\\n'],{type:'application/json'});const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download='reference.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)};
function updateCount(){document.querySelector('#count').textContent=' 当前 '+document.querySelectorAll('tbody tr').length+' 行'}function format(s){const m=Math.floor(s/60),r=(s%60).toFixed(1);return m+':'+r.padStart(4,'0')}function escapeHtml(v){const e=document.createElement('span');e.textContent=v;return e.innerHTML}</script></body></html>`;
}

function readme(template, jobFile) {
  return `# 说话人抽样标注\n\n1. 用浏览器打开 \`index.html\`。\n2. 播放 ${template.windows.length} 个片段，修正时间、说话人和文字。\n3. 同一个人跨片段保持同一匿名标签。\n4. 点击“导出 reference.json”，保存到本目录。\n5. 运行：\n\n\`\`\`bash\nnpm run eval:transcript -- --reference ${path.join(path.resolve("."), path.dirname(path.relative(path.resolve("."), path.resolve("data/evaluation"))), "<本目录>", "reference.json")} --candidate ${path.resolve(jobFile)}\n\`\`\`\n\n只使用已有结果和音频片段，不会重新转写。\n`;
}

function overlaps(turn, window) {
  return Math.min(turn.end, window.end) > Math.max(turn.start, window.start);
}

function safeName(value) {
  return String(value || "clip").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "clip";
}

function round(value) {
  return Math.round(Number(value || 0) * 1000) / 1000;
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(path.resolve(file), "utf8"));
}

function parseArgs(values) {
  const output = {};
  for (let index = 0; index < values.length; index += 1) {
    if (!values[index].startsWith("--")) continue;
    output[values[index].slice(2)] = values[index + 1];
    index += 1;
  }
  return output;
}
