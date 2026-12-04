export declare const BWE_LADDER_MBPS: readonly number[]

export interface SoftBweState {
  maxMbps: number
  currentMbps: number
  cleanTicks: number
  cooldownTicks: number
}

export interface SoftBweSample {
  deltaLossRate: number
  rttMs: number
  jitterMs: number
}

export interface SoftBweStepResult {
  changed: boolean
  direction: 'down' | 'up' | 'hold' | 'floor'
  reason: string
  targetMbps: number
  state: SoftBweState
}

export declare function buildBweLadder(maxMbps?: number): number[]
export declare function createSoftBweState(maxMbps?: number, initialMbps?: number): SoftBweState
export declare function computeSoftBweStep(
  state: SoftBweState,
  sample: SoftBweSample
): SoftBweStepResult
