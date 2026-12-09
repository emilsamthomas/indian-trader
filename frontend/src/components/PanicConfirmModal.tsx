import { useEffect } from 'react';
import { AlertOctagon, X } from 'lucide-react';

interface PanicConfirmModalProps {
  open: boolean;
  openPositionCount: number;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function PanicConfirmModal({
  open,
  openPositionCount,
  pending,
  onCancel,
  onConfirm,
}: PanicConfirmModalProps) {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, pending, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="panic-modal-title"
      onClick={() => {
        if (!pending) onCancel();
      }}
    >
      <div
        className="w-full max-w-md bg-[#0e1420] border border-red-500/50 rounded-md p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-red-400">
            <AlertOctagon className="w-5 h-5 shrink-0" />
            <h2 id="panic-modal-title" className="text-sm font-bold text-[#f1f5f9]">
              Confirm Emergency Panic Flatten
            </h2>
          </div>
          <button
            type="button"
            disabled={pending}
            onClick={onCancel}
            aria-label="Close confirmation modal"
            className="text-[#8b9bb4] hover:text-[#f1f5f9] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-3 space-y-2 text-xs text-[#cbd5e1]">
          <p>
            This immediately sends <code className="tabular-mono text-red-300">POST /api/autopilot/panic</code>:
          </p>
          <ul className="space-y-1 text-[#94a3b8]">
            <li>• Disarms the Auto-Pilot daemon immediately.</li>
            <li>
              • Cancels open protective stops and flattens all{' '}
              <strong className="text-[#f1f5f9] tabular-mono">{openPositionCount}</strong> open MIS position(s) at market.
            </li>
            <li>• Engages the daily Kill-Switch lock for the remainder of the session.</li>
          </ul>
        </div>

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={onCancel}
            className="px-3 py-1.5 text-xs font-medium text-[#cbd5e1] bg-[#161f30] hover:bg-[#1f2b42] border border-[#2c3a52] rounded transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={onConfirm}
            className="px-3.5 py-1.5 text-xs font-bold text-white bg-red-600 hover:bg-red-500 disabled:opacity-50 rounded transition-colors cursor-pointer"
          >
            {pending ? 'Flattening…' : 'Confirm Panic Flatten'}
          </button>
        </div>
      </div>
    </div>
  );
}
