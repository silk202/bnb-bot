import { describe, expect, test } from "bun:test";
import { nativeAmountOf, nativeGasOf, payoutNativeOf } from "../native-amount";

describe("native-amount accessors", () => {
  test("a current row reads its native names", () => {
    const row = { amountNative: 0.42, gasUsedNative: 0.0003, payoutNative: 0.42 };
    expect(nativeAmountOf(row)).toBe(0.42);
    expect(nativeGasOf(row)).toBe(0.0003);
    expect(payoutNativeOf(row)).toBe(0.42);
  });

  test("an archive row reads its legacy names", () => {
    const row = { amountBnb: 0.42, gasUsedBnb: 0.0003, payoutBnb: 0.42 };
    expect(nativeAmountOf(row)).toBe(0.42);
    expect(nativeGasOf(row)).toBe(0.0003);
    expect(payoutNativeOf(row)).toBe(0.42);
  });

  test("a missing payout stays undefined, never a fabricated zero", () => {
    expect(payoutNativeOf({ amountNative: 1 })).toBeUndefined();
    expect(nativeGasOf({ amountNative: 1 })).toBeUndefined();
    expect(nativeAmountOf({})).toBe(0);
  });
});
