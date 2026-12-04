import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import {
  Check,
  Edit3,
  ExternalLink,
  PanelLeft,
  Plus,
  RefreshCw,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react'

export interface TerminalSessionSummary {
  id: string
  name: string
  isTmux: boolean
  isPty?: boolean
  windows?: number
  attached?: boolean
  cols?: number
  rows?: number
  cwd?: string
  shell?: string
  createdAt?: number
  lastActivityAt?: number
}

interface OpenTab {
  termId: string
  name: string
  isTmux: boolean
  isPty: boolean
  exited: boolean
  exitCode?: number
  initialScrollback?: string
}

export type TerminalRpcFn = (action: string, payload?: Record<string, any>) => Promise<any>

export interface TerminalWorkspaceProps {
  deviceName: string
  deviceIp?: string
  isLocal: boolean
  rpc: TerminalRpcFn
  onOutput: (cb: (payload: { termId: string; data: string }) => void) => () => void
  onExit: (cb: (payload: { termId: string; code: number }) => void) => () => void
  onClose?: () => void
  onPopOut?: (activeTermId: string | null) => void
  standalone?: boolean
  initialSessionId?: string
  transportLabel?: string
}

const XTERM_THEME = {
  background: '#0B101B',
  foreground: '#E2E8F0',
  cursor: '#10B981',
  cursorAccent: '#0B101B',
  selectionBackground: 'rgba(96, 165, 250, 0.34)',
  black: '#1E293B',
  red: '#F87171',
  green: '#34D399',
  yellow: '#F59E0B',
  blue: '#60A5FA',
  magenta: '#C084FC',
  cyan: '#2DD4BF',
  white: '#E2E8F0',
  brightBlack: '#64748B',
  brightRed: '#FB7185',
  brightGreen: '#4ADE80',
  brightYellow: '#FBBF24',
  brightBlue: '#93C5FD',
  brightMagenta: '#D8B4FE',
  brightCyan: '#5EEAD4',
  brightWhite: '#F8FAFC',
}

interface XtermPaneProps {
  termId: string
  active: boolean
  fontSize: number
  initialScrollback?: string
  rpc: TerminalRpcFn
  registerTerminal: (termId: string, term: XTerm | null, fit: FitAddon | null) => void
  onFirstFit?: (termId: string, cols: number, rows: number) => void
}

const XtermPane: React.FC<XtermPaneProps> = ({
  termId,
  active,
  fontSize,
  initialScrollback,
  rpc,
  registerTerminal,
  onFirstFit,
}) => {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const resizeTimerRef = useRef<number | null>(null)
  const activeRef = useRef(active)
  activeRef.current = active

  useEffect(() => {
    const el = hostRef.current
    if (!el) return

    const term = new XTerm({
      cursorBlink: true,
      cursorStyle: 'block',
      fontFamily:
        "'JetBrains Mono', 'SF Mono', Menlo, Monaco, 'Cascadia Mono', Consolas, monospace",
      fontSize,
      lineHeight: 1.32,
      scrollback: 5000,
      allowProposedApi: true,
      macOptionIsMeta: true,
      theme: XTERM_THEME,
    })

    const fit = new FitAddon()
    const links = new WebLinksAddon()
    term.loadAddon(fit)
    term.loadAddon(links)
    term.open(el)

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      if (e.metaKey && e.key.toLowerCase() === 'c' && term.hasSelection()) {
        navigator.clipboard?.writeText(term.getSelection()).catch(() => {})
        return false
      }
      if (e.metaKey && e.key.toLowerCase() === 'k') {
        term.clear()
        return false
      }
      return true
    })

    if (initialScrollback) {
      term.write(initialScrollback)
    }

    termRef.current = term
    fitRef.current = fit
    registerTerminal(termId, term, fit)

    const fitAndNotify = () => {
      if (!activeRef.current || !el.clientWidth || !el.clientHeight) return
      try {
        fit.fit()
        rpc('term:resize', { termId, cols: term.cols, rows: term.rows }).catch(() => {})
      } catch {
        // ignore layout transition fit error
      }
    }

    const inputDisp = term.onData((data) => {
      rpc('term:input', { termId, data }).catch(() => {})
    })

    requestAnimationFrame(() => {
      try {
        fit.fit()
        onFirstFit?.(termId, term.cols, term.rows)
        rpc('term:resize', { termId, cols: term.cols, rows: term.rows }).catch(() => {})
        if (activeRef.current) term.focus()
      } catch {
        // ignore initial fit error
      }
    })

    const ro = new ResizeObserver(() => {
      if (!activeRef.current) return
      if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current)
      resizeTimerRef.current = window.setTimeout(fitAndNotify, 50)
    })
    ro.observe(el)

    return () => {
      if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current)
      ro.disconnect()
      inputDisp.dispose()
      registerTerminal(termId, null, null)
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [termId])

  useEffect(() => {
    const term = termRef.current
    const fit = fitRef.current
    if (!term || !fit) return
    term.options.fontSize = fontSize
    if (active) {
      requestAnimationFrame(() => {
        try {
          fit.fit()
          rpc('term:resize', { termId, cols: term.cols, rows: term.rows }).catch(() => {})
          term.focus()
        } catch {
          // ignore
        }
      })
    }
  }, [active, fontSize, rpc, termId])

  return (
    <div
      ref={hostRef}
      onClick={() => termRef.current?.focus()}
      className={`h-full w-full p-2 ${active ? 'block' : 'hidden'}`}
    />
  )
}

export const TerminalWorkspace: React.FC<TerminalWorkspaceProps> = ({
  deviceName,
  deviceIp,
  isLocal,
  rpc,
  onOutput,
  onExit,
  onClose,
  onPopOut,
  standalone = false,
  initialSessionId,
  transportLabel,
}) => {
  const [tabs, setTabs] = useState<OpenTab[]>([])
  const [activeTermId, setActiveTermId] = useState<string | null>(null)
  const [remoteSessions, setRemoteSessions] = useState<TerminalSessionSummary[]>([])
  const [envInfo, setEnvInfo] = useState<{
    hasTmux: boolean
    hasPty?: boolean
    hasRustPty?: boolean
    ptyBackend?: string
    tmuxVersion?: string
  } | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(true)
  const [fontSize, setFontSize] = useState(13)
  const [editingTabId, setEditingTabId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [loadingSessions, setLoadingSessions] = useState(false)

  const termInstancesRef = useRef<Map<string, { term: XTerm; fit: FitAddon }>>(new Map())
  const earlyQueueRef = useRef<Map<string, string[]>>(new Map())
  const tabsRef = useRef<OpenTab[]>([])
  tabsRef.current = tabs
  const activeTabIdRef = useRef<string | null>(null)
  activeTabIdRef.current = activeTermId

  const refreshSessions = useCallback(async () => {
    setLoadingSessions(true)
    try {
      const res = await rpc('term:list', {})
      if (res?.ok && Array.isArray(res.sessions)) {
        setRemoteSessions(res.sessions)
      }
      return res?.sessions || []
    } catch {
      return []
    } finally {
      setLoadingSessions(false)
    }
  }, [rpc])

  const registerTerminal = useCallback(
    (termId: string, term: XTerm | null, fit: FitAddon | null) => {
      if (term && fit) {
        termInstancesRef.current.set(termId, { term, fit })
        const queued = earlyQueueRef.current.get(termId)
        if (queued?.length) {
          for (const chunk of queued) term.write(chunk)
          earlyQueueRef.current.delete(termId)
        }
      } else {
        termInstancesRef.current.delete(termId)
      }
    },
    []
  )

  const openOrFocusTab = useCallback(
    async (opts?: { termId?: string; name?: string; attachExisting?: boolean }) => {
      const targetId =
        opts?.termId ||
        `${isLocal ? 'lterm' : 'rterm'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      const alreadyOpen = tabsRef.current.find((t) => t.termId === targetId)
      if (alreadyOpen) {
        setActiveTermId(targetId)
        return
      }

      const defaultName = opts?.name || `zsh-${tabsRef.current.length + 1}`
      try {
        const res = opts?.attachExisting
          ? await rpc('term:attach', { termId: targetId, cols: 100, rows: 30, replay: true })
          : await rpc('term:open', {
              termId: targetId,
              cwd: '~',
              name: defaultName,
              cols: 100,
              rows: 30,
              attachExisting: true,
            })

        if (!res?.ok) {
          throw new Error(res?.error || '打开终端会话失败')
        }

        const resolvedId = res.termId || targetId
        setTabs((prev) => {
          if (prev.some((t) => t.termId === resolvedId)) return prev
          return [
            ...prev,
            {
              termId: resolvedId,
              name: res.name || defaultName,
              isTmux: Boolean(res.isTmux),
              isPty: res.isPty !== false,
              exited: false,
              initialScrollback: res.scrollback || '',
            },
          ]
        })
        setActiveTermId(resolvedId)
        await refreshSessions()
      } catch (err: any) {
        const fallbackId = targetId
        setTabs((prev) => [
          ...prev,
          {
            termId: fallbackId,
            name: defaultName,
            isTmux: false,
            isPty: false,
            exited: true,
            initialScrollback: `\r\n\x1b[31m[无法连接到远端 PTY: ${err?.message || String(err)}]\x1b[0m\r\n`,
          },
        ])
        setActiveTermId(fallbackId)
      }
    },
    [isLocal, refreshSessions, rpc]
  )

  // Subscribe PTY output & exit streams
  useEffect(() => {
    const unsubOut = onOutput(({ termId, data }) => {
      const entry = termInstancesRef.current.get(termId)
      if (entry) {
        entry.term.write(data)
      } else {
        const q = earlyQueueRef.current.get(termId) || []
        q.push(data)
        if (q.length > 500) q.shift()
        earlyQueueRef.current.set(termId, q)
      }
    })
    const unsubExit = onExit(({ termId, code }) => {
      const entry = termInstancesRef.current.get(termId)
      if (entry) {
        entry.term.write(`\r\n\x1b[90m[进程已退出 code=${code ?? 0}]\x1b[0m\r\n`)
      }
      setTabs((prev) =>
        prev.map((t) => (t.termId === termId ? { ...t, exited: true, exitCode: code } : t))
      )
      refreshSessions()
    })
    return () => {
      unsubOut()
      unsubExit()
    }
  }, [onExit, onOutput, refreshSessions])

  // Initial bootstrap: check env, list persistent sessions, attach existing or open fresh tab
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const env = await rpc('term:check_env', {})
        if (!cancelled && env?.ok) setEnvInfo(env)
      } catch {
        // ignore env error
      }
      const list: TerminalSessionSummary[] = await refreshSessions()
      if (cancelled) return

      if (initialSessionId) {
        const found = list.find((s) => s.id === initialSessionId || s.name === initialSessionId)
        await openOrFocusTab({
          termId: initialSessionId,
          name: found?.name || initialSessionId,
          attachExisting: Boolean(found),
        })
      } else if (list.length > 0) {
        const target = list[0]
        await openOrFocusTab({
          termId: target.id,
          name: target.name,
          attachExisting: true,
        })
      } else {
        await openOrFocusTab({ name: 'zsh-1' })
      }
    })()

    return () => {
      cancelled = true
      // Detach (not kill!) on unmount so tmux/PTY background sessions stay alive
      for (const tab of tabsRef.current) {
        if (!tab.exited) {
          rpc('term:detach', { termId: tab.termId }).catch(() => {})
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Refit active pane whenever drawer toggles
  useEffect(() => {
    if (!activeTermId) return
    const entry = termInstancesRef.current.get(activeTermId)
    if (!entry) return
    const timer = window.setTimeout(() => {
      try {
        entry.fit.fit()
        rpc('term:resize', { termId: activeTermId, cols: entry.term.cols, rows: entry.term.rows }).catch(() => {})
      } catch {
        // ignore
      }
    }, 60)
    return () => window.clearTimeout(timer)
  }, [activeTermId, drawerOpen, rpc])

  const handleCloseTab = async (termId: string, killProcess = false) => {
    if (killProcess) {
      await rpc('term:kill', { termId }).catch(() => {})
    } else {
      await rpc('term:detach', { termId }).catch(() => {})
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.termId !== termId)
      if (activeTermId === termId) {
        setActiveTermId(next[0]?.termId || null)
      }
      return next
    })
    await refreshSessions()
  }

  const handleKillSession = async (termId: string) => {
    await rpc('term:kill', { termId }).catch(() => {})
    setTabs((prev) => {
      const next = prev.filter((t) => t.termId !== termId)
      if (activeTermId === termId) {
        setActiveTermId(next[0]?.termId || null)
      }
      return next
    })
    await refreshSessions()
  }

  const commitRename = async (termId: string) => {
    const clean = editingName.trim()
    setEditingTabId(null)
    if (!clean) return
    const res = await rpc('term:rename', { termId, name: clean }).catch(() => null)
    const nextName = res?.name || clean
    setTabs((prev) => prev.map((t) => (t.termId === termId ? { ...t, name: nextName } : t)))
    await refreshSessions()
  }

  const sendCtrlC = () => {
    if (!activeTermId) return
    rpc('term:input', { termId: activeTermId, data: '\x03' }).catch(() => {})
    termInstancesRef.current.get(activeTermId)?.term.focus()
  }

  const clearActive = () => {
    if (!activeTermId) return
    termInstancesRef.current.get(activeTermId)?.term.clear()
    termInstancesRef.current.get(activeTermId)?.term.focus()
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--er-surface)] text-[var(--er-text)]">
      {/* Top Title & Tab Bar */}
      <div
        style={standalone ? ({ WebkitAppRegion: 'drag' } as React.CSSProperties) : undefined}
        className={`flex shrink-0 items-center justify-between gap-2 border-b border-[var(--er-border)] bg-[var(--er-sidebar)] px-3 py-2 ${
          standalone ? 'pl-20' : ''
        }`}
      >
        <div
          style={standalone ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : undefined}
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
        >
          <button
            onClick={() => setDrawerOpen((v) => !v)}
            title={drawerOpen ? '隐藏会话侧栏' : '展开会话侧栏'}
            className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium transition ${
              drawerOpen
                ? 'bg-[var(--er-accent-tint)] text-[var(--er-accent)]'
                : 'bg-[var(--er-subtle)] text-[var(--er-text-2)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]'
            }`}
          >
            <PanelLeft className="h-3.5 w-3.5" />
            <span>会话 ({remoteSessions.length})</span>
          </button>

          <div className="mx-0.5 flex shrink-0 items-center gap-1.5 px-1 text-[12px] font-semibold text-[var(--er-text)]">
            <TerminalIcon className="h-3.5 w-3.5 text-[var(--er-online)]" />
            <span className="max-w-[140px] truncate">{deviceName}</span>
            <span className="font-metric rounded bg-[var(--er-online-tint)] px-1.5 py-0.5 text-[10px] text-[var(--er-online)]">
              {transportLabel || (isLocal ? '本机 PTY' : deviceIp || '远端 PTY')}
            </span>
            {envInfo?.hasRustPty && (
              <span className="font-metric rounded bg-[var(--er-online-tint)] px-1.5 py-0.5 text-[10px] text-[var(--er-online)]">
                Rust PTY
              </span>
            )}
            {envInfo?.hasTmux && (
              <span className="font-metric rounded bg-[var(--er-accent-tint)] px-1.5 py-0.5 text-[10px] text-[var(--er-accent)]">
                {envInfo.tmuxVersion || 'tmux'}
              </span>
            )}
          </div>

          <div className="mx-0.5 h-4 w-px shrink-0 bg-[var(--er-border)]" />

          {/* Multi-tab strip */}
          {tabs.map((tab) => {
            const isActive = tab.termId === activeTermId
            const isEditing = editingTabId === tab.termId
            return (
              <div
                key={tab.termId}
                onClick={() => setActiveTermId(tab.termId)}
                onDoubleClick={() => {
                  setEditingTabId(tab.termId)
                  setEditingName(tab.name)
                }}
                title="点击切换 · 双击重命名 · Shift+点击关闭可终止进程"
                className={`group flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                  isActive
                    ? 'border-[var(--er-online)]/40 bg-[var(--er-surface)] text-[var(--er-text)] shadow-[var(--er-btn-shadow)]'
                    : 'border-transparent bg-transparent text-[var(--er-text-2)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    tab.exited ? 'bg-[var(--er-text-3)]' : 'bg-[var(--er-online)]'
                  }`}
                />
                {isEditing ? (
                  <input
                    autoFocus
                    value={editingName}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setEditingName(e.target.value)}
                    onBlur={() => commitRename(tab.termId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename(tab.termId)
                      if (e.key === 'Escape') setEditingTabId(null)
                    }}
                    className="w-24 rounded bg-[var(--er-bg)] px-1 text-[11px] text-[var(--er-text)] outline-none ring-1 ring-[var(--er-accent)]"
                  />
                ) : (
                  <span className="max-w-[110px] truncate font-mono">{tab.name}</span>
                )}
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleCloseTab(tab.termId, e.shiftKey)
                  }}
                  title="分离标签（按住 Shift 点击直接终止进程）"
                  className="rounded p-0.5 text-[var(--er-text-3)] opacity-70 hover:bg-[var(--er-hover)] hover:text-[var(--er-text)] group-hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )
          })}

          <button
            onClick={() => openOrFocusTab({ name: `zsh-${tabs.length + 1}` })}
            title="新建持久终端标签"
            className="flex shrink-0 items-center justify-center rounded-lg bg-[var(--er-subtle)] p-1.5 text-[var(--er-text-2)] transition hover:bg-[var(--er-accent)] hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Right Quick Controls */}
        <div
          style={standalone ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : undefined}
          className="flex shrink-0 items-center gap-1"
        >
          <button
            onClick={sendCtrlC}
            title="向当前终端发送中断信号 (Ctrl+C)"
            className="rounded-lg bg-[var(--er-subtle)] px-2 py-1 font-mono text-[11px] text-[var(--er-text-2)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
          >
            Ctrl+C
          </button>
          <button
            onClick={clearActive}
            title="清空当前屏幕缓冲"
            className="rounded-lg bg-[var(--er-subtle)] px-2 py-1 text-[11px] text-[var(--er-text-2)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
          >
            清屏
          </button>
          <div className="flex items-center rounded-lg bg-[var(--er-subtle)] px-1 py-0.5 text-[11px]">
            <button
              onClick={() => setFontSize((s) => Math.max(11, s - 1))}
              className="px-1.5 text-[var(--er-text-2)] hover:text-[var(--er-text)]"
              title="缩小字号"
            >
              A-
            </button>
            <span className="font-metric px-1 text-[10px] text-[var(--er-text-3)]">{fontSize}</span>
            <button
              onClick={() => setFontSize((s) => Math.min(20, s + 1))}
              className="px-1.5 text-[var(--er-text-2)] hover:text-[var(--er-text)]"
              title="放大字号"
            >
              A+
            </button>
          </div>
          {onPopOut && (
            <button
              onClick={() => onPopOut(activeTermId)}
              title="弹出为独立终端窗口（支持多窗口并排）"
              className="flex items-center gap-1 rounded-lg bg-[var(--er-accent-tint)] px-2.5 py-1 text-[11px] font-medium text-[var(--er-accent)] transition hover:bg-[var(--er-accent)] hover:text-white"
            >
              <ExternalLink className="h-3 w-3" />
              <span>独立窗口</span>
            </button>
          )}
          {onClose && (
            <button
              onClick={onClose}
              title="收起终端面板（后台会话保持运行）"
              className="ml-1 rounded-lg p-1.5 text-[var(--er-text-3)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Main Split Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {drawerOpen && (
          <aside className="flex w-56 shrink-0 flex-col border-r border-[var(--er-border)] bg-[var(--er-sidebar)]">
            <div className="flex items-center justify-between border-b border-[var(--er-border)] px-3 py-2 text-[11px] font-semibold text-[var(--er-text-2)]">
              <span>持久终端会话</span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => refreshSessions()}
                  title="刷新会话列表"
                  className="rounded p-1 text-[var(--er-text-3)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingSessions ? 'animate-spin' : ''}`} />
                </button>
                <button
                  onClick={() => openOrFocusTab({ name: `zsh-${remoteSessions.length + 1}` })}
                  title="新建会话"
                  className="rounded p-1 text-[var(--er-online)] hover:bg-[var(--er-hover)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              {remoteSessions.length === 0 ? (
                <div className="px-2 py-4 text-center text-[11px] text-[var(--er-text-3)]">
                  暂无后台活跃会话
                </div>
              ) : (
                remoteSessions.map((sess) => {
                  const isOpenTab = tabs.some((t) => t.termId === sess.id)
                  const isActive = sess.id === activeTermId
                  const isEditing = editingTabId === `side:${sess.id}`
                  return (
                    <div
                      key={sess.id}
                      onClick={() =>
                        openOrFocusTab({
                          termId: sess.id,
                          name: sess.name,
                          attachExisting: true,
                        })
                      }
                      className={`group flex cursor-pointer items-center justify-between gap-1.5 rounded-lg px-2.5 py-2 text-[11.5px] transition ${
                        isActive
                          ? 'bg-[var(--er-accent-tint)] text-[var(--er-text)] ring-1 ring-[var(--er-accent)]/45'
                          : 'text-[var(--er-text-2)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              isOpenTab ? 'bg-[var(--er-online)]' : 'bg-[var(--er-warn)]'
                            }`}
                          />
                          {isEditing ? (
                            <input
                              autoFocus
                              value={editingName}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setEditingName(e.target.value)}
                              onBlur={() => commitRename(sess.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitRename(sess.id)
                                if (e.key === 'Escape') setEditingTabId(null)
                              }}
                              className="w-full rounded bg-[var(--er-surface)] px-1 text-[11px] text-[var(--er-text)] outline-none ring-1 ring-[var(--er-accent)]"
                            />
                          ) : (
                            <span className="truncate font-mono font-medium">{sess.name}</span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--er-text-3)]">
                          <span>{sess.isTmux ? 'tmux' : sess.isPty !== false ? 'PTY' : 'pipe'}</span>
                          <span>·</span>
                          <span>{isOpenTab ? '已挂载' : '后台保活'}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            if (isEditing) {
                              commitRename(sess.id)
                            } else {
                              setEditingTabId(`side:${sess.id}`)
                              setEditingName(sess.name)
                            }
                          }}
                          title="重命名会话"
                          className="rounded p-1 text-[var(--er-text-3)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
                        >
                          {isEditing ? <Check className="h-3 w-3" /> : <Edit3 className="h-3 w-3" />}
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            handleKillSession(sess.id)
                          }}
                          title="彻底结束该终端会话"
                          className="rounded p-1 text-[var(--er-text-3)] hover:bg-[var(--er-danger-tint)] hover:text-[var(--er-danger)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            <div className="border-t border-[var(--er-border)] px-3 py-2 text-[10px] leading-relaxed text-[var(--er-text-3)]">
              关闭标签默认保持后台运行（支持 vim / htop / claude / Ctrl+C）
            </div>
          </aside>
        )}

        {/* xterm Viewport Container (always dark Midnight Aerospace canvas for PTY ANSI contrast) */}
        <div className="relative min-h-0 flex-1 overflow-hidden bg-[#0B101B]">
          {tabs.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-[#94A3B8]">
              <TerminalIcon className="h-8 w-8 text-[#10B981]/75" />
              <div className="text-[13px]">当前没有打开的终端标签</div>
              <button
                onClick={() => openOrFocusTab({ name: 'zsh-1' })}
                className="flex items-center gap-1.5 rounded-xl bg-[#60A5FA] px-4 py-2 text-[12px] font-semibold text-[#0B0F17] transition hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建终端会话</span>
              </button>
            </div>
          ) : (
            tabs.map((tab) => (
              <XtermPane
                key={tab.termId}
                termId={tab.termId}
                active={tab.termId === activeTermId}
                fontSize={fontSize}
                initialScrollback={tab.initialScrollback}
                rpc={rpc}
                registerTerminal={registerTerminal}
              />
            ))
          )}
        </div>
      </div>
    </div>
  )
}
