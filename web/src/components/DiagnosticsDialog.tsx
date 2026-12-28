import { useCallback, useEffect, useState } from 'react';
import { collectDiagnostics, type DiagnosticsReport } from '../services/diagnostics';
import type { HostStatus } from '../types';

interface DiagnosticsDialogProps {
  host: HostStatus | null;
  onClose: () => void;
}

export function DiagnosticsDialog({ host, onClose }: DiagnosticsDialogProps) {
  const [report, setReport] = useState<DiagnosticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await collectDiagnostics(host));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [host]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const reportText = report ? JSON.stringify(report, null, 2) : '';

  const copyReport = async (): Promise<void> => {
    if (!reportText) {
      return;
    }
    if (!navigator.clipboard?.writeText) {
      setError('复制失败：当前环境不支持剪贴板 API');
      return;
    }
    try {
      await navigator.clipboard.writeText(reportText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch (cause) {
      setError(`复制失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="dialog diagnostics-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="diagnostics-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-header">
          <h2 id="diagnostics-title">诊断</h2>
          <button
            className="dialog-close"
            type="button"
            aria-label="关闭诊断"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="diagnostics-toolbar">
          <button className="toolbar-button" type="button" onClick={() => void refresh()}>
            {loading ? '刷新中…' : '刷新'}
          </button>
          <button
            className="toolbar-button toolbar-button--primary"
            type="button"
            disabled={!reportText}
            onClick={() => void copyReport()}
          >
            {copied ? '已复制' : '复制诊断信息'}
          </button>
          {error ? <span className="diagnostics-error">{error}</span> : null}
        </div>
        {report ? (
          <div className="diagnostics-summary">
            <span>版本 {report.appVersion}</span>
            <span>host {report.host?.state ?? 'unknown'}</span>
            <span>重启 {report.host?.restartCount ?? 0} 次</span>
            <span>Node {report.host?.nodeVersion ?? '?'}</span>
            <span>node-pty {report.host?.nodePtyVersion ?? '?'}</span>
            <span>ConPTY {report.host?.conptyVersion ?? '-'}</span>
            <span>活跃终端 {report.registry.length}</span>
            <span>墓碑 {report.tombstones.length}</span>
          </div>
        ) : null}
        <pre className="diagnostics-output">
          {loading && !report ? '正在收集诊断信息…' : reportText}
        </pre>
        <p className="diagnostics-note">
          诊断不包含终端输入输出、环境变量或剪贴板内容。
        </p>
      </section>
    </div>
  );
}
