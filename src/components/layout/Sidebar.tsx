import React, { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  HelpCircle,
  Laptop,
  LayoutGrid,
  LogIn,
  LogOut,
  Mail,
  MonitorSmartphone,
  PanelLeftClose,
  PanelLeftOpen,
  QrCode,
  Settings,
  Smartphone,
  UserCheck,
  Users,
  X,
} from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { EasyRemoteLogo, PolarisBrandLockup } from '../common/BrandIcons'
import { ConnectedNavRail, SlidingSegmented } from '../common/SlidingControls'
import { generateQrMatrix } from '../../utils/qrCode'
import { formatAccountDisplay, parseAccountIdentifier } from '../../../shared/accountIdentity.mjs'

const SIDEBAR_COLLAPSE_KEY = 'easyremote_sidebar_collapsed_v1'

export const Sidebar: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    devices,
    openSettings,
    pushToast,
    secondScreen,
    settings,
    localCodeId,
    signalingRttMs,
    isElectronRuntime,
    loginAccount,
    logoutAccount,
  } = useApp()
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === '1'
    } catch {
      return false
    }
  })
  const [userMenuOpen, setUserMenuOpen] = useState(false)
  const [qrOpen, setQrOpen] = useState(false)
  const [copiedLocalId, setCopiedLocalId] = useState(false)
  const [accountModalOpen, setAccountModalOpen] = useState(false)
  const [accountAuthMode, setAccountAuthMode] = useState<'login' | 'register'>('login')
  const [registerChannel, setRegisterChannel] = useState<'email' | 'phone'>('email')
  const [identifierInput, setIdentifierInput] = useState(
    () => settings.account?.email || settings.account?.phone || settings.account?.accountId || ''
  )
  const [emailInput, setEmailInput] = useState('')
  const [phoneInput, setPhoneInput] = useState('')
  const [nicknameInput, setNicknameInput] = useState(settings.account?.nickname || '')
  const [passwordInput, setPasswordInput] = useState('')
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [authSubmitting, setAuthSubmitting] = useState(false)
  const account = settings.account
  const accountDisplayLabel = formatAccountDisplay(account)
  const avatarChar = (account?.nickname || account?.email || '易').slice(0, 1).toUpperCase()
  const detectedLoginKind = identifierInput.trim() ? parseAccountIdentifier(identifierInput).type : null
  const isSecondScreenLive = Boolean(secondScreen.active && secondScreen.token && (secondScreen.lanUrl || secondScreen.publicUrl))
  const mobileUrl = secondScreen.lanUrl || secondScreen.publicUrl || ''
  const qrMatrix = isSecondScreenLive ? generateQrMatrix(mobileUrl) : []

  const localStation = devices.find((d) => d.isLocal) ?? devices[0]
  const displayStationId = localCodeId || localStation?.codeId || '--- --- ---'

  const openAccountModal = () => {
    const prefill = account?.email || (account?.phone && !account.phone.includes('*') ? account.phone : '') || account?.accountId || ''
    setIdentifierInput(prefill)
    setNicknameInput(account?.nickname || '')
    setPasswordInput('')
    setConfirmPasswordInput('')
    setShowPassword(false)
    setAccountModalOpen(true)
  }

  useEffect(() => {
    const onOpenAccount = () => openAccountModal()
    const onOpenSettingsAbout = () => openSettings('about')
    window.addEventListener('polaris:open-account', onOpenAccount)
    window.addEventListener('polaris:open-settings-about', onOpenSettingsAbout)
    return () => {
      window.removeEventListener('polaris:open-account', onOpenAccount)
      window.removeEventListener('polaris:open-settings-about', onOpenSettingsAbout)
    }
  }, [account?.accountId, account?.email, account?.nickname, account?.phone, openSettings])

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(SIDEBAR_COLLAPSE_KEY, next ? '1' : '0')
      } catch {
        // ignore
      }
      return next
    })
  }

  return (
    <aside
      className={`relative z-10 flex shrink-0 select-none flex-col justify-between overflow-visible bg-[var(--er-sidebar)] py-3.5 transition-[width] duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
        collapsed ? 'w-[68px] pl-2 pr-0' : 'w-[228px] 2xl:w-[252px] pl-3 pr-0'
      }`}
    >
      <div>
        {/* Natural Left-to-Right Brand Identity + Collapse Button */}
        {collapsed ? (
          <div className="mb-4 flex h-10 items-center justify-center pr-2">
            <button
              type="button"
              onClick={toggleCollapsed}
              title="展开侧边栏"
              aria-label="展开侧边栏"
              className="group relative flex h-9 w-9 items-center justify-center rounded-[11px] text-[var(--er-text-2)] transition hover:bg-[var(--er-hover)] hover:text-[var(--er-text)] active:scale-95"
            >
              <span className="transition-opacity duration-150 group-hover:opacity-0">
                <EasyRemoteLogo size={32} />
              </span>
              <PanelLeftOpen className="absolute h-4 w-4 opacity-0 transition-opacity duration-150 group-hover:opacity-100" />
            </button>
          </div>
        ) : (
          <div className="mb-4 flex h-10 items-center justify-between gap-2 pl-1 pr-3">
            <div className="flex min-w-0 items-center">
              <PolarisBrandLockup variant="sidebar" />
              <span className="sr-only">北极星 Polaris</span>
            </div>
            <button
              type="button"
              onClick={toggleCollapsed}
              title="收起侧边栏"
              aria-label="收起侧边栏"
              className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px] text-[var(--er-text-3)] transition hover:bg-[var(--er-hover)] hover:text-[var(--er-text)] active:scale-95"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Sculpted Continuous Cut-Out Navigation Rail */}
        <nav aria-label="主导航">
          <ConnectedNavRail
            activeId={activeTab === 'mine' ? 'all' : activeTab}
            onSelect={setActiveTab}
            collapsed={collapsed}
            items={[
              {
                id: 'all',
                label: '全部设备',
                sectionLabel: '设备工作台',
                icon: <LayoutGrid className="h-4 w-4" />,
                badge: devices.length,
              },
              {
                id: 'secondScreen',
                label: '无线副屏',
                sectionLabel: '跨屏协作',
                icon: <MonitorSmartphone className="h-4 w-4" />,
                dotStatus: isSecondScreenLive ? 'online' : undefined,
              },
              {
                id: 'assist',
                label: '远程协助',
                icon: <Users className="h-4 w-4" />,
              },
            ]}
          />
        </nav>
      </div>

      {/* Bottom Spatial Rail: Local Station Mini-Card + 2-Col Utility Tiles + Ceramic Account Capsule */}
      <div className={collapsed ? 'mr-2 space-y-2' : 'mr-3 space-y-2'}>
        {/* Compact Local Station Mini-Card (Expanded only) */}
        {!collapsed && (
          <div className="er-sidebar-station">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <span className="er-dot online" />
                <span className="text-[10px] font-semibold tracking-[0.04em] text-[var(--er-text-3)]">
                  本机节点
                </span>
              </span>
              <span className="font-metric rounded-full bg-[var(--er-subtle)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--er-text-2)]">
                {signalingRttMs > 0
                  ? `${signalingRttMs}ms`
                  : !isElectronRuntime && /^wss:\/\//i.test(settings.signalingUrl || '')
                    ? settings.account?.loggedIn
                      ? '云端'
                      : '待登录'
                    : '本地'}
              </span>
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="font-metric truncate text-[12.5px] font-medium tracking-[0.02em] text-[var(--er-text)]">
                {displayStationId}
              </span>
              <button
                type="button"
                onClick={() => {
                  const clean = displayStationId.replace(/\s+/g, '')
                  if (clean && !clean.includes('-')) {
                    navigator.clipboard?.writeText(clean).catch(() => {})
                  }
                  setCopiedLocalId(true)
                  window.setTimeout(() => setCopiedLocalId(false), 1400)
                  pushToast('success', `已复制本机设备 ID：${displayStationId}`)
                }}
                title="复制本机设备 ID"
                aria-label="复制本机设备 ID"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-[var(--er-text-3)] transition hover:bg-[var(--er-hover)] hover:text-[var(--er-text)] active:scale-95"
              >
                {copiedLocalId ? (
                  <Check className="h-3.5 w-3.5 text-[var(--er-online)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
        )}

        {/* 2-Column Utility Tiles (Expanded) / Centered Icon Buttons (Collapsed) */}
        {collapsed ? (
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => setQrOpen(true)}
              title="移动端接入"
              aria-label="移动端接入"
              className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--er-text-2)] transition hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
            >
              <QrCode className="h-4 w-4 text-[var(--er-text-3)]" />
            </button>
            <button
              type="button"
              onClick={() => openSettings('general')}
              title="偏好与安全"
              aria-label="偏好与安全"
              className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--er-text-2)] transition hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
            >
              <Settings className="h-4 w-4 text-[var(--er-text-3)]" />
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setQrOpen(true)}
              title="移动端接入"
              className="er-sidebar-tile"
            >
              <QrCode className="h-3.5 w-3.5 shrink-0 text-[var(--er-accent)]" />
              <span>扫码接入</span>
            </button>
            <button
              type="button"
              onClick={() => openSettings('general')}
              title="偏好与安全"
              className="er-sidebar-tile"
            >
              <Settings className="h-3.5 w-3.5 shrink-0 text-[var(--er-text-3)]" />
              <span>偏好安全</span>
            </button>
          </div>
        )}

        {/* Ceramic Account Capsule */}
        <div className="relative">
          {account?.loggedIn ? (
            collapsed ? (
              <button
                type="button"
                onClick={() => setUserMenuOpen((v) => !v)}
                title={`${account.nickname} (${accountDisplayLabel})`}
                className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-[var(--er-accent-tint)] text-[12px] font-semibold text-[var(--er-accent)] transition hover:opacity-90"
              >
                {avatarChar}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setUserMenuOpen((v) => !v)}
                className="er-sidebar-account"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--er-accent-tint)] text-[12px] font-semibold text-[var(--er-accent)]">
                    {avatarChar}
                    <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--er-surface)] bg-[var(--er-online)]" />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-semibold text-[var(--er-text)]">
                      {account.nickname}
                    </div>
                    <div className="font-metric truncate text-[10.5px] text-[var(--er-text-3)]">
                      {accountDisplayLabel}
                    </div>
                  </div>
                </div>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--er-text-3)]" />
              </button>
            )
          ) : collapsed ? (
            <button
              type="button"
              onClick={openAccountModal}
              title="登录北极星账号"
              className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--er-accent-tint)] text-[var(--er-accent)] transition hover:opacity-90"
            >
              <LogIn className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={openAccountModal}
              className="er-sidebar-account"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[10px] bg-[var(--er-accent-tint)] text-[var(--er-accent)]">
                  <LogIn className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[12.5px] font-semibold text-[var(--er-text)]">登录账号</div>
                  <div className="truncate text-[10.5px] text-[var(--er-text-3)]">同账号免密直连</div>
                </div>
              </div>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--er-text-3)]" />
            </button>
          )}

          {userMenuOpen && account?.loggedIn && (
            <div
              className={`er-pop-in absolute bottom-12 z-40 rounded-xl border border-[var(--er-border-strong)] bg-[var(--er-surface)] p-1.5 shadow-[var(--er-popover-shadow)] ${
                collapsed ? 'left-14 w-52' : 'left-0 w-full'
              }`}
            >
              <button
                onClick={() => {
                  setUserMenuOpen(false)
                  openAccountModal()
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--er-text)] hover:bg-[var(--er-hover)]"
              >
                <UserCheck className="h-3.5 w-3.5 text-[var(--er-accent)]" /> 切换账号
              </button>
              <button
                onClick={() => {
                  setUserMenuOpen(false)
                  pushToast('info', `在另一台电脑使用「${accountDisplayLabel}」登录，即可自动加入「全部设备」免确认直连`)
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--er-text)] hover:bg-[var(--er-hover)]"
              >
                <Laptop className="h-3.5 w-3.5 text-[var(--er-accent)]" /> 如何添加设备
              </button>
              <button
                onClick={() => {
                  setUserMenuOpen(false)
                  openSettings('security')
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--er-text)] hover:bg-[var(--er-hover)]"
              >
                <Settings className="h-3.5 w-3.5 text-[var(--er-text-2)]" /> 同账号安全设置
              </button>
              <button
                onClick={() => {
                  setUserMenuOpen(false)
                  pushToast('info', '支持 4K 144Hz 原画串流、真彩 4:4:4 与同账号免确认直连')
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--er-text)] hover:bg-[var(--er-hover)]"
              >
                <HelpCircle className="h-3.5 w-3.5 text-[var(--er-text-2)]" /> 常见问题
              </button>
              <div className="my-1 border-t border-[var(--er-border)]" />
              <button
                onClick={() => {
                  setUserMenuOpen(false)
                  logoutAccount()
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--er-danger)] hover:bg-[var(--er-danger-tint)]"
              >
                <LogOut className="h-3.5 w-3.5" /> 退出登录
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Account Login / Register Modal */}
      {accountModalOpen && (
        <div className="er-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm">
          <div className="er-pop-in w-full max-w-[408px] rounded-2xl border border-[var(--er-border-strong)] bg-[var(--er-surface)] p-6 shadow-[var(--er-popover-shadow)]">
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="er-t-card text-[var(--er-text)]">
                {accountAuthMode === 'register' ? '注册 EasyRemote 账号' : 'EasyRemote 账号登录'}
              </h3>
              <button
                type="button"
                onClick={() => setAccountModalOpen(false)}
                className="rounded-lg p-1 text-[var(--er-text-3)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
                aria-label="关闭账号弹窗"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mb-3.5 text-[12px] leading-relaxed text-[var(--er-text-2)]">
              支持邮箱或手机号注册登录；同账号设备自动归入工作台并开启免确认直连。
            </p>
            <SlidingSegmented
              variant="surface"
              className="mb-4"
              ariaLabel="账号操作模式"
              value={accountAuthMode}
              onChange={(m) => {
                setAccountAuthMode(m as 'login' | 'register')
                setPasswordInput('')
                setConfirmPasswordInput('')
              }}
              options={[
                { value: 'login', label: '登录账号' },
                { value: 'register', label: '注册新账号' },
              ]}
            />

            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (accountAuthMode === 'register') {
                  const rawTarget = registerChannel === 'email' ? emailInput.trim() : phoneInput.trim()
                  const parsed = parseAccountIdentifier(rawTarget, registerChannel)
                  if (parsed.type === 'invalid') {
                    pushToast('error', parsed.error || '请输入有效的注册信息')
                    return
                  }
                  if (passwordInput.trim().length < 6) {
                    pushToast('error', '请设置至少 6 位账号密码')
                    return
                  }
                  if (passwordInput !== confirmPasswordInput) {
                    pushToast('error', '两次输入的密码不一致')
                    return
                  }
                  setAuthSubmitting(true)
                  try {
                    const ok = await loginAccount({
                      identifier: parsed.value,
                      email: registerChannel === 'email' ? parsed.value : undefined,
                      phone: registerChannel === 'phone' ? parsed.value : undefined,
                      registerType: registerChannel,
                      nickname: nicknameInput.trim() || undefined,
                      password: passwordInput,
                      mode: 'register',
                    })
                    if (ok) {
                      setPasswordInput('')
                      setConfirmPasswordInput('')
                      setAccountModalOpen(false)
                    }
                  } finally {
                    setAuthSubmitting(false)
                  }
                  return
                }

                const parsedLogin = parseAccountIdentifier(identifierInput)
                if (parsedLogin.type === 'invalid') {
                  pushToast('error', parsedLogin.error || '请输入有效的邮箱、手机号或账号 ID')
                  return
                }
                if (passwordInput.trim().length < 4) {
                  pushToast('error', '请输入账号密码（至少 4 位）')
                  return
                }
                setAuthSubmitting(true)
                try {
                  const ok = await loginAccount({
                    identifier: parsedLogin.value,
                    password: passwordInput,
                    mode: 'login',
                  })
                  if (ok) {
                    setPasswordInput('')
                    setAccountModalOpen(false)
                  }
                } finally {
                  setAuthSubmitting(false)
                }
              }}
            >
              <div className="space-y-3">
                {accountAuthMode === 'register' ? (
                  <>
                    {/* Channel Selector: Email vs Phone */}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setRegisterChannel('email')}
                        className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-[12px] font-medium transition ${
                          registerChannel === 'email'
                            ? 'border-[var(--er-accent)]/55 bg-[var(--er-accent-tint)] text-[var(--er-accent)]'
                            : 'border-[var(--er-border)] bg-[var(--er-bg)] text-[var(--er-text-2)] hover:border-[var(--er-border-strong)] hover:text-[var(--er-text)]'
                        }`}
                      >
                        <Mail className="h-3.5 w-3.5" />
                        <span>邮箱注册</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setRegisterChannel('phone')}
                        className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-[12px] font-medium transition ${
                          registerChannel === 'phone'
                            ? 'border-[var(--er-accent)]/55 bg-[var(--er-accent-tint)] text-[var(--er-accent)]'
                            : 'border-[var(--er-border)] bg-[var(--er-bg)] text-[var(--er-text-2)] hover:border-[var(--er-border-strong)] hover:text-[var(--er-text)]'
                        }`}
                      >
                        <Smartphone className="h-3.5 w-3.5" />
                        <span>手机号注册</span>
                      </button>
                    </div>

                    {registerChannel === 'email' ? (
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-[var(--er-text-2)]">电子邮箱</label>
                        <div className="er-input-box h-10 px-3">
                          <Mail className="h-3.5 w-3.5 shrink-0 text-[var(--er-text-3)]" />
                          <input
                            type="email"
                            autoFocus
                            value={emailInput}
                            onChange={(e) => setEmailInput(e.target.value)}
                            placeholder="name@example.com"
                            className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--er-text)] placeholder:text-[var(--er-text-3)] outline-none"
                          />
                        </div>
                      </div>
                    ) : (
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-[var(--er-text-2)]">手机号码</label>
                        <div className="er-input-box h-10 px-3">
                          <span className="font-metric shrink-0 rounded-md bg-[var(--er-subtle)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--er-text-2)]">
                            +86
                          </span>
                          <input
                            type="tel"
                            autoFocus
                            value={phoneInput}
                            onChange={(e) => setPhoneInput(e.target.value.replace(/[^\d+\s-]/g, ''))}
                            placeholder="138 0013 8000"
                            className="font-metric min-w-0 flex-1 bg-transparent text-[13px] text-[var(--er-text)] placeholder:text-[var(--er-text-3)] outline-none"
                          />
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--er-text-2)]">
                        账号昵称 <span className="text-[var(--er-text-3)]">（可选）</span>
                      </label>
                      <input
                        value={nicknameInput}
                        onChange={(e) => setNicknameInput(e.target.value)}
                        placeholder={registerChannel === 'email' ? '留空将自动使用邮箱前缀' : '例如 Alex'}
                        className="w-full rounded-xl border border-[var(--er-border)] bg-[var(--er-bg)] px-3 py-2 text-[13px] text-[var(--er-text)] placeholder:text-[var(--er-text-3)] outline-none focus:border-[var(--er-accent)]"
                      />
                    </div>
                  </>
                ) : (
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--er-text-2)]">
                      邮箱 / 手机号 / 账号 ID
                    </label>
                    <div className="er-input-box h-10 px-3">
                      <input
                        autoFocus
                        value={identifierInput}
                        onChange={(e) => setIdentifierInput(e.target.value)}
                        placeholder="输入邮箱、11 位手机号或旧账号 ID"
                        className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--er-text)] placeholder:text-[var(--er-text-3)] outline-none"
                      />
                      {detectedLoginKind && detectedLoginKind !== 'invalid' && (
                        <span className="shrink-0 rounded-md bg-[var(--er-accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--er-accent)]">
                          {detectedLoginKind === 'email'
                            ? '邮箱'
                            : detectedLoginKind === 'phone'
                              ? '手机号'
                              : '账号 ID'}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--er-text-2)]">
                    {accountAuthMode === 'register' ? '设置密码' : '账号密码'}
                  </label>
                  <div className="er-input-box h-10 px-3">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      placeholder={
                        accountAuthMode === 'register' ? '请设置至少 6 位登录密码' : '请输入登录密码'
                      }
                      className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--er-text)] placeholder:text-[var(--er-text-3)] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      className="rounded p-1 text-[var(--er-text-3)] hover:text-[var(--er-text)]"
                    >
                      {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                {accountAuthMode === 'register' && (
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--er-text-2)]">确认密码</label>
                    <div className="er-input-box h-10 px-3">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={confirmPasswordInput}
                        onChange={(e) => setConfirmPasswordInput(e.target.value)}
                        placeholder="再次输入登录密码"
                        className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--er-text)] placeholder:text-[var(--er-text-3)] outline-none"
                      />
                    </div>
                    {confirmPasswordInput && passwordInput !== confirmPasswordInput && (
                      <p className="mt-1 text-[11px] text-[var(--er-danger)]">两次输入的密码不一致</p>
                    )}
                  </div>
                )}

                {accountAuthMode === 'login' && settings.account?.accountId && (
                  <div className="flex flex-wrap gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        const saved =
                          settings.account.email ||
                          (settings.account.phone && !settings.account.phone.includes('*')
                            ? settings.account.phone
                            : '') ||
                          settings.account.accountId
                        setIdentifierInput(saved)
                        setNicknameInput(settings.account.nickname || '')
                      }}
                      className="rounded-lg bg-[var(--er-accent-tint)] px-2.5 py-1 text-[11px] font-medium text-[var(--er-accent)] hover:opacity-85"
                    >
                      上次账号 {settings.account.nickname || '未命名'} ({formatAccountDisplay(settings.account)})
                    </button>
                  </div>
                )}

                {accountAuthMode === 'register' && (
                  <p className="rounded-xl bg-[var(--er-subtle)] px-3 py-2 text-[11px] leading-relaxed text-[var(--er-text-2)]">
                    注册成功后系统将自动分配专属 9 位 EasyRemote ID，跨设备同账号登录后免确认直连。
                  </p>
                )}
              </div>

              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAccountModalOpen(false)}
                  className="rounded-xl border border-[var(--er-border)] bg-[var(--er-subtle)] px-4 py-2 text-[12px] font-medium text-[var(--er-text-2)] hover:text-[var(--er-text)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="rounded-xl bg-[var(--er-cta-bg)] px-4 py-2 text-[12px] font-semibold text-[var(--er-cta-text)] transition hover:opacity-90 disabled:opacity-60"
                >
                  {authSubmitting ? '验证中...' : accountAuthMode === 'register' ? '确认注册' : '确认登录'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Mobile QR Popover Modal */}
      {qrOpen && (
        <div className="er-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm">
          <div className="er-pop-in w-80 rounded-2xl border border-[var(--er-border-strong)] bg-[var(--er-surface)] p-6 text-center shadow-[var(--er-popover-shadow)]">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-[var(--er-text)]">移动端 / iPad 无线接入</h3>
              <button
                onClick={() => setQrOpen(false)}
                className="rounded-lg p-1 text-[var(--er-text-3)] hover:bg-[var(--er-hover)] hover:text-[var(--er-text)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {isSecondScreenLive ? (
              <>
                <div className="mx-auto my-4 flex h-44 w-44 items-center justify-center rounded-2xl border border-[var(--er-border)] bg-white p-3">
                  <svg
                    width={150}
                    height={150}
                    viewBox={`0 0 ${qrMatrix.length} ${qrMatrix.length}`}
                    shapeRendering="crispEdges"
                  >
                    <rect width="100%" height="100%" fill="#FFFFFF" />
                    {qrMatrix.map((row, rIdx) =>
                      row.map((dark, cIdx) =>
                        dark ? (
                          <rect key={`${rIdx}-${cIdx}`} x={cIdx} y={rIdx} width={1} height={1} fill="#0F172A" />
                        ) : null
                      )
                    )}
                  </svg>
                </div>
                <p className="text-[12px] leading-relaxed text-[var(--er-text-2)]">
                  无线副屏会话已就绪，请用手机/iPad 扫码直连：
                </p>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(mobileUrl).catch(() => {})
                    pushToast('success', '已复制无线副屏接入链接')
                  }}
                  className="font-metric mt-3 w-full truncate rounded-xl bg-[var(--er-accent-tint)] px-3 py-2 text-[11px] text-[var(--er-accent)] hover:opacity-85"
                  title={mobileUrl}
                >
                  点击复制链接：{mobileUrl}
                </button>
              </>
            ) : (
              <div className="py-4">
                <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--er-subtle)] text-[var(--er-text-2)]">
                  <MonitorSmartphone className="h-7 w-7" />
                </div>
                <p className="text-[12px] leading-relaxed text-[var(--er-text-2)]">
                  当前尚未开启无线副屏会话。开启后将生成实时配对二维码与局域网 / 云端接入链接，无需安装移动端 App 即可在浏览器使用。
                </p>
                <button
                  onClick={() => {
                    setQrOpen(false)
                    setActiveTab('secondScreen')
                  }}
                  className="mt-4 w-full rounded-xl bg-[var(--er-cta-bg)] px-4 py-2 text-[12px] font-semibold text-[var(--er-cta-text)] transition hover:opacity-90"
                >
                  前往开启无线副屏
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  )
}
