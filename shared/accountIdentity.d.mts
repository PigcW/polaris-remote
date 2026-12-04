export type AccountIdentifierType = 'email' | 'phone' | 'legacy_id' | 'invalid'

export interface ParsedAccountIdentifier {
  type: AccountIdentifierType
  value: string
  error?: string
}

export declare function normalizeEmail(raw?: string | null): string
export declare function isValidEmail(raw?: string | null): boolean
export declare function normalizePhone(raw?: string | null): string
export declare function isValidPhone(raw?: string | null): boolean
export declare function maskPhone(raw?: string | null): string
export declare function parseAccountIdentifier(
  raw?: string | null,
  preferredType?: 'email' | 'phone'
): ParsedAccountIdentifier
export declare function formatAccountDisplay(account?: {
  accountId?: string
  email?: string
  phone?: string
} | null): string
