export interface CustomRelayServerShape {
  id: string
  name: string
  urls: string[]
  username: string
  credential: string
  enabled: boolean
}

export declare function parseRelayUrls(input: string | string[] | undefined): string[]
export declare function normalizeCustomRelayItem(
  item: Record<string, any>,
  index?: number
): CustomRelayServerShape | null
export declare function parseCustomRelayImportJson(rawText: string): {
  ok: boolean
  error?: string
  items: CustomRelayServerShape[]
}
export declare function toRtcIceServers(
  customRelays: Array<Partial<CustomRelayServerShape>> | undefined
): RTCIceServer[]
