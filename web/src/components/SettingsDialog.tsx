import { useEffect, useState } from 'react';
import {
  normalizeSettings,
  type AppSettings,
} from '../settings';
import type { CliToolStatus } from '../cliTools';

interface SettingsDialogProps {
  settings: AppSettings;
  cliTools: CliToolStatus[];
  onSave: (settings: AppSettings) => void;
  onRefreshCliTools: () => Promise<void>;
  onClose: () => void;
}

export function SettingsDialog({
  settings,
  cliTools,
  onSave,
  onRefreshCliTools,
  onClose,
}: SettingsDialogProps) {
  const [draft, setDraft] = useState(settings);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const refreshCliTools = async (): Promise<void> => {
    if (refreshing) {
      return;
    }
    setRefreshing(true);
    try {
      await onRefreshCliTools();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="dialog settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-header">
          <h2 id="settings-title">设置</h2>
          <button className="dialog-close" type="button" aria-label="关闭设置" onClick={onClose}>
            ×
          </button>
        </header>
        <form
          className="settings-form"
          onSubmit={(event) => {
            event.preventDefault();
            onSave(normalizeSettings(draft).settings);
          }}
        >
          <div className="settings-grid">
            <section className="settings-section field--wide" aria-labelledby="settings-cli-title">
              <header className="settings-section-header">
                <h3 id="settings-cli-title">支持的 CLI</h3>
                <button
                  className="toolbar-button"
                  type="button"
                  disabled={refreshing}
                  onClick={() => void refreshCliTools()}
                >
                  {refreshing ? '正在检测…' : '重新检测'}
                </button>
              </header>
              <ul className="settings-cli-list">
                {cliTools.map((tool) => (
                  <li
                    className="settings-cli-item"
                    key={tool.id}
                    title={tool.path ?? `${tool.command} 未在 PATH 中检测到`}
                  >
                    <span
                      className="settings-cli-glyph"
                      style={{
                        backgroundColor: tool.background,
                        color: tool.foreground,
                      }}
                      aria-hidden="true"
                    >
                      {tool.glyph}
                    </span>
                    <span className="settings-cli-details">
                      <strong>{tool.name}</strong>
                      <code>{tool.command}</code>
                    </span>
                    <span
                      className={`settings-cli-status${tool.available ? ' settings-cli-status--available' : ''}`}
                    >
                      {tool.available ? '已检测' : '未检测到'}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
            <div className="field field--wide">
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={draft.systemNotifications}
                  onChange={(event) => setDraft({
                    systemNotifications: event.target.checked,
                  })}
                />
                <span>系统通知</span>
              </label>
              <small>CLI 需要授权、回答、任务完成或出错时，在窗口未激活或 CLI 所在标签页不在前台时调用操作系统通知。</small>
            </div>
          </div>
          <footer className="dialog-actions">
            <button className="toolbar-button" type="button" onClick={onClose}>
              取消
            </button>
            <button className="toolbar-button toolbar-button--primary" type="submit">
              保存设置
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
