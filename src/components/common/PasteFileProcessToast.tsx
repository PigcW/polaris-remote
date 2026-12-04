import React from 'react'
import { AlertTriangle, CheckCircle2, FileUp, Loader2, X } from 'lucide-react'
import { useApp } from '../../context/AppContext'

export const PasteFileProcessToast: React.FC = () => {
  const { pasteFileTransfer, dismissPasteFileTransfer } = useApp()

  if (!pasteFileTransfer) return null

  const isError = pasteFileTransfer.status === 'error'
  const isDone = pasteFileTransfer.status === 'done'
  const statusCls = isError ? 'is-error' : isDone ? 'is-success' : 'is-info'

  return (
    <div
      className={`er-toast ${statusCls} fixed bottom-5 right-5 z-[95] w-[min(352px,calc(100vw-32px))] p-3.5`}
    >
      <div className="relative z-[1] flex items-start gap-3">
        <div className="er-toast-well mt-0.5">
          {isError ? (
            <AlertTriangle className="h-4 w-4" />
          ) : isDone ? (
            <CheckCircle2 className="h-4 w-4" />
          ) : (
            <Loader2 className="h-4 w-4 animate-spin" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-[5px] w-[5px] shrink-0 rounded-full"
              style={{ background: 'var(--toast-accent)' }}
            />
            <span className="er-toast-kicker">剪贴板传输</span>
          </div>

          <div className="mt-0.5 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--er-text)]">
            <FileUp className="h-3.5 w-3.5 shrink-0 text-[var(--er-text-3)]" />
            <span className="truncate">{pasteFileTransfer.fileName}</span>
          </div>

          <div className="mt-0.5 truncate text-[11.5px] text-[var(--er-text-2)]">
            {isError
              ? pasteFileTransfer.errorDetail || '写入失败'
              : isDone
                ? `已完成 · ${pasteFileTransfer.targetPath}`
                : `${pasteFileTransfer.direction === 'upload' ? '正在跨机发送' : '正在从剪贴板拉取'} → ${pasteFileTransfer.targetPath}`}
          </div>
        </div>

        <button
          type="button"
          onClick={dismissPasteFileTransfer}
          className="er-toast-close -mr-0.5 -mt-0.5"
          aria-label="关闭传输浮窗"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="relative z-[1] mt-3 flex items-center gap-2.5">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--er-subtle)] shadow-[var(--er-recess-shadow)]">
          <div
            className="h-full rounded-full transition-all duration-150"
            style={{
              width: `${Math.max(4, Math.min(100, pasteFileTransfer.progress))}%`,
              background: isError
                ? 'var(--er-danger)'
                : isDone
                  ? 'var(--er-online)'
                  : 'var(--er-accent)',
            }}
          />
        </div>
        <span className="font-metric shrink-0 text-[11px] font-semibold text-[var(--er-text-2)]">
          {isError
            ? '失败'
            : isDone
              ? '100%'
              : `${pasteFileTransfer.progress}% · ${pasteFileTransfer.speedMBps} MB/s`}
        </span>
      </div>
    </div>
  )
}
