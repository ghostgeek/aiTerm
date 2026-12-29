import { useEffect, useState, type FormEvent } from 'react';
import { chooseDirectory, validateDirectory } from '../services/configService';
import { toApiError } from '../services/terminalService';
import type { Workspace } from '../workspaces';

interface WorkspaceDialogProps {
  workspace: Workspace | null;
  suggestedName: string;
  onSave: (name: string, directory: string | null) => void | Promise<void>;
  onClose: () => void;
}

export function WorkspaceDialog({
  workspace,
  suggestedName,
  onSave,
  onClose,
}: WorkspaceDialogProps) {
  const [name, setName] = useState(workspace?.name ?? suggestedName);
  const [directory, setDirectory] = useState(workspace?.directory ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const pickDirectory = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const selected = await chooseDirectory();
      if (selected) {
        setDirectory(selected);
      }
    } catch (pickError) {
      const apiError = toApiError(pickError);
      setError(`目录选择失败：${apiError.message}`);
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('请输入工作区名称');
      return;
    }
    const trimmedDirectory = directory.trim();
    let resolvedDirectory: string | null = trimmedDirectory || null;
    setBusy(true);
    setError(null);
    try {
      if (resolvedDirectory) {
        resolvedDirectory = await validateDirectory(resolvedDirectory);
        setDirectory(resolvedDirectory);
      }
      await onSave(trimmedName, resolvedDirectory);
    } catch (saveError) {
      const apiError = toApiError(saveError);
      setError(apiError.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={() => {
        if (!busy) {
          onClose();
        }
      }}
    >
      <form
        className="dialog workspace-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => void submit(event)}
      >
        <header className="dialog-header">
          <h2 id="workspace-dialog-title">{workspace ? '编辑工作区' : '新建工作区'}</h2>
          <button
            className="dialog-close"
            type="button"
            aria-label="关闭"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="workspace-dialog-body">
          <label className="field">
            <span>工作区名称</span>
            <input
              value={name}
              autoFocus
              maxLength={100}
              placeholder="例如：前端项目"
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="field">
            <span>工作目录</span>
            <div className="directory-picker-row">
              <input
                value={directory}
                maxLength={4_096}
                placeholder="留空则使用系统默认目录"
                disabled={busy}
                onChange={(event) => setDirectory(event.target.value)}
              />
              <button
                className="toolbar-button"
                type="button"
                disabled={busy}
                onClick={() => void pickDirectory()}
              >
                选择目录
              </button>
              {directory ? (
                <button
                  className="toolbar-button"
                  type="button"
                  disabled={busy}
                  onClick={() => setDirectory('')}
                >
                  清除
                </button>
              ) : null}
            </div>
            <small>
              工作目录只用于区分工作区和决定后续新终端的启动目录；修改后不会改变已运行终端的当前目录。
            </small>
          </label>
          {error ? (
            <div className="form-error" role="alert">
              {error}
            </div>
          ) : null}
        </div>
        <footer className="dialog-actions">
          <button
            className="toolbar-button"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </button>
          <button
            className="toolbar-button toolbar-button--primary"
            type="submit"
            disabled={busy}
          >
            {busy ? '正在处理…' : '保存'}
          </button>
        </footer>
      </form>
    </div>
  );
}
