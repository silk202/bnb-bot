import { describe, expect, test } from "bun:test";
import {
  BACKEND_PAUSED_MESSAGE,
  clearBackendOutage,
  convexPlatformFailure,
  getBackendOutage,
  isBackendPausedError,
  markBackendOutage,
  probeBackendRecovered,
  setBackendRecoveryProbe,
  subscribeBackendOutage,
  userSafeBackendError,
} from "../backend-outage";

const PAUSED_BODY =
  "You have exceeded the free plan limits, so your deployments have been disabled. Please upgrade to a Pro plan or reach out to us at support@convex.dev for help.";

/** Exactly what the operator reported for gate:operatorLogin (2026-11-29). */
const BARE_CLIENT_ERROR =
  "[CONVEX M(gate:operatorLogin)] [Request ID: 9358007fb629767a] Server Error\nCalled by client";
/** Same failure pasted with the newline flattened. */
const BARE_CLIENT_ERROR_FLAT =
  "[CONVEX M(gate:operatorLogin)] [Request ID: 9358007fb629767a] Server Error Called by client";
/** Production's HTTP API shape — the plan sentence is redacted entirely. */
const BARE_HTTP_ERROR = "[Request ID: f0fa095796246f13] Server Error";
/** A real app rejection inside the same envelope. */
const APP_REJECTION =
  "[CONVEX M(gate:operatorLogin)] [Request ID: 7bd1c0ffee23] Server Error\nUncaught Error: Invalid passphrase.\nCalled by client";

describe("backend-outage detection", () => {
  test("isBackendPausedError: matches the exact plan-limit body", () => {
    expect(isBackendPausedError(new Error(PAUSED_BODY))).toBe(true);
  });

  test("isBackendPausedError: matches plain strings and wrapped prefixes", () => {
    expect(isBackendPausedError(PAUSED_BODY)).toBe(true);
    expect(isBackendPausedError(`Uncaught Error: ${PAUSED_BODY}`)).toBe(true);
    expect(
      isBackendPausedError(`Error: [Request ID: abc] Server Error\n${PAUSED_BODY}`),
    ).toBe(true);
  });

  test("isBackendPausedError: matches Convex-shaped {message} and {data}", () => {
    expect(isBackendPausedError({ message: PAUSED_BODY })).toBe(true);
    expect(isBackendPausedError({ data: PAUSED_BODY })).toBe(true);
  });

  test("isBackendPausedError: case-insensitive", () => {
    expect(isBackendPausedError(PAUSED_BODY.toUpperCase())).toBe(true);
  });

  test("convexPlatformFailure: the reported bare envelope is platform-level", () => {
    expect(convexPlatformFailure(BARE_CLIENT_ERROR)).toEqual({
      requestId: "9358007fb629767a",
    });
    expect(convexPlatformFailure(BARE_CLIENT_ERROR_FLAT)).toEqual({
      requestId: "9358007fb629767a",
    });
    expect(convexPlatformFailure(BARE_HTTP_ERROR)).toEqual({
      requestId: "f0fa095796246f13",
    });
    expect(convexPlatformFailure(new Error(BARE_CLIENT_ERROR))).toEqual({
      requestId: "9358007fb629767a",
    });
    expect(convexPlatformFailure({ message: BARE_CLIENT_ERROR })?.requestId).toBe(
      "9358007fb629767a",
    );
  });

  test("convexPlatformFailure: an app rejection is never treated as an outage", () => {
    expect(convexPlatformFailure(APP_REJECTION)).toBeUndefined();
    expect(convexPlatformFailure(new Error("Invalid passphrase."))).toBeUndefined();
    expect(convexPlatformFailure("Failed to fetch")).toBeUndefined();
    expect(convexPlatformFailure(null)).toBeUndefined();
    expect(convexPlatformFailure({})).toBeUndefined();
    // Extra detail after the header disqualifies it — keep the real message.
    expect(
      convexPlatformFailure(
        "[CONVEX Q(x)] [Request ID: abcd] Server Error\nSomething specific broke",
      ),
    ).toBeUndefined();
  });

  test("isBackendPausedError: the redacted form counts as the outage", () => {
    expect(isBackendPausedError(BARE_CLIENT_ERROR)).toBe(true);
    expect(isBackendPausedError(new Error(BARE_HTTP_ERROR))).toBe(true);
    expect(isBackendPausedError(APP_REJECTION)).toBe(false);
  });

  test("isBackendPausedError: never matches unrelated failures", () => {
    expect(isBackendPausedError(new Error("Failed to fetch"))).toBe(false);
    expect(isBackendPausedError(new TypeError("network down"))).toBe(false);
    expect(isBackendPausedError("Invalid credentials.")).toBe(false);
    expect(isBackendPausedError(null)).toBe(false);
    expect(isBackendPausedError(undefined)).toBe(false);
    expect(isBackendPausedError({})).toBe(false);
  });

  test("userSafeBackendError: paused backend gets the friendly outage copy", () => {
    expect(userSafeBackendError(new Error(PAUSED_BODY), "fallback")).toBe(
      BACKEND_PAUSED_MESSAGE,
    );
  });

  test("userSafeBackendError: the bare envelope becomes outage copy with the request id", () => {
    const message = userSafeBackendError(BARE_CLIENT_ERROR, "Operator login failed.");
    expect(message).toContain("9358007fb629767a");
    expect(message).toContain("nothing was checked or changed");
    expect(message).not.toContain("[CONVEX");
    expect(message).not.toContain("Server Error");
    // Without a request id the copy still stands on its own.
    expect(userSafeBackendError("[Request ID: abc] Server Error", "fb")).toContain(
      "never reached the app",
    );
  });

  test("userSafeBackendError: an app rejection loses the envelope, keeps its sentence", () => {
    expect(userSafeBackendError(APP_REJECTION, "fb")).toBe("Invalid passphrase.");
    expect(userSafeBackendError(new Error(APP_REJECTION), "fb")).toBe(
      "Invalid passphrase.",
    );
  });

  test("userSafeBackendError: a production-redacted ConvexError keeps its data", () => {
    // What prod actually delivers for `throw new ConvexError("Invalid passphrase.")`:
    // the envelope is redacted, but `data` survives. This is the fix for the
    // reported `gate:operatorLogin` Server Error.
    const redacted = Object.assign(
      new Error("[CONVEX M(gate:operatorLogin)] [Request ID: 5d3e9343e99133b7] Server Error"),
      { data: "Invalid passphrase." },
    );
    expect(userSafeBackendError(redacted, "Operator login failed.")).toBe(
      "Invalid passphrase.",
    );
    // Object-shaped data with a message field works too.
    expect(
      userSafeBackendError({ message: "bare envelope", data: { message: "Too many attempts." } }, "fb"),
    ).toBe("Too many attempts.");
  });

  test("convexPlatformFailure: a redacted ConvexError is not an outage", () => {
    expect(
      convexPlatformFailure({
        message: "[CONVEX M(gate:operatorLogin)] [Request ID: abc] Server Error",
        data: "Invalid passphrase.",
      }),
    ).toBeUndefined();
  });

  test("userSafeBackendError: real app errors pass through untouched", () => {
    expect(userSafeBackendError(new Error("Wrong passcode"), "fb")).toBe(
      "Wrong passcode",
    );
    expect(userSafeBackendError("plain text error", "fb")).toBe(
      "plain text error",
    );
  });

  test("userSafeBackendError: junk falls back to the caller's message", () => {
    expect(userSafeBackendError(undefined, "Sign-in failed.")).toBe(
      "Sign-in failed.",
    );
    expect(userSafeBackendError({}, "Sign-in failed.")).toBe("Sign-in failed.");
  });
});

describe("backend-outage flag store", () => {
  test("mark/clear are idempotent and notify subscribers once", () => {
    clearBackendOutage();
    expect(getBackendOutage()).toBe(false);

    let notifications = 0;
    const unsub = subscribeBackendOutage(() => {
      notifications += 1;
    });

    markBackendOutage();
    markBackendOutage();
    expect(getBackendOutage()).toBe(true);
    expect(notifications).toBe(1);

    clearBackendOutage();
    clearBackendOutage();
    expect(getBackendOutage()).toBe(false);
    expect(notifications).toBe(2);

    unsub();
  });

  test("subscribe unsubscribe stops notifications", () => {
    clearBackendOutage();
    let notifications = 0;
    const unsub = subscribeBackendOutage(() => {
      notifications += 1;
    });
    unsub();
    markBackendOutage();
    expect(notifications).toBe(0);
    clearBackendOutage();
  });
});

describe("backend-outage recovery probe", () => {
  test("with no probe registered, probing resolves false and never throws", async () => {
    setBackendRecoveryProbe(null);
    expect(await probeBackendRecovered()).toBe(false);
  });

  test("probe success and failure paths", async () => {
    setBackendRecoveryProbe(async () => true);
    expect(await probeBackendRecovered()).toBe(true);

    setBackendRecoveryProbe(async () => {
      throw new Error(PAUSED_BODY);
    });
    expect(await probeBackendRecovered()).toBe(false);

    setBackendRecoveryProbe(null);
  });
});
