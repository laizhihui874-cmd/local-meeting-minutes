import { useId } from "react";

export type AboutDialogProps = {
  open: boolean;
  version?: string;
  onClose: () => void;
};

export function AboutDialog({ open, version = "0.1.0", onClose }: AboutDialogProps) {
  const titleId = useId();

  if (!open) {
    return null;
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal about-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <button className="modal-close" type="button" aria-label="关闭关于弹窗" onClick={onClose}>
          ×
        </button>

        <div className="about-content">
          <div className="about-logo" aria-hidden="true">
            MQ
          </div>
          <p className="about-version">v{version}</p>
          <h2 id={titleId}>MeetQuill</h2>
          <p className="about-line">这是一个本地运行的会议录音处理工具，用 Express 后端管理任务，用 OpenRouter 生成转写、会议纪要、行动项和结构化 JSON。</p>

          <div className="feature-grid">
            <article>
              <h3>本地任务目录</h3>
              <p>
                原始文件、切片、模型响应和输出文件保存在 <code>data/jobs/&lt;jobId&gt;</code>。
              </p>
            </article>
            <article>
              <h3>可配置模型</h3>
              <p>转写模型和纪要模型可以分别配置，API key 可来自本机设置、导入弹窗或环境变量。</p>
            </article>
            <article>
              <h3>分段处理</h3>
              <p>长录音会按分钟数切片，任务处理中可暂停，当前片段完成后再停下。</p>
            </article>
            <article>
              <h3>说话人分离</h3>
              <p>可选接入 pyannote 或 NeMo 本地流程，输出说话人时间段和聚类结果。</p>
            </article>
          </div>

          <section className="about-files" aria-label="输出文件">
            <h3>主要输出</h3>
            <ul className="settings-list">
              <li>
                <strong>meeting-minutes.md</strong>
                <span>会议纪要</span>
              </li>
              <li>
                <strong>transcript.md</strong>
                <span>完整转写稿</span>
              </li>
              <li>
                <strong>action-items.md</strong>
                <span>行动项</span>
              </li>
              <li>
                <strong>result.json</strong>
                <span>结构化结果</span>
              </li>
            </ul>
          </section>
        </div>
      </section>
    </div>
  );
}
