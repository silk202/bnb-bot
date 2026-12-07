// FlashBolt Trade — Kora Pay public key (frontend-safe).
//
// The Korapay public key is safe to ship to the browser (it only identifies
// the merchant for hosted checkout / widget init). The matching secret key
// lives exclusively in the Convex backend env as KORA_SECRET_KEY and is never
// exposed here.
//
// Configure via project secrets:
//   • LIVE_KORA_PUBLIC_KEY  (already used by .env.local)  — or
//   • VITE_KORA_PUBLIC_KEY
export const KORA_PUBLIC_KEY: string =
  (typeof __KORA_PUBLIC_KEY__ !== "undefined" ? __KORA_PUBLIC_KEY__ : "") ||
  (import.meta.env.VITE_KORA_PUBLIC_KEY as string | undefined) ||
  "";

export function isKoraPublicKeyConfigured(): boolean {
  return KORA_PUBLIC_KEY.trim().length > 0;
}