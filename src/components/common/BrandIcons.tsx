import React from 'react'
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { DeviceOS, DeviceStatus } from '../../types/remote'
import { useApp } from '../../context/AppContext'

/**
 * 北极星 · Polaris 独立方形徽标（Nano Banana 定制切面星芒）
 */
export const EasyRemoteLogo: React.FC<{ size?: number; className?: string }> = ({
  size = 28,
  className = '',
}) => {
  return (
    <img
      src="./brand/polaris-icon.png?v=2"
      width={size}
      height={size}
      alt="北极星 Polaris"
      draggable={false}
      style={{ width: size, height: size }}
      className={`shrink-0 select-none object-contain ${className}`}
    />
  )
}

export const PolarisLogo = EasyRemoteLogo

/**
 * 北极星 · POLARIS 双主题横向品牌组合徽标（图标 + 中文「北极星」+ 英文「POLARIS」）
 */
export const PolarisBrandLockup: React.FC<{
  variant?: 'sidebar' | 'hero'
  className?: string
}> = ({ variant = 'sidebar', className = '' }) => {
  const { settings } = useApp()
  const isDark = settings.theme === 'dark'
  const src = isDark ? './brand/polaris-lockup-dark.png?v=4' : './brand/polaris-lockup-light.png?v=4'
  const sizeClass =
    variant === 'hero'
      ? 'h-[82px] w-auto max-w-[320px]'
      : 'h-[38px] 2xl:h-[42px] w-auto max-w-[164px]'

  return (
    <img
      src={src}
      alt="北极星 Polaris"
      draggable={false}
      className={`shrink-0 select-none object-contain object-left ${sizeClass} ${className}`}
    />
  )
}

export const OsBadgeIcon: React.FC<{ os: DeviceOS; className?: string }> = ({ os, className = 'w-4 h-4' }) => {
  if (os === 'windows') {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="currentColor">
        <path d="M3 5.5L10.5 4.4V11.5H3V5.5ZM11.5 4.25L21 2.9V11.5H11.5V4.25ZM3 12.5H10.5V19.6L3 18.5V12.5ZM11.5 12.5H21V21.1L11.5 19.75V12.5Z" />
      </svg>
    )
  }
  if (os === 'macos') {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="currentColor">
        <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor">
      <path d="M12 2C9.24 2 7 4.24 7 7v4.12c-1.78 1.24-3 3.28-3 5.63C4 19.65 6.35 22 9.25 22h5.5C17.65 22 20 19.65 20 16.75c0-2.35-1.22-4.39-3-5.63V7c0-2.76-2.24-5-5-5zm-2 5.5a1 1 0 110 2 1 1 0 010-2zm4 0a1 1 0 110 2 1 1 0 010-2zm-2 3.25c1.1 0 2 .6 2 1.25s-.9 1.25-2 1.25-2-.6-2-1.25.9-1.25 2-1.25z" />
    </svg>
  )
}

export const StatusPill: React.FC<{ status: DeviceStatus; isWaking?: boolean }> = ({
  status,
  isWaking,
}) => {
  if (isWaking) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--er-accent-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--er-accent)]">
        <span className="h-1.5 w-1.5 animate-ping rounded-full bg-[var(--er-accent)]" />
        正在开机
      </span>
    )
  }
  switch (status) {
    case 'online':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--er-online-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--er-online)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--er-online)]" />
          在线
        </span>
      )
    case 'controlled':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--er-accent-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--er-accent)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--er-accent)]" />
          被控中
        </span>
      )
    case 'sleeping':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--er-warn-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--er-warn)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--er-warn)]" />
          已休眠
        </span>
      )
    default:
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--er-border)] bg-[var(--er-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--er-text-2)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--er-text-3)]" />
          离线
        </span>
      )
  }
}

export const ToastContainer: React.FC = () => {
  const { toasts, dismissToast } = useApp()
  if (toasts.length === 0) return null

  const metaByType = {
    success: {
      icon: <CheckCircle2 className="h-4 w-4" />,
      kicker: '操作已确认',
    },
    warning: {
      icon: <AlertTriangle className="h-4 w-4" />,
      kicker: '连接状态提示',
    },
    error: {
      icon: <XCircle className="h-4 w-4" />,
      kicker: '操作受限',
    },
    info: {
      icon: <Info className="h-4 w-4" />,
      kicker: '系统通知',
    },
  } as const

  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-[120] flex w-[min(392px,calc(100vw-32px))] flex-col-reverse items-end gap-2.5">
      {toasts.map((t) => {
        const meta = metaByType[t.type] || metaByType.info
        return (
          <div
            key={t.id}
            role="status"
            aria-live="polite"
            className={`er-toast is-${t.type} pointer-events-auto flex w-full items-start gap-3 px-3.5 py-3`}
          >
            <div className="er-toast-well mt-0.5">{meta.icon}</div>

            <div className="relative z-[1] min-w-0 flex-1 pr-1">
              <div className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-[5px] w-[5px] shrink-0 rounded-full"
                  style={{ background: 'var(--toast-accent)' }}
                />
                <span className="er-toast-kicker">{meta.kicker}</span>
              </div>
              <p className="mt-0.5 text-[13px] font-medium leading-[1.45] text-[var(--er-text)]">
                {t.message}
              </p>
            </div>

            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="关闭提示"
              className="er-toast-close -mr-0.5 -mt-0.5"
            >
              <X className="h-3.5 w-3.5" />
            </button>

            <span className="er-toast-progress" aria-hidden="true" />
          </div>
        )
      })}
    </div>
  )
}
