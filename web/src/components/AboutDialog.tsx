import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import appIconUrl from '../assets/aiterm-icon.svg?no-inline';

interface AboutDialogProps {
  onClose: () => void;
}

export function AboutDialog({ onClose }: AboutDialogProps) {
  const [version, setVersion] = useState('正在读取…');

  useEffect(() => {
    let active = true;
    void getVersion()
      .then((value) => {
        if (active) {
          setVersion(value);
        }
      })
      .catch(() => {
        if (active) {
          setVersion('开发版');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="dialog about-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-header">
          <h2 id="about-title">关于 aiTerm</h2>
          <button
            className="dialog-close"
            type="button"
            aria-label="关闭关于窗口"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="about-content">
          <img className="about-icon" src={appIconUrl} alt="" />
          <div className="about-name">
            <h3>aiTerm</h3>
            <span>版本 {version}</span>
          </div>
          <p>面向多工作区和 AI CLI 的桌面终端。</p>
          <p className="about-detail">
            在统一的工作区中管理终端、并行会话与 AI 命令行工具。
          </p>
        </div>
      </section>
    </div>
  );
}
