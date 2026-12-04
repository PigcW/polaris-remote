import React, { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Power } from 'lucide-react'
import { Device } from '../../types/remote'
import { DeviceScreenSnapshot } from './DeviceScreenSnapshot'

interface DeviceFanDeckProps {
  devices: Device[]
  activeDeviceId: string
  onSelect: (deviceId: string, direction?: -1 | 1) => void
  onActivateDevice: (device: Device) => void
  onContextMenuDevice: (e: React.MouseEvent, device: Device) => void
  deviceSnapshots?: Record<string, string>
  activeCueLabel?: string
}

export const DeviceFanDeck: React.FC<DeviceFanDeckProps> = ({
  devices,
  activeDeviceId,
  onSelect,
  onActivateDevice,
  onContextMenuDevice,
  deviceSnapshots,
  activeCueLabel,
}) => {
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [dragOffset, setDragOffset] = useState(0)

  const wheelAccumRef = useRef(0)
  const wheelLockedUntilRef = useRef(0)
  const wheelResetTimerRef = useRef<number | null>(null)

  const dragStartXRef = useRef<number | null>(null)
  const dragPointerIdRef = useRef<number | null>(null)
  const dragMovedRef = useRef(false)

  useEffect(() => {
    return () => {
      if (wheelResetTimerRef.current !== null) {
        window.clearTimeout(wheelResetTimerRef.current)
      }
    }
  }, [])

  if (devices.length === 0) return null

  const n = devices.length
  const activeIdx = Math.max(
    0,
    devices.findIndex((d) => d.id === activeDeviceId)
  )

  const stepDevice = (delta: -1 | 1) => {
    if (n <= 1) return
    const nextIdx = (activeIdx + delta + n) % n
    onSelect(devices[nextIdx].id, delta)
  }

  const getSignedOffset = (idx: number): number => {
    if (n >= 3) {
      let d = idx - activeIdx
      if (d > n / 2) d -= n
      if (d < -n / 2) d += n
      return d
    }
    return idx - activeIdx
  }

  const getCardMotion = (d: number, hovered: boolean): React.CSSProperties => {
    if (d === 0) {
      return hovered
        ? {
            transform: 'translate3d(0px, -3px, 74px) rotateY(0deg) scale(1.016)',
            zIndex: 32,
            opacity: 1,
            filter: 'none',
          }
        : {
            transform: 'translate3d(0px, 0px, 60px) rotateY(0deg) scale(1)',
            zIndex: 30,
            opacity: 1,
            filter: 'none',
          }
    }

    const sign = Math.sign(d)
    const absD = Math.abs(d)

    if (absD === 1) {
      return hovered
        ? {
            transform: `translate3d(calc(var(--er-fan-spread-1-hover) * ${sign}), -4px, -42px) rotateY(${-sign * 36}deg) scale(0.89)`,
            zIndex: 24,
            opacity: 1,
            filter: 'brightness(1.03)',
          }
        : {
            transform: `translate3d(calc(var(--er-fan-spread-1) * ${sign}), 0px, -74px) rotateY(${-sign * 48}deg) scale(0.86)`,
            zIndex: 20,
            opacity: 0.94,
            filter: 'brightness(0.96)',
          }
    }

    if (absD === 2) {
      return hovered
        ? {
            transform: `translate3d(calc(var(--er-fan-spread-2-hover) * ${sign}), -3px, -134px) rotateY(${-sign * 48}deg) scale(0.80)`,
            zIndex: 14,
            opacity: 0.92,
            filter: 'blur(0px) brightness(1)',
          }
        : {
            transform: `translate3d(calc(var(--er-fan-spread-2) * ${sign}), 0px, -162px) rotateY(${-sign * 58}deg) scale(0.76)`,
            zIndex: 10,
            opacity: 0.72,
            filter: 'blur(0.7px) brightness(0.90)',
          }
    }

    return {
      transform: `translate3d(calc(var(--er-fan-spread-3) * ${sign}), 0px, -240px) rotateY(${-sign * 65}deg) scale(0.68)`,
      zIndex: 4,
      opacity: absD === 3 ? 0.20 : 0,
      filter: 'blur(3.5px)',
      pointerEvents: 'none',
    }
  }

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (n <= 1) return
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 1) return
    const now = Date.now()
    if (now < wheelLockedUntilRef.current) return

    wheelAccumRef.current += e.deltaX
    if (wheelResetTimerRef.current !== null) {
      window.clearTimeout(wheelResetTimerRef.current)
    }
    wheelResetTimerRef.current = window.setTimeout(() => {
      wheelAccumRef.current = 0
      wheelResetTimerRef.current = null
    }, 140)

    if (Math.abs(wheelAccumRef.current) >= 48) {
      const dir: -1 | 1 = wheelAccumRef.current > 0 ? 1 : -1
      wheelAccumRef.current = 0
      wheelLockedUntilRef.current = now + 420
      stepDevice(dir)
    }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (n <= 1 || e.button !== 0) return
    if ((e.target as HTMLElement | null)?.closest('.er-circle-btn')) return
    dragStartXRef.current = e.clientX
    dragPointerIdRef.current = e.pointerId
    dragMovedRef.current = false
    setIsDragging(true)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartXRef.current === null) return
    const rawDx = e.clientX - dragStartXRef.current
    if (Math.abs(rawDx) > 6) {
      dragMovedRef.current = true
    }
    const clamped = Math.max(-88, Math.min(88, rawDx * 0.45))
    setDragOffset(clamped)
  }

  const finishPointerDrag = (clientX?: number) => {
    if (dragStartXRef.current === null) return
    const dx = typeof clientX === 'number' ? clientX - dragStartXRef.current : 0
    dragStartXRef.current = null
    dragPointerIdRef.current = null
    setIsDragging(false)
    setDragOffset(0)

    if (Math.abs(dx) >= 44) {
      stepDevice(dx < 0 ? 1 : -1)
    }
    window.setTimeout(() => {
      dragMovedRef.current = false
    }, 40)
  }

  const stageCls = `er-fan-stage ${n > 1 ? 'draggable' : ''} ${isDragging ? 'dragging' : ''}`

  return (
    <div className="relative flex w-full flex-col items-center">
      {/* 3D Perspective Stage */}
      <div
        className="relative w-full"
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => {
          if (dragPointerIdRef.current === e.pointerId || dragStartXRef.current !== null) {
            finishPointerDrag(e.clientX)
          }
        }}
        onPointerCancel={() => finishPointerDrag()}
        onPointerLeave={() => {
          if (dragStartXRef.current !== null) finishPointerDrag()
        }}
      >
        <div className={stageCls}>
          <div
            className="er-fan-track"
            style={{
              transform: `translate3d(${dragOffset}px, 0, 0)`,
              transition: isDragging
                ? 'none'
                : 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            {n === 1 && (
              <>
                <div
                  aria-hidden="true"
                  className="er-fan-ghost"
                  style={{
                    transform: 'translate3d(calc(var(--er-fan-spread-1) * -1), 0px, -74px) rotateY(48deg) scale(0.86)',
                    zIndex: 10,
                    opacity: 0.56,
                  }}
                />
                <div
                  aria-hidden="true"
                  className="er-fan-ghost"
                  style={{
                    transform: 'translate3d(var(--er-fan-spread-1), 0px, -74px) rotateY(-48deg) scale(0.86)',
                    zIndex: 10,
                    opacity: 0.56,
                  }}
                />
              </>
            )}

            {devices.map((dev, idx) => {
              const d = getSignedOffset(idx)
              const isActive = d === 0
              const isHovered = hoveredId === dev.id && !isDragging
              const motionStyle = getCardMotion(d, isHovered)

              return (
                <div
                  key={dev.id}
                  role="button"
                  tabIndex={0}
                  aria-label={isActive ? `${dev.name}（${activeCueLabel || '点击进入桌面'}）` : dev.name}
                  aria-pressed={isActive}
                  data-device-id={dev.id}
                  data-fan-offset={d}
                  onMouseEnter={() => setHoveredId(dev.id)}
                  onMouseLeave={() => setHoveredId((cur) => (cur === dev.id ? null : cur))}
                  onClick={() => {
                    if (dragMovedRef.current) return
                    if (isActive) {
                      onActivateDevice(dev)
                    } else {
                      onSelect(dev.id, d > 0 ? 1 : -1)
                    }
                  }}
                  onContextMenu={(e) => onContextMenuDevice(e, dev)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      if (isActive) onActivateDevice(dev)
                      else onSelect(dev.id, d >= 0 ? 1 : -1)
                    }
                  }}
                  style={motionStyle}
                  className={`er-fan-card outline-none ${isActive ? 'active' : ''}`}
                >
                  <DeviceScreenSnapshot
                    device={dev}
                    liveDataUrl={deviceSnapshots?.[dev.id]}
                    isActive={isActive}
                  />
                  {isActive && activeCueLabel && (
                    <div className="er-screen-enter-cue" aria-hidden="true">
                      {dev.status === 'sleeping' ? (
                        <Power className="h-3 w-3 text-[#FBBF24]" />
                      ) : (
                        <ArrowUpRight className="h-3 w-3 text-[#60A5FA]" />
                      )}
                      <span>{activeCueLabel}</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* Left / Right Subtle Stage Stepper Buttons */}
        {n > 1 && (
          <>
            <button
              type="button"
              onClick={() => stepDevice(-1)}
              aria-label="上一台设备"
              className="er-circle-btn sm absolute left-2 top-1/2 z-40 -translate-y-1/2 opacity-75 hover:opacity-100"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => stepDevice(1)}
              aria-label="下一台设备"
              className="er-circle-btn sm absolute right-2 top-1/2 z-40 -translate-y-1/2 opacity-75 hover:opacity-100"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>

      {/* Minimal Fleet Pill Strip Below the Pure Snapshot Cards */}
      <div className="mt-1.5 flex max-w-full flex-wrap items-center justify-center gap-1.5 px-2">
        {devices.map((dev, idx) => {
          const isActive = dev.id === devices[activeIdx]?.id
          const isOnline = dev.status === 'online' || dev.status === 'controlled'
          const dotCls = dev.status === 'sleeping' ? 'relay' : isOnline ? 'online' : 'offline'
          return (
            <button
              key={dev.id}
              type="button"
              onClick={() => {
                const offset = getSignedOffset(idx)
                const dir: -1 | 1 = offset < 0 ? -1 : 1
                onSelect(dev.id, dir)
              }}
              onContextMenu={(e) => onContextMenuDevice(e, dev)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] transition ${
                isActive
                  ? 'border border-[var(--er-border-strong)] bg-[var(--er-surface)] font-semibold text-[var(--er-text)] shadow-[var(--er-btn-shadow)]'
                  : 'border border-transparent font-medium text-[var(--er-text-3)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]'
              }`}
            >
              <span className={`er-dot ${dotCls}`} />
              <span className="max-w-[124px] truncate">{dev.name}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
