import os from 'node:os'
import { detectSystemProxy } from './proxyManager.mjs'

let lastCpuTimes = null

function sampleCpuPercent() {
  const cpus = os.cpus()
  let idle = 0
  let total = 0
  for (const cpu of cpus) {
    idle += cpu.times.idle
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle
  }
  if (!lastCpuTimes) {
    lastCpuTimes = { idle, total }
    const load1 = os.loadavg()[0] || 0
    return Math.min(100, Math.max(1, Math.round((load1 / Math.max(1, cpus.length)) * 100)))
  }
  const idleDiff = idle - lastCpuTimes.idle
  const totalDiff = total - lastCpuTimes.total
  lastCpuTimes = { idle, total }
  if (totalDiff <= 0) return 5
  return Math.min(100, Math.max(1, Math.round((1 - idleDiff / totalDiff) * 100)))
}

export async function collectSystemMetrics() {
  const totalMem = os.totalmem()
  const freeMem = os.freemem()
  const usedMem = totalMem - freeMem
  const ifaces = os.networkInterfaces()
  const lanIps = []
  for (const [name, list] of Object.entries(ifaces)) {
    for (const item of list || []) {
      if (item.family !== 'IPv4' || item.internal) continue
      if (
        item.address.startsWith('198.18.') ||
        item.address.startsWith('198.19.') ||
        item.address.startsWith('169.254.')
      ) {
        continue
      }
      lanIps.push({ iface: name, ip: item.address, mac: item.mac })
    }
  }
  const sysProxy = await detectSystemProxy()
  const primaryMac = lanIps.find((x) => x.mac && x.mac !== '00:00:00:00:00:00')?.mac || ''
  return {
    hostname: os.hostname(),
    platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux',
    arch: os.arch(),
    uptimeSec: Math.round(os.uptime()),
    cpuCores: os.cpus().length,
    cpuModel: os.cpus()[0]?.model || os.arch(),
    cpuUsagePercent: sampleCpuPercent(),
    loadAvg: os.loadavg().map((v) => Number(v.toFixed(2))),
    memoryTotalGb: Number((totalMem / 1073741824).toFixed(1)),
    memoryUsedGb: Number((usedMem / 1073741824).toFixed(1)),
    memoryPercent: Math.round((usedMem / totalMem) * 100),
    lanIps,
    macAddress: primaryMac,
    systemProxyEnabled: sysProxy.enabled,
    timestamp: Date.now(),
  }
}
