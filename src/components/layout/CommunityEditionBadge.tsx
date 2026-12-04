import React from 'react'
import { ShieldCheck } from 'lucide-react'

export interface AccountCapsuleProps {
  collapsed: boolean
}

const CommunityEditionBadge: React.FC<AccountCapsuleProps> = ({ collapsed }) => {
  if (collapsed) {
    return (
      <div className="relative">
        <div
          title="Polaris 开源社区版 · 设备码与局域网直连"
          className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--er-accent-tint)] text-[var(--er-accent)]"
        >
          <ShieldCheck className="h-4 w-4" />
        </div>
      </div>
    )
  }

  return (
    <div className="relative">
      <div className="er-sidebar-account cursor-default">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[10px] bg-[var(--er-accent-tint)] text-[var(--er-accent)]">
            <ShieldCheck className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-semibold text-[var(--er-text)]">开源社区版</div>
            <div className="truncate text-[10.5px] text-[var(--er-text-3)]">设备码与局域网直连</div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default CommunityEditionBadge
