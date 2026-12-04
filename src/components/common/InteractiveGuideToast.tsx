import React from 'react'
import { Sparkles, X } from 'lucide-react'
import { ShortcutKeyChip } from '../settings/ShortcutRecorder'

const DISMISSED_GUIDES_STORAGE_KEY = 'easyremote_dismissed_guides_v1'

export function isGuideDismissed(guideId: string): boolean {
  try {
    const raw = localStorage.getItem(DISMISSED_GUIDES_STORAGE_KEY)
    if (!raw) return false
    const list = JSON.parse(raw)
    return Array.isArray(list) && list.includes(guideId)
  } catch {
    return false
  }
}

export function markGuideDismissed(guideId: string): void {
  try {
    const raw = localStorage.getItem(DISMISSED_GUIDES_STORAGE_KEY)
    const list = raw ? JSON.parse(raw) : []
    const next = Array.isArray(list) ? Array.from(new Set([...list, guideId])) : [guideId]
    localStorage.setItem(DISMISSED_GUIDES_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // ignore storage errors
  }
}

export interface InteractiveGuidePayload {
  id: string
  message: string
  shortcut?: string
  suffix?: string
  actionLabel?: string
  onAction?: () => void
}

interface InteractiveGuideToastProps {
  guide: InteractiveGuidePayload | null
  onClose: () => void
  onNeverShow: (guideId: string) => void
}

export const InteractiveGuideToast: React.FC<InteractiveGuideToastProps> = ({
  guide,
  onClose,
  onNeverShow,
}) => {
  if (!guide) return null

  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      className="er-toast is-info pointer-events-auto absolute left-1/2 top-16 z-40 flex max-w-[calc(100%-32px)] -translate-x-1/2 flex-wrap items-center gap-2.5 px-3.5 py-2.5 text-[12px]"
    >
      <div className="er-toast-well !h-7 !w-7 !rounded-lg">
        <Sparkles className="h-3.5 w-3.5" />
      </div>
      <span className="font-medium text-[var(--er-text)]">{guide.message}</span>
      {guide.shortcut && <ShortcutKeyChip shortcut={guide.shortcut} />}
      {guide.suffix && <span className="text-[var(--er-text-2)]">{guide.suffix}</span>}

      {guide.actionLabel && guide.onAction && (
        <button
          type="button"
          onClick={() => {
            guide.onAction?.()
            onClose()
          }}
          className="rounded-lg bg-[var(--er-cta-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--er-cta-text)] transition hover:opacity-90"
        >
          {guide.actionLabel}
        </button>
      )}

      <button
        type="button"
        onClick={() => onNeverShow(guide.id)}
        className="rounded-lg border border-[var(--er-border)] bg-[var(--er-subtle)] px-2 py-1 text-[11px] text-[var(--er-text-2)] transition hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
      >
        不再提示
      </button>

      <button
        type="button"
        onClick={onClose}
        className="er-toast-close"
        aria-label="关闭引导"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
