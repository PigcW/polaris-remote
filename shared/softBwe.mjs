export const BWE_LADDER_MBPS = Object.freeze([1.5, 3, 6, 12, 25])

/**
 * Build the sorted Mbps ladder capped by maxMbps (always preserving >= 1.5 Mbps floor).
 */
export function buildBweLadder(maxMbps = 25) {
  const cap = Math.max(1.5, Math.min(50, Number(maxMbps) || 25))
  const rungs = BWE_LADDER_MBPS.filter((v) => v < cap)
  rungs.push(cap)
  return rungs
}

/**
 * Create initial AIMD Soft-BWE state.
 */
export function createSoftBweState(maxMbps = 25, initialMbps = maxMbps) {
  const ladder = buildBweLadder(maxMbps)
  const cap = ladder[ladder.length - 1]
  const start = Math.max(1.5, Math.min(cap, Number(initialMbps) || cap))
  // Pick closest rung <= start
  let currentMbps = ladder[0]
  for (const rung of ladder) {
    if (rung <= start) currentMbps = rung
  }
  return {
    maxMbps: cap,
    currentMbps,
    cleanTicks: 0,
    cooldownTicks: 0,
  }
}

/**
 * Compute next AIMD Soft-BWE step from a 1-second WebRTC stats sample.
 *
 * Down-step trigger: deltaLossRate > 0.03 (3%) OR rttMs > 140ms
 * Clean-tick condition: deltaLossRate < 0.005 (0.5%) AND rttMs <= 100ms AND jitterMs < 25ms
 * Up-step trigger: 10 consecutive clean ticks
 */
export function computeSoftBweStep(state, sample) {
  const ladder = buildBweLadder(state?.maxMbps ?? 25)
  const currentMbps = Number(state?.currentMbps) || ladder[ladder.length - 1]
  const currentIdx = Math.max(0, ladder.findIndex((r) => r >= currentMbps))
  const effectiveIdx = currentIdx === -1 ? ladder.length - 1 : currentIdx

  const deltaLossRate = Math.max(0, Number(sample?.deltaLossRate) || 0)
  const rttMs = Math.max(0, Number(sample?.rttMs) || 0)
  const jitterMs = Math.max(0, Number(sample?.jitterMs) || 0)

  const prevCleanTicks = Math.max(0, Number(state?.cleanTicks) || 0)
  const prevCooldown = Math.max(0, Number(state?.cooldownTicks) || 0)

  const congested = deltaLossRate > 0.03 || rttMs > 140
  if (congested) {
    if (prevCooldown > 0) {
      return {
        changed: false,
        direction: 'hold',
        reason: 'cooldown',
        targetMbps: ladder[effectiveIdx],
        state: {
          maxMbps: ladder[ladder.length - 1],
          currentMbps: ladder[effectiveIdx],
          cleanTicks: 0,
          cooldownTicks: prevCooldown - 1,
        },
      }
    }
    const nextIdx = Math.max(0, effectiveIdx - 1)
    const nextMbps = ladder[nextIdx]
    const changed = nextMbps !== ladder[effectiveIdx]
    return {
      changed,
      direction: changed ? 'down' : 'floor',
      reason: deltaLossRate > 0.03 ? 'loss' : 'rtt',
      targetMbps: nextMbps,
      state: {
        maxMbps: ladder[ladder.length - 1],
        currentMbps: nextMbps,
        cleanTicks: 0,
        cooldownTicks: 2,
      },
    }
  }

  const isClean = deltaLossRate < 0.005 && rttMs <= 100 && jitterMs < 25
  if (!isClean) {
    return {
      changed: false,
      direction: 'hold',
      reason: 'moderate',
      targetMbps: ladder[effectiveIdx],
      state: {
        maxMbps: ladder[ladder.length - 1],
        currentMbps: ladder[effectiveIdx],
        cleanTicks: 0,
        cooldownTicks: Math.max(0, prevCooldown - 1),
      },
    }
  }

  const nextCleanTicks = prevCleanTicks + 1
  if (nextCleanTicks >= 10 && effectiveIdx < ladder.length - 1) {
    const nextMbps = ladder[effectiveIdx + 1]
    return {
      changed: true,
      direction: 'up',
      reason: 'clean_10s',
      targetMbps: nextMbps,
      state: {
        maxMbps: ladder[ladder.length - 1],
        currentMbps: nextMbps,
        cleanTicks: 0,
        cooldownTicks: 0,
      },
    }
  }

  return {
    changed: false,
    direction: 'hold',
    reason: 'clean',
    targetMbps: ladder[effectiveIdx],
    state: {
      maxMbps: ladder[ladder.length - 1],
      currentMbps: ladder[effectiveIdx],
      cleanTicks: nextCleanTicks,
      cooldownTicks: Math.max(0, prevCooldown - 1),
    },
  }
}
