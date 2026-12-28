import { useEffect } from "react";
import { Download, Keyboard, Puzzle, ShieldCheck, X } from "lucide-react";

export interface ExtensionModalProps {
  open: boolean;
  downloadAvailable: boolean;
  onClose: () => void;
}

const BROWSERS = ["Chrome", "Edge", "Brave", "Arc", "Firefox"];

export function ExtensionModal({
  open,
  downloadAvailable,
  onClose,
}: ExtensionModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="extension-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <div className="modal-title-group">
            <div className="modal-icon-badge" aria-hidden="true">
              <Puzzle size={18} />
            </div>
            <div>
              <h2 id="extension-modal-title">Install ChatWeb Extension</h2>
              <p className="modal-subtitle">
                Bring voice control &amp; citation highlights to every tab.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close extension modal"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="browser-pills" aria-label="Supported browsers">
          {BROWSERS.map((browser) => (
            <span key={browser} className="browser-pill">
              {browser}
            </span>
          ))}
        </div>

        <div className="shortcut-banner">
          <Keyboard size={15} aria-hidden="true" />
          <span>Toggle floating Voice HUD on any website:</span>
          <kbd>Alt</kbd>
          <span>+</span>
          <kbd>Shift</kbd>
          <span>+</span>
          <kbd>V</kbd>
        </div>

        <div className="install-steps">
          <div className="install-step">
            <span className="step-num">1</span>
            <div>
              <strong>Download &amp; unzip</strong>
              <p>
                Grab the packaged Manifest V3 bundle below and extract it to a
                folder on your computer.
              </p>
            </div>
          </div>
          <div className="install-step">
            <span className="step-num">2</span>
            <div>
              <strong>Open Extensions &amp; enable Developer Mode</strong>
              <p>
                Visit <code>chrome://extensions</code> (or <code>edge://extensions</code>)
                and toggle Developer Mode in the top right.
              </p>
            </div>
          </div>
          <div className="install-step">
            <span className="step-num">3</span>
            <div>
              <strong>Click “Load unpacked”</strong>
              <p>
                Select the extracted folder, pin ChatWeb, and launch the side
                panel on any site.
              </p>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <div className="security-note">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>Minimal permissions • Confirmation before risky actions</span>
          </div>
          <a
            href="/downloads/chatweb-extension.zip"
            download="chatweb-extension.zip"
            className="primary-btn download-btn"
            aria-label="Download ChatWeb extension zip"
          >
            <Download size={15} aria-hidden="true" />
            <span>
              {downloadAvailable
                ? "Download Extension (.zip)"
                : "Download (.zip)"}
            </span>
          </a>
        </div>
      </div>
    </div>
  );
}
