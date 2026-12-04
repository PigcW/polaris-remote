import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'

export interface SegOption<T extends string> {
  value: T
  label: React.ReactNode
  icon?: React.ReactNode
}

interface SlidingSegmentedProps<T extends string> {
  options: SegOption<T>[]
  value: T
  onChange: (value: T) => void
  variant?: 'sky' | 'surface'
  className?: string
  ariaLabel?: string
}

/**
 * Spring-animated segmented control with measured gliding pill thumb.
 */
export function SlidingSegmented<T extends string>({
  options,
  value,
  onChange,
  variant = 'surface',
  className = '',
  ariaLabel,
}: SlidingSegmentedProps<T>) {
  const shellRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(false)
  const [geom, setGeom] = useState<{ left: number; width: number; ready: boolean }>({
    left: 3,
    width: 0,
    ready: false,
  })
  const [animate, setAnimate] = useState(false)

  const measure = useCallback(() => {
    const shell = shellRef.current
    if (!shell) return
    const activeBtn = Array.from(shell.querySelectorAll<HTMLButtonElement>('[data-seg-val]')).find(
      (btn) => btn.getAttribute('data-seg-val') === value
    )
    if (!activeBtn) return
    const w = activeBtn.offsetWidth
    const l = activeBtn.offsetLeft
    if (w <= 0) return
    setGeom({ left: l, width: w, ready: true })
    if (!mountedRef.current) {
      mountedRef.current = true
      requestAnimationFrame(() => setAnimate(true))
    }
  }, [value])

  useLayoutEffect(() => {
    measure()
    const raf = requestAnimationFrame(measure)
    const shell = shellRef.current
    if (!shell || typeof ResizeObserver === 'undefined') {
      return () => cancelAnimationFrame(raf)
    }
    const ro = new ResizeObserver(() => measure())
    ro.observe(shell)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [measure, options.length])

  return (
    <div
      ref={shellRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`er-seg-shell ${variant} ${className}`}
    >
      {geom.ready && (
        <span
          aria-hidden="true"
          className={`er-seg-glider ${variant} ${animate ? '' : 'no-anim'}`}
          style={{
            width: `${geom.width}px`,
            transform: `translate3d(${geom.left}px, 0, 0)`,
          }}
        />
      )}
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            data-seg-val={opt.value}
            onClick={() => onChange(opt.value)}
            className={`er-seg-btn ${active ? 'active' : ''}`}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </button>
        )
      })}
    </div>
  )
}

interface PrecisionSliderProps {
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
  compact?: boolean
  accent?: 'blue' | 'emerald'
  showBubble?: boolean
  formatBubble?: (val: number) => string
  ariaLabel?: string
  title?: string
  className?: string
}

/**
 * Hardware-tactile range slider with spring thumb scale, drag glow halo, and 0.00 px alignment.
 */
export const PrecisionSlider: React.FC<PrecisionSliderProps> = ({
  value,
  min,
  max,
  step = 1,
  onChange,
  compact = false,
  accent = 'blue',
  showBubble = false,
  formatBubble,
  ariaLabel,
  title,
  className = '',
}) => {
  const [hovered, setHovered] = useState(false)
  const [dragging, setDragging] = useState(false)

  const clamped = Math.min(max, Math.max(min, value))
  const ratio = max > min ? (clamped - min) / (max - min) : 0
  const thumbSize = compact ? 14 : 16
  const pct = (ratio * 100).toFixed(2)
  const offset = ((0.5 - ratio) * thumbSize).toFixed(2)
  const posCss = `calc(${pct}% + ${offset}px)`

  const stage = (
    <div
      className={`er-slider-stage ${compact ? 'compact' : ''} ${className}`}
      data-hovered={hovered ? 'true' : 'false'}
      data-dragging={dragging ? 'true' : 'false'}
      data-accent={accent}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={title}
    >
      <div className="er-slider-track">
        <div className="er-slider-fill" style={{ width: posCss }} />
      </div>
      <span className="er-slider-thumb" style={{ left: posCss }} aria-hidden="true" />
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={clamped}
        aria-label={ariaLabel}
        onPointerDown={() => setDragging(true)}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onBlur={() => setDragging(false)}
        onChange={(e) => onChange(Number(e.target.value))}
        className="er-slider-hit"
      />
    </div>
  )

  if (!showBubble) {
    return stage
  }

  return (
    <div className="er-slider-wrap">
      <span
        className="er-slider-bubble"
        data-dragging={dragging ? 'true' : 'false'}
        style={{ left: posCss }}
      >
        {formatBubble ? formatBubble(clamped) : `${clamped}`}
      </span>
      {stage}
    </div>
  )
}

export interface ConnectedNavItem<T extends string> {
  id: T
  label: string
  icon: React.ReactNode
  badge?: number
  indented?: boolean
  sectionLabel?: string
  dotStatus?: 'online' | 'off'
  title?: string
}

interface ConnectedNavRailProps<T extends string> {
  items: ConnectedNavItem<T>[]
  activeId: T
  onSelect: (id: T) => void
  collapsed?: boolean
  className?: string
}

/**
 * Continuous cut-out sidebar navigation with matching-radius inverse concave fillets (@diegohaz style).
 */
export function ConnectedNavRail<T extends string>({
  items,
  activeId,
  onSelect,
  collapsed = false,
  className = '',
}: ConnectedNavRailProps<T>) {
  const railRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(false)
  const [hoveredId, setHoveredId] = useState<T | null>(null)
  const [activeGeom, setActiveGeom] = useState<{ top: number; height: number; ready: boolean }>({
    top: 0,
    height: 36,
    ready: false,
  })
  const [hoverGeom, setHoverGeom] = useState<{ top: number; height: number; visible: boolean }>({
    top: 0,
    height: 36,
    visible: false,
  })
  const [animate, setAnimate] = useState(false)

  const measureActive = useCallback(() => {
    const rail = railRef.current
    if (!rail) return
    const activeEl = Array.from(rail.querySelectorAll<HTMLButtonElement>('[data-nav-id]')).find(
      (btn) => btn.getAttribute('data-nav-id') === activeId
    )
    if (!activeEl) return
    const h = activeEl.offsetHeight
    const t = activeEl.offsetTop
    if (h <= 0) return
    setActiveGeom({ top: t, height: h, ready: true })
    if (!mountedRef.current) {
      mountedRef.current = true
      requestAnimationFrame(() => setAnimate(true))
    }
  }, [activeId])

  const measureHover = useCallback(
    (targetId: T | null) => {
      const rail = railRef.current
      if (!rail || !targetId || targetId === activeId) {
        setHoverGeom((prev) => ({ ...prev, visible: false }))
        return
      }
      const hoverEl = Array.from(rail.querySelectorAll<HTMLButtonElement>('[data-nav-id]')).find(
        (btn) => btn.getAttribute('data-nav-id') === targetId
      )
      if (!hoverEl) {
        setHoverGeom((prev) => ({ ...prev, visible: false }))
        return
      }
      setHoverGeom({ top: hoverEl.offsetTop, height: hoverEl.offsetHeight, visible: true })
    },
    [activeId]
  )

  useLayoutEffect(() => {
    measureActive()
    const raf = requestAnimationFrame(measureActive)
    const rail = railRef.current
    if (!rail || typeof ResizeObserver === 'undefined') {
      return () => cancelAnimationFrame(raf)
    }
    const ro = new ResizeObserver(() => measureActive())
    ro.observe(rail)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [measureActive, collapsed, items.length])

  useLayoutEffect(() => {
    measureHover(hoveredId)
  }, [hoveredId, measureHover])

  return (
    <div
      ref={railRef}
      onMouseLeave={() => setHoveredId(null)}
      className={`er-nav-rail ${className}`}
    >
      {/* Gliding hover pill for inactive items */}
      <span
        aria-hidden="true"
        className="er-nav-hover-pill"
        style={{
          height: `${hoverGeom.height}px`,
          transform: `translate3d(0, ${hoverGeom.top}px, 0)`,
          opacity: hoverGeom.visible ? 0.72 : 0,
        }}
      />

      {/* Continuous cut-out active glider with top & bottom inverse concave fillets (r=12px) */}
      {activeGeom.ready && (
        <span
          aria-hidden="true"
          className={`er-nav-glider ${animate ? '' : 'no-anim'}`}
          style={{
            height: `${activeGeom.height}px`,
            transform: `translate3d(0, ${activeGeom.top}px, 0)`,
          }}
        >
          <svg
            className="er-nav-fillet-top"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
          >
            <path d="M 12 0 A 11.5 11.5 0 0 1 0 11.5 L 0 13 L 12.5 13 Z" fill="var(--er-bg)" />
            <path
              d="M 11.5 0 A 11.5 11.5 0 0 1 0 11.5"
              fill="none"
              stroke="var(--er-border-strong)"
              strokeWidth="1"
            />
          </svg>
          <svg
            className="er-nav-fillet-bot"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
          >
            <path d="M 0 -1 L 12.5 -1 L 12.5 12 A 11.5 11.5 0 0 0 0 0.5 Z" fill="var(--er-bg)" />
            <path
              d="M 0 0.5 A 11.5 11.5 0 0 1 11.5 12"
              fill="none"
              stroke="var(--er-border-strong)"
              strokeWidth="1"
            />
          </svg>
        </span>
      )}

      {items.map((item) => {
        const active = item.id === activeId
        const isIndented = Boolean(item.indented && !collapsed)
        return (
          <React.Fragment key={item.id}>
            {!collapsed && item.sectionLabel && (
              <div className="er-sidebar-kicker mb-1 mt-3 px-3.5 first:mt-0">
                {item.sectionLabel}
              </div>
            )}
            <button
              type="button"
              data-nav-id={item.id}
              title={
                item.title ||
                (typeof item.badge === 'number' ? `${item.label} (${item.badge})` : item.label)
              }
              onMouseEnter={() => setHoveredId(item.id)}
              onClick={() => onSelect(item.id)}
              className={`er-nav-item select-none ${
                collapsed
                  ? 'h-10 justify-center pr-1.5 pl-1.5'
                  : `h-10 pr-3.5 ${isIndented ? 'pl-5' : 'pl-3.5'}`
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span
                  className={`flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[8px] transition-colors ${
                    active
                      ? 'bg-[var(--er-accent-tint)] text-[var(--er-accent)]'
                      : 'bg-transparent text-[var(--er-text-3)]'
                  }`}
                >
                  {item.icon}
                </span>
                {!collapsed && (
                  <span
                    className={`truncate transition-colors ${
                      isIndented ? 'text-[12.5px]' : 'text-[13.5px]'
                    } ${
                      active ? 'font-semibold text-[var(--er-text)]' : 'font-medium text-[var(--er-text-2)]'
                    }`}
                  >
                    {item.label}
                  </span>
                )}
              </span>
              {!collapsed && (
                <span className="flex shrink-0 items-center gap-1.5">
                  {item.dotStatus === 'online' && <span className="er-dot online" />}
                  {typeof item.badge === 'number' && (
                    <span
                      className={`font-metric rounded-full px-1.5 py-0.5 text-[10.5px] leading-none transition-colors ${
                        active
                          ? 'bg-[var(--er-accent-tint)] font-semibold text-[var(--er-accent)]'
                          : 'bg-[var(--er-hover)]/80 font-medium text-[var(--er-text-3)]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </span>
              )}
            </button>
          </React.Fragment>
        )
      })}
    </div>
  )
}
