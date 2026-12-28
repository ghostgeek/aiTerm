import { useEffect, useState } from 'react';
import { normalizeSettings, type AppSettings } from '../settings';

interface SettingsDialogProps {
  settings: AppSettings;
  platform: string | null;
  onSave: (settings: AppSettings) => void;
  onClose: () => void;
}

export function SettingsDialog({
  settings,
  platform,
  onSave,
  onClose,
}: SettingsDialogProps) {
  const [draft, setDraft] = useState(settings);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const setField = <Key extends keyof AppSettings>(
    key: Key,
    value: AppSettings[Key],
  ): void => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const shellHint = platform === 'windows'
    ? '留空使用 cmd.exe；也可填写 powershell.exe 或 pwsh.exe'
    : '留空使用系统默认 shell';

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
            <label className="field field--wide">
              <span>默认 shell</span>
              <input
                value={draft.defaultShell}
                placeholder={platform === 'windows' ? 'cmd.exe' : '系统默认'}
                onChange={(event) => setField('defaultShell', event.target.value)}
              />
              <small>{shellHint}</small>
            </label>
            <label className="field field--wide">
              <span>默认工作目录</span>
              <input
                value={draft.defaultCwd}
                placeholder="留空使用用户主目录"
                onChange={(event) => setField('defaultCwd', event.target.value)}
              />
            </label>
            <label className="field field--wide">
              <span>字体</span>
              <input
                value={draft.fontFamily}
                onChange={(event) => setField('fontFamily', event.target.value)}
              />
            </label>
            <label className="field">
              <span>字号</span>
              <input
                type="number"
                min={8}
                max={32}
                value={draft.fontSize}
                onChange={(event) => setField('fontSize', Number(event.target.value))}
              />
            </label>
            <label className="field">
              <span>行高</span>
              <input
                type="number"
                min={0.9}
                max={2}
                step={0.1}
                value={draft.lineHeight}
                onChange={(event) => setField('lineHeight', Number(event.target.value))}
              />
            </label>
            <label className="field">
              <span>滚动缓冲行数</span>
              <input
                type="number"
                min={0}
                max={100_000}
                step={500}
                value={draft.scrollback}
                onChange={(event) => setField('scrollback', Number(event.target.value))}
              />
            </label>
            <label className="field">
              <span>渲染器</span>
              <select
                value={draft.rendererMode}
                onChange={(event) => setField(
                  'rendererMode',
                  event.target.value === 'dom' ? 'dom' : 'auto',
                )}
              >
                <option value="auto">自动 GPU（失败回退 DOM）</option>
                <option value="dom">强制 DOM</option>
              </select>
            </label>
            <label className="field">
              <span>主题</span>
              <select
                value={draft.theme}
                onChange={(event) => setField(
                  'theme',
                  event.target.value === 'light' ? 'light' : 'dark',
                )}
              >
                <option value="dark">深色</option>
                <option value="light">浅色</option>
              </select>
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={draft.cursorBlink}
                onChange={(event) => setField('cursorBlink', event.target.checked)}
              />
              <span>光标闪烁</span>
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={draft.screenReaderMode}
                onChange={(event) => setField('screenReaderMode', event.target.checked)}
              />
              <span>屏幕阅读器模式</span>
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={draft.macOptionIsMeta}
                onChange={(event) => setField('macOptionIsMeta', event.target.checked)}
              />
              <span>macOS Option 作为 Meta</span>
            </label>
            <div className="field field--wide">
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={draft.systemNotifications}
                  onChange={(event) => setField(
                    'systemNotifications',
                    event.target.checked,
                  )}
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
