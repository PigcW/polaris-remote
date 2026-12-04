export interface DirectConnectEndpoint {
  kind: 'mesh' | 'lan' | 'ipv6'
  label: string
  host: string
  port: number
  wsUrl: string
  iface: string
}

export interface ParsedDirectConnectUri {
  ok: boolean
  wsUrl?: string
  host?: string
  port?: number
  codeId?: string
  assistCode?: string
  publicKeyHex?: string
  fingerprint?: string
  name?: string
}

export function classifyDirectIp(
  address: string,
  ifaceName?: string
): { kind: 'mesh' | 'lan' | 'ipv6'; label: string; host: string } | null

export function collectDirectConnectEndpoints(options?: {
  port?: number
  interfaces?: Record<string, Array<{ address: string; family?: string | number; internal?: boolean }>> | null
}): DirectConnectEndpoint[]

export function buildDirectConnectUri(options: {
  wsUrl?: string
  host?: string
  port?: number
  codeId?: string
  assistCode?: string
  publicKeyHex?: string
  fingerprint?: string
  name?: string
}): string

export function parseDirectConnectUri(raw: string): ParsedDirectConnectUri
