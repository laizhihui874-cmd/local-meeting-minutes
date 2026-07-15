import { BrandMark } from "./BrandMark";

export type SidebarSettings = {
  baseUrl?: string;
  apiKey?: string;
  openRouterApiKey?: string;
  transcriptionModel?: string;
  minutesModel?: string;
  defaultTranscriptionModel?: string;
  defaultMinutesModel?: string;
  diarizationProvider?: string;
  hasApiKey?: boolean;
  hasSavedApiKey?: boolean;
  hasEnvApiKey?: boolean;
};

type TopBarProps = {
  settings?: SidebarSettings | null;
  onOpenImport: () => void;
};

export function TopBar({ settings, onOpenImport }: TopBarProps) {
  const hasApiKey = Boolean(settings?.apiKey || settings?.openRouterApiKey || settings?.hasApiKey || settings?.hasSavedApiKey || settings?.hasEnvApiKey);
  const transcriptionModel = settings?.transcriptionModel?.trim() || settings?.defaultTranscriptionModel?.trim() || "未设置转写模型";
  const minutesModel = settings?.minutesModel?.trim() || settings?.defaultMinutesModel?.trim() || "未设置纪要模型";
  const apiHost = getApiHost(settings?.baseUrl);

  return (
    <div className="sidebar-topbar" aria-label="项目状态">
      <div className="sidebar-project">
        <span className="sidebar-project-mark" aria-hidden="true">
          <BrandMark />
        </span>
        <div className="sidebar-project-copy">
          <strong>会议纪要工作台</strong>
          <span>本地任务 · Express API</span>
        </div>
      </div>

      <div className="sidebar-status-grid" aria-label="模型和接口状态">
        <StatusPill label="API" value={hasApiKey ? "已配置" : "未配置"} tone={hasApiKey ? "ok" : "warn"} />
        <StatusPill label="接口" value={apiHost} tone={settings?.baseUrl ? "ok" : "muted"} />
        <StatusPill label="转写" value={transcriptionModel} tone={settings?.transcriptionModel ? "ok" : "warn"} />
        <StatusPill label="纪要" value={minutesModel} tone={settings?.minutesModel ? "ok" : "warn"} />
      </div>

      <button className="sidebar-import-button" type="button" onClick={onOpenImport}>
        <span aria-hidden="true">+</span>
        导入音频
      </button>
    </div>
  );
}

export default TopBar;

type StatusPillProps = {
  label: string;
  value: string;
  tone: "ok" | "warn" | "muted";
};

function StatusPill({ label, value, tone }: StatusPillProps) {
  return (
    <div className={`sidebar-status-pill is-${tone}`}>
      <span>{label}</span>
      <strong title={value}>{value}</strong>
    </div>
  );
}

function getApiHost(baseUrl?: string) {
  if (!baseUrl) {
    return "默认地址";
  }

  try {
    return new URL(baseUrl).host || baseUrl;
  } catch {
    return baseUrl;
  }
}
