import React from 'react'
import { Device } from '../../types/remote'

interface DeviceScreenSnapshotProps {
  device: Device
  liveDataUrl?: string
  isActive: boolean
}

const hashDeviceVariant = (id: string): number => {
  let acc = 0
  for (let i = 0; i < id.length; i += 1) {
    acc = (acc * 31 + id.charCodeAt(i)) >>> 0
  }
  return acc % 4
}

export const DeviceScreenSnapshot: React.FC<DeviceScreenSnapshotProps> = ({
  device,
  liveDataUrl,
  isActive,
}) => {
  const isStandby = device.status === 'sleeping' || device.status === 'offline'
  const variant = hashDeviceVariant(device.id)

  if (liveDataUrl) {
    return (
      <div className="relative h-full w-full overflow-hidden bg-[#0B1220]">
        <img
          src={liveDataUrl}
          alt=""
          draggable={false}
          className={`h-full w-full object-cover transition duration-300 ${
            isStandby ? 'brightness-[0.42] saturate-50' : isActive ? 'brightness-100' : 'brightness-[0.94]'
          }`}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(255,255,255,0.14) 0%, transparent 24%, rgba(15,23,42,0.08) 100%)',
          }}
        />
      </div>
    )
  }

  return (
    <div
      className="relative h-full w-full overflow-hidden select-none"
      style={{
        background: device.wallpaper || 'linear-gradient(135deg, #0E2B68 0%, #275BD6 52%, #18B497 100%)',
        filter: isStandby ? 'brightness(0.42) saturate(0.5)' : undefined,
      }}
    >
      {/* Atmospheric Wallpaper Depth Blobs */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-14 -top-14 h-[52%] w-[45%] rounded-full opacity-55 blur-2xl"
        style={{
          background:
            device.os === 'windows'
              ? 'radial-gradient(circle, rgba(96,165,250,0.85), transparent 70%)'
              : device.os === 'linux'
                ? 'radial-gradient(circle, rgba(16,185,129,0.75), transparent 70%)'
                : variant === 1
                  ? 'radial-gradient(circle, rgba(56,189,248,0.8), transparent 70%)'
                  : 'radial-gradient(circle, rgba(129,140,248,0.75), transparent 70%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-14 -right-10 h-[56%] w-[48%] rounded-full opacity-45 blur-2xl"
        style={{
          background:
            device.os === 'windows'
              ? 'radial-gradient(circle, rgba(168,85,247,0.8), transparent 70%)'
              : device.os === 'linux'
                ? 'radial-gradient(circle, rgba(14,165,233,0.7), transparent 70%)'
                : 'radial-gradient(circle, rgba(45,212,191,0.75), transparent 70%)',
        }}
      />

      {/* macOS Pure Screen Snapshot */}
      {device.os === 'macos' && (
        <div className="relative flex h-full w-full flex-col justify-between">
          {/* Translucent Menu Bar */}
          <div className="flex h-[16px] items-center justify-between bg-black/22 px-3.5 backdrop-blur-md">
            <div className="flex items-center gap-2">
              <span className="h-[6px] w-[6px] rounded-full bg-white/85" />
              <span className="h-[3.5px] w-6 rounded-full bg-white/75" />
              <span className="h-[3.5px] w-4 rounded-full bg-white/45" />
              <span className="h-[3.5px] w-5 rounded-full bg-white/45" />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-[3.5px] w-2.5 rounded-full bg-white/65" />
              <span className="h-[3.5px] w-7 rounded-full bg-white/80" />
            </div>
          </div>

          {/* Floating Native Windows */}
          <div className="relative flex-1 px-4 py-3">
            {variant % 2 === 0 ? (
              <>
                {/* Main Code / Studio Window */}
                <div className="absolute left-[5%] top-[8%] h-[62%] w-[62%] overflow-hidden rounded-[9px] border border-white/18 bg-[#121826]/92 shadow-[0_14px_30px_rgba(0,0,0,0.34)] backdrop-blur-md">
                  <div className="flex h-[16px] items-center justify-between border-b border-white/10 px-2.5">
                    <div className="flex items-center gap-1.5">
                      <span className="h-[5px] w-[5px] rounded-full bg-[#FF5F57]" />
                      <span className="h-[5px] w-[5px] rounded-full bg-[#FEBC2E]" />
                      <span className="h-[5px] w-[5px] rounded-full bg-[#28C840]" />
                    </div>
                    <span className="h-[3px] w-14 rounded-full bg-white/25" />
                    <span className="w-4" />
                  </div>
                  <div className="flex h-[calc(100%-16px)]">
                    <div className="w-[22%] space-y-2 border-r border-white/10 bg-white/[0.03] p-2.5">
                      <div className="h-[3.5px] w-full rounded bg-white/25" />
                      <div className="h-[3.5px] w-4/5 rounded bg-sky-400/60" />
                      <div className="h-[3.5px] w-full rounded bg-white/15" />
                      <div className="h-[3.5px] w-3/5 rounded bg-white/15" />
                      <div className="h-[3.5px] w-4/5 rounded bg-white/15" />
                    </div>
                    <div className="flex flex-1 flex-col justify-between p-3">
                      <div className="space-y-2">
                        <div className="flex gap-2">
                          <span className="h-[3.5px] w-10 rounded bg-sky-300/65" />
                          <span className="h-[3.5px] w-16 rounded bg-white/30" />
                        </div>
                        <div className="flex gap-2 pl-3">
                          <span className="h-[3.5px] w-14 rounded bg-teal-300/60" />
                          <span className="h-[3.5px] w-11 rounded bg-slate-300/45" />
                        </div>
                        <div className="flex gap-2 pl-5">
                          <span className="h-[3.5px] w-20 rounded bg-blue-200/45" />
                        </div>
                        <div className="flex gap-2 pl-3">
                          <span className="h-[3.5px] w-12 rounded bg-white/24" />
                          <span className="h-[3.5px] w-14 rounded bg-sky-200/45" />
                        </div>
                      </div>
                      <div className="grid grid-cols-3 gap-2 pt-2">
                        <div className="h-9 rounded bg-white/[0.06]" />
                        <div className="h-9 rounded bg-sky-500/20" />
                        <div className="h-9 rounded bg-white/[0.06]" />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Secondary Porcelain Light Window */}
                <div className="absolute bottom-[9%] right-[5%] h-[54%] w-[45%] overflow-hidden rounded-[9px] border border-white/60 bg-white/88 shadow-[0_14px_28px_rgba(15,23,42,0.26)] backdrop-blur-md">
                  <div className="flex h-[15px] items-center gap-1.5 border-b border-slate-900/10 px-2.5">
                    <span className="h-[4.5px] w-[4.5px] rounded-full bg-[#FF5F57]" />
                    <span className="h-[4.5px] w-[4.5px] rounded-full bg-[#FEBC2E]" />
                    <span className="h-[4.5px] w-[4.5px] rounded-full bg-[#28C840]" />
                  </div>
                  <div className="flex h-[calc(100%-15px)] flex-col justify-between p-3">
                    <div className="h-10 rounded-[5px] bg-gradient-to-r from-blue-500/25 to-cyan-400/25" />
                    <div className="space-y-1.5">
                      <div className="h-[3.5px] w-4/5 rounded bg-slate-800/35" />
                      <div className="h-[3.5px] w-3/5 rounded bg-slate-800/20" />
                    </div>
                    <div className="flex gap-2">
                      <span className="h-5 flex-1 rounded bg-slate-900/10" />
                      <span className="h-5 w-10 rounded bg-blue-500/75" />
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <>
                {/* Creative Canvas Studio Window */}
                <div className="absolute right-[5%] top-[8%] h-[62%] w-[60%] overflow-hidden rounded-[9px] border border-white/55 bg-[#F8FAFC]/90 shadow-[0_14px_30px_rgba(15,23,42,0.28)] backdrop-blur-md">
                  <div className="flex h-[16px] items-center justify-between border-b border-slate-900/10 px-2.5">
                    <div className="flex items-center gap-1.5">
                      <span className="h-[5px] w-[5px] rounded-full bg-[#FF5F57]" />
                      <span className="h-[5px] w-[5px] rounded-full bg-[#FEBC2E]" />
                      <span className="h-[5px] w-[5px] rounded-full bg-[#28C840]" />
                    </div>
                    <span className="h-[3.5px] w-16 rounded-full bg-slate-900/15" />
                    <span className="w-4" />
                  </div>
                  <div className="grid h-[calc(100%-16px)] grid-cols-12 gap-2 p-2.5">
                    <div className="col-span-3 space-y-2 rounded bg-slate-900/[0.06] p-2">
                      <div className="h-3 rounded bg-blue-500/65" />
                      <div className="h-2.5 rounded bg-slate-900/15" />
                      <div className="h-2.5 rounded bg-slate-900/15" />
                      <div className="h-2.5 rounded bg-slate-900/15" />
                    </div>
                    <div className="col-span-9 rounded bg-gradient-to-br from-sky-500/20 via-indigo-500/15 to-emerald-400/20 p-2.5">
                      <div className="h-full w-full rounded border border-slate-900/10 bg-white/75 p-2.5">
                        <div className="h-12 rounded bg-gradient-to-r from-blue-500/35 to-indigo-500/30" />
                        <div className="mt-2.5 h-[3.5px] w-3/4 rounded bg-slate-800/25" />
                        <div className="mt-1.5 h-[3.5px] w-1/2 rounded bg-slate-800/15" />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Overlapping Floating Dark Terminal Card */}
                <div className="absolute bottom-[9%] left-[5%] h-[49%] w-[46%] overflow-hidden rounded-[9px] border border-white/16 bg-[#0F172A]/92 shadow-[0_14px_28px_rgba(0,0,0,0.36)] backdrop-blur-md">
                  <div className="flex h-[15px] items-center gap-1.5 border-b border-white/10 px-2.5">
                    <span className="h-[4.5px] w-[4.5px] rounded-full bg-[#FF5F57]" />
                    <span className="h-[4.5px] w-[4.5px] rounded-full bg-[#FEBC2E]" />
                    <span className="h-[4.5px] w-[4.5px] rounded-full bg-[#28C840]" />
                  </div>
                  <div className="space-y-2 p-3">
                    <div className="h-[3.5px] w-3/4 rounded bg-emerald-400/75" />
                    <div className="h-[3.5px] w-11/12 rounded bg-white/30" />
                    <div className="h-[3.5px] w-2/3 rounded bg-sky-300/65" />
                    <div className="h-[3.5px] w-4/5 rounded bg-white/25" />
                    <div className="h-[3.5px] w-1/2 rounded bg-emerald-300/55" />
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Centered Frosted Dock (Refined Porcelain/Cobalt/Slate Palette) */}
          <div className="mb-2.5 flex justify-center">
            <div className="flex items-center gap-1.5 rounded-[10px] border border-white/30 bg-white/18 px-2.5 py-1.5 shadow-[0_6px_18px_rgba(15,23,42,0.18)] backdrop-blur-md">
              <span className="h-[12px] w-[12px] rounded-[3.5px] border border-white/40 bg-white/75" />
              <span className="h-[12px] w-[12px] rounded-[3.5px] border border-white/25 bg-sky-400/85" />
              <span className="h-[12px] w-[12px] rounded-[3.5px] border border-white/25 bg-indigo-400/80" />
              <span className="h-[12px] w-[12px] rounded-[3.5px] border border-white/30 bg-slate-300/75" />
              <span className="mx-0.5 h-[10px] w-[1px] bg-white/30" />
              <span className="h-[12px] w-[12px] rounded-[3.5px] border border-white/25 bg-emerald-400/75" />
              <span className="h-[12px] w-[12px] rounded-[3.5px] border border-white/20 bg-slate-700/85" />
            </div>
          </div>
        </div>
      )}

      {/* Windows 11 Pure Screen Snapshot */}
      {device.os === 'windows' && (
        <div className="relative flex h-full w-full flex-col justify-between">
          <div className="relative flex-1 px-4 py-3.5">
            {/* Fluent Mica GPU Studio Viewport */}
            <div className="absolute left-[5.5%] top-[9%] h-[65%] w-[64%] overflow-hidden rounded-[8px] border border-white/18 bg-[#111827]/92 shadow-[0_16px_32px_rgba(0,0,0,0.42)] backdrop-blur-md">
              <div className="flex h-[16px] items-center justify-between border-b border-white/10 px-3">
                <div className="flex items-center gap-2">
                  <span className="h-[6px] w-[6px] rounded-[1.5px] bg-sky-400" />
                  <span className="h-[3px] w-16 rounded-full bg-white/40" />
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-[2px] w-2.5 bg-white/50" />
                  <span className="h-[5px] w-[5px] border border-white/50" />
                  <span className="h-[2.5px] w-2.5 bg-rose-400/80" />
                </div>
              </div>
              <div className="grid h-[calc(100%-16px)] grid-cols-12 gap-2 p-2.5">
                <div className="col-span-8 flex flex-col justify-between rounded bg-[#090D16] p-2.5">
                  <div className="h-[58%] rounded bg-gradient-to-tr from-blue-600/35 via-indigo-500/30 to-cyan-400/25" />
                  <div className="flex h-[32%] items-end gap-1.5 pt-1.5">
                    <span className="h-5 flex-1 rounded-t bg-sky-500/45" />
                    <span className="h-8 flex-1 rounded-t bg-sky-400/65" />
                    <span className="h-6 flex-1 rounded-t bg-indigo-400/60" />
                    <span className="h-10 flex-1 rounded-t bg-cyan-400/75" />
                    <span className="h-5 flex-1 rounded-t bg-sky-500/50" />
                  </div>
                </div>
                <div className="col-span-4 flex flex-col justify-between rounded bg-white/[0.04] p-2">
                  <div className="space-y-2">
                    <div className="h-3 rounded bg-sky-400/50" />
                    <div className="h-2.5 rounded bg-white/15" />
                    <div className="h-2.5 rounded bg-white/15" />
                  </div>
                  <div className="h-10 rounded bg-violet-500/25" />
                </div>
              </div>
            </div>

            {/* Secondary Explorer Pane */}
            <div className="absolute bottom-[11%] right-[5%] h-[48%] w-[39%] overflow-hidden rounded-[8px] border border-white/20 bg-[#1B2436]/90 shadow-[0_12px_26px_rgba(0,0,0,0.36)] backdrop-blur-md">
              <div className="h-[14px] border-b border-white/10 bg-white/[0.04]" />
              <div className="space-y-2 p-2.5">
                <div className="h-4 rounded bg-white/15" />
                <div className="h-4 rounded bg-sky-400/30" />
                <div className="h-4 rounded bg-white/10" />
              </div>
            </div>
          </div>

          {/* Windows 11 Centered Taskbar */}
          <div className="flex h-[18px] items-center justify-between border-t border-white/15 bg-[#0F172A]/72 px-3.5 backdrop-blur-md">
            <span className="w-8" />
            <div className="flex items-center gap-2">
              <span className="grid h-[10px] w-[10px] grid-cols-2 gap-[1.5px]">
                <span className="bg-[#60A5FA]" />
                <span className="bg-[#38BDF8]" />
                <span className="bg-[#3B82F6]" />
                <span className="bg-[#60A5FA]" />
              </span>
              <span className="h-[9px] w-[9px] rounded-[2.5px] bg-white/65" />
              <span className="h-[9px] w-[9px] rounded-[2.5px] bg-[#38BDF8]/85" />
              <span className="h-[9px] w-[9px] rounded-[2.5px] bg-[#A78BFA]/85" />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-[3px] w-4 rounded-full bg-white/60" />
              <span className="h-[3px] w-5 rounded-full bg-white/75" />
            </div>
          </div>
        </div>
      )}

      {/* Linux Pure Screen Snapshot */}
      {device.os === 'linux' && (
        <div className="relative flex h-full w-full flex-col justify-between">
          {/* GNOME Top Pill Bar */}
          <div className="flex h-[16px] items-center justify-between bg-black/45 px-3.5 backdrop-blur-md">
            <span className="h-[4.5px] w-7 rounded-full bg-white/65" />
            <span className="h-[3.5px] w-11 rounded-full bg-white/80" />
            <div className="flex items-center gap-1.5">
              <span className="h-[5px] w-[5px] rounded-full bg-emerald-400" />
              <span className="h-[3.5px] w-4 rounded-full bg-white/65" />
            </div>
          </div>

          {/* Tiling Terminal + Telemetry Split Panes */}
          <div className="grid flex-1 grid-cols-12 gap-2.5 p-3.5">
            <div className="col-span-7 flex flex-col overflow-hidden rounded-[8px] border border-emerald-400/20 bg-[#0A101B]/92 p-2.5 shadow-[0_12px_26px_rgba(0,0,0,0.4)]">
              <div className="mb-2.5 flex items-center gap-1.5 border-b border-white/10 pb-1.5">
                <span className="h-[4.5px] w-[4.5px] rounded-full bg-emerald-400" />
                <span className="h-[3px] w-14 rounded bg-white/35" />
              </div>
              <div className="space-y-2">
                <div className="h-[3.5px] w-4/5 rounded bg-emerald-400/80" />
                <div className="h-[3.5px] w-11/12 rounded bg-white/35" />
                <div className="h-[3.5px] w-3/4 rounded bg-cyan-300/65" />
                <div className="h-[3.5px] w-5/6 rounded bg-white/25" />
                <div className="h-[3.5px] w-2/3 rounded bg-emerald-300/65" />
                <div className="h-[3.5px] w-4/5 rounded bg-white/20" />
              </div>
            </div>

            <div className="col-span-5 flex flex-col justify-between rounded-[8px] border border-white/12 bg-[#0F172A]/88 p-2.5 shadow-[0_12px_26px_rgba(0,0,0,0.38)]">
              <div className="space-y-2">
                <div className="h-[3.5px] w-3/4 rounded bg-cyan-300/75" />
                <div className="flex items-end gap-1.5 pt-2">
                  <span className="h-6 flex-1 rounded-t bg-emerald-400/55" />
                  <span className="h-11 flex-1 rounded-t bg-emerald-400/80" />
                  <span className="h-8 flex-1 rounded-t bg-cyan-400/70" />
                  <span className="h-9 flex-1 rounded-t bg-emerald-300/75" />
                </div>
              </div>
              <div className="space-y-2 pt-2">
                <div className="h-6 rounded bg-white/[0.06]" />
                <div className="h-6 rounded bg-emerald-500/15" />
              </div>
            </div>
          </div>

          <div className="h-2.5" />
        </div>
      )}

      {/* Standby / Offline Minimal Lock Veil (no big banner text) */}
      {isStandby && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-start bg-slate-950/38 pt-8 backdrop-blur-[1px]">
          <div className="h-2.5 w-14 rounded-full bg-white/35" />
          <div className="mt-2 h-1.5 w-8 rounded-full bg-white/20" />
        </div>
      )}

      {/* Realistic Monitor Glass Specular Sheen + 1px Optical Bezel Highlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          boxShadow: 'inset 0 0 0 1px rgba(255, 255, 255, 0.18)',
          background:
            'linear-gradient(165deg, rgba(255,255,255,0.16) 0%, transparent 28%, rgba(15,23,42,0.12) 100%)',
        }}
      />
    </div>
  )
}
