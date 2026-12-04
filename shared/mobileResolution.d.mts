export interface MobileControllerDisplaySpec {
  isMobile: boolean
  isPhone: boolean
  orientation: 'landscape' | 'portrait'
  aspect: number
  hiDPI: boolean
  logicalWidth: number
  logicalHeight: number
  pixelWidth: number
  pixelHeight: number
}

export function isMobileViewport(width: number, height: number, coarsePointer?: boolean): boolean

export function computeMobileControllerDisplaySpec(opts?: {
  cssWidth?: number
  cssHeight?: number
  dpr?: number
  hiDPI?: boolean
  coarsePointer?: boolean
}): MobileControllerDisplaySpec

export function pickClosestDisplayMode<T extends { width: number; height: number }>(
  modes: T[],
  targetWidth: number,
  targetHeight: number
): T | null
