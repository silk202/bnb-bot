import { useSyncExternalStore } from "react";

/**
 * Backend-outage handling — graceful degradation while the Convex deployment
 * is paused (e.g. the team hit the free-plan ceiling and serving was disabled
 * team-wide, returning HTTP 500 "You have exceeded the free plan limits…"
 * for every query, mutation, action and HTTP route).
 *
 * Goals:
 *   1. DETECT that specific failure class anywhere it surfaces (useQuery
 *      render errors, mutation rejections, auth handshakes) — precisely, so
 *      genuine bugs never get masked by it.
 *   2. Never show the raw 500 body or a stack wall to end users — swap in a
 *      short, honest, human message.
 *   3. Let the React tree ask "is the backend currently down?" via a tiny
 *      framework store, so spinner-forever states (auth boot) can render a
 *      calm paused-notice instead.
 *
 * The flag clears automatically the moment the backend serves again: queries
 * stop throwing, the boundary resets, and the app is whole — no deploy needed.
 */

/** The exact plan-limit body Convex serves while serving is disabled. */
const PAUSED_PHRASE = "exceeded the free plan limits";

/**
 * Convex's server-error envelope. The browser client stamps every failure
 * with `[CONVEX A(fn)] [Request ID: …] Server Error` and closes with `Called
 * by client`; the HTTP API returns the shorter `[Request ID: …] Server
 * Error`. The request id is the one handle support asks for.
 */
const ENVELOPE = /\[Request ID: ([0-9a-fA-F-]+)\]\s*(?:Internal Server Error|Server Error)/;

/**
 * Marker of an app-authored failure inside that envelope. Convex prints the
 * thrown `Error`/`ConvexError` message after it, so its presence means the
 * deployment DID run the function and a real message is available.
 */
const APP_DETAIL = /\bUncaught\s+(?:Convex)?Error\b/;

/** Short, user-facing explanation reused by every degraded surface. */
export const BACKEND_PAUSED_MESSAGE =
  "Backend temporarily paused. Data preserved; resumes automatically.";

/**
 * Copy for a platform-level failure that arrived with no detail at all — the
 * exact shape the operator reported for `gate:operatorLogin`:
 *
 *   [CONVEX A(gate:operatorLogin)] [Request ID: …] Server Error
 *   Called by client
 *
 * Nothing the user typed was checked: the function never ran. Saying that (and
 * carrying the request id) beats echoing the envelope, and beats letting them
 * conclude their passphrase is wrong.
 */
export function backendUnavailableMessage(requestId?: string): string {
  const reference = requestId
    ? ` Reference ${requestId} — quote it if you contact support.`
    : "";
  return `Backend returned a server error with no details — request never reached the app, nothing was checked or changed. Try again shortly; if it persists, the deployment needs attention.${reference}`;
}

/** Readable text of any thrown value (message/data, else toString). Never throws. */
function errorText(err: unknown): string {
  if (err == null) return "";
  if (typeof err === "string") return err;
  const candidate = err as { message?: unknown; data?: unknown };
  const parts: string[] = [];
  if (typeof candidate.message === "string") parts.push(candidate.message);
  if (typeof candidate.data === "string") parts.push(candidate.data);
  else if (candidate.data && typeof candidate.data === "object") {
    const m = (candidate.data as { message?: unknown }).message;
    if (typeof m === "string") parts.push(m);
  }
  if (parts.length > 0) return parts.join("\n");
  // Last resort for exotic error classes whose text only shows in toString.
  try {
    const s = String(err);
    return s && s !== "[object Object]" ? s : "";
  } catch {
    return "";
  }
}

/**
 * A Convex platform failure that carried NO app detail — the deployment did
 * not run the function and Convex deliberately hid why (a disabled deployment
 * reports only "Server Error"; production redacts even the plan-limit
 * sentence the dev deployment still sends).
 *
 * Deliberately strict, so a real error is never laundered into an outage:
 * the plan-limit body has its own path, an app-authored message (`Uncaught
 * Error: …`) is never opaque, and anything left in the envelope after the
 * header and the `Called by …` trailer disqualifies it. Returns the request
 * id so the operator can quote it. Never throws.
 */
export function convexPlatformFailure(
  err: unknown,
): { requestId?: string } | undefined {
  const text = errorText(err);
  if (!text) return undefined;
  if (text.toLowerCase().includes(PAUSED_PHRASE)) return undefined;
  if (APP_DETAIL.test(text)) return undefined;
  const hit = ENVELOPE.exec(text);
  if (!hit) return undefined;
  const rest = text
    .replace(/\[CONVEX [^\]]*\]/gi, " ")
    .replace(/\[Request ID: [0-9a-fA-F-]+\]\s*(?:Internal Server Error|Server Error)/gi, " ")
    .replace(/Called by [^\n]*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (rest) return undefined;
  return { requestId: hit[1] };
}

/**
 * The app-authored line inside a Convex envelope, without the envelope:
 * "Uncaught Error: Invalid passphrase." → "Invalid passphrase.". Undefined
 * when the text carries no such line.
 */
function appDetailOf(text: string): string | undefined {
  for (const line of text.split("\n")) {
    const match = /\bUncaught\s+(?:Convex)?Error:\s*(.*)$/.exec(line.trim());
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return undefined;
}

/**
 * True when this thrown/rejected value means the backend did not serve the
 * call — the plan-limit failure (as announced) OR its redacted form. Tolerant
 * of shapes: Error objects, plain strings, Convex error objects (message/data
 * fields), and prefixed render wrappers like "Uncaught Error: You have
 * exceeded…". Never throws. Case-insensitive.
 */
export function isBackendPausedError(err: unknown): boolean {
  if (errorText(err).toLowerCase().includes(PAUSED_PHRASE)) return true;
  return convexPlatformFailure(err) !== undefined;
}

/**
 * The app-authored payload of a `ConvexError`, when it carries a string (or an
 * object with a `message` string). Convex delivers this in `err.data` even on a
 * production deployment, where the envelope's own message is redacted to a bare
 * "Server Error" — so this is the only place the real sentence survives.
 */
function convexErrorData(err: unknown): string | undefined {
  const data = (err as { data?: unknown } | null)?.data;
  if (typeof data === "string" && data.trim()) return data.trim();
  if (data && typeof data === "object") {
    const message = (data as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return undefined;
}

/**
 * Map any caught error to a user-safe message: a disabled/unreachable
 * deployment gets outage copy (with the request id when Convex gave one), an
 * app-authored Error shows its own sentence without the Convex envelope, and
 * anything exotic falls back to the caller's generic line. Never throws.
 */
export function userSafeBackendError(err: unknown, fallback: string): string {
  const platform = convexPlatformFailure(err);
  if (platform) return backendUnavailableMessage(platform.requestId);
  if (isBackendPausedError(err)) return BACKEND_PAUSED_MESSAGE;
  const data = convexErrorData(err);
  if (data) return data;
  if (err instanceof Error) {
    const detail = appDetailOf(err.message);
    if (detail) return detail;
    if (err.message.trim()) return err.message;
  }
  if (typeof err === "string") {
    const detail = appDetailOf(err);
    if (detail) return detail;
    if (err.trim()) return err;
  }
  return fallback;
}

/* ------------------------------------------------------------------ */
/* Outage flag store — lets non-boundary components see the outage.    */
/* ------------------------------------------------------------------ */

let outageActive = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** Mark the backend as currently paused (idempotent, notifies once). */
export function markBackendOutage(): void {
  if (outageActive) return;
  outageActive = true;
  emit();
}

/** Clear the outage flag — called on recovery or a manual retry. */
export function clearBackendOutage(): void {
  if (!outageActive) return;
  outageActive = false;
  emit();
}

/** Read the flag without subscribing (SSR-safe snapshot). */
export function getBackendOutage(): boolean {
  return outageActive;
}

/** Subscribe to flag changes; returns the unsubscribe function. */
export function subscribeBackendOutage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React hook: is the backend currently known to be paused? */
export function useBackendOutage(): boolean {
  return useSyncExternalStore(subscribeBackendOutage, getBackendOutage, getBackendOutage);
}

/* ------------------------------------------------------------------ */
/* Recovery probe — used by the standby screen to self-heal.           */
/* ------------------------------------------------------------------ */

let recoveryProbe: (() => Promise<boolean>) | null = null;

/**
 * Register how to check whether the backend serves again. Called once from
 * main.tsx with the live Convex client. Passing null unregisters (tests).
 */
export function setBackendRecoveryProbe(fn: (() => Promise<boolean>) | null): void {
  recoveryProbe = fn;
}

/**
 * Run the registered probe. Resolves true only when the backend answers a
 * live query again; any failure (including the paused 500) resolves false.
 * With no probe registered this resolves false — never throws.
 */
export async function probeBackendRecovered(): Promise<boolean> {
  if (!recoveryProbe) return false;
  try {
    return await recoveryProbe();
  } catch {
    return false;
  }
}
