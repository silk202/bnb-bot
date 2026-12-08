// FlashBolt Trade — Kora Pay public key (frontend-safe).
//
// The Korapay public key is safe to ship to the browser (it only identifies
// the merchant for hosted checkout / widget init). The matching secret key
// lives exclusively in the Convex backend env as LIVE_KORA_SECRET_KEY and is
// never exposed here.
//
// Configure via project secrets:
//   • LIVE_KORA_PUBLIC_KEY  (already used by .env.local)  — or
//   • VITE_KORA_PUBLIC_KEY
// The value must be a Korapay public key (pk_live_… / pk_test_…).
export const KORA_PUBLIC_KEY: string = (
  (typeof __KORA_PUBLIC_KEY__ !== "undefined" ? __KORA_PUBLIC_KEY__ : "") ||
  (import.meta.env.VITE_KORA_PUBLIC_KEY as string | undefined) ||
  ""
).trim();

export function isValidKoraPublicKey(key: string): boolean {
  return /^pk_(live|test)_[A-Za-z0-9]+$/.test(key.trim());
}

export function isKoraPublicKeyConfigured(): boolean {
  return isValidKoraPublicKey(KORA_PUBLIC_KEY);
}