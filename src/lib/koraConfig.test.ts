import { describe, expect, test } from "bun:test";
import { KORA_PUBLIC_KEY, isKoraPublicKeyConfigured, isValidKoraPublicKey } from "./koraConfig";

describe("koraConfig", () => {
  test("KORA_PUBLIC_KEY is a string", () => {
    expect(typeof KORA_PUBLIC_KEY).toBe("string");
  });

  test("isValidKoraPublicKey accepts live and test keys", () => {
    expect(isValidKoraPublicKey("pk_live_YuaUyf9joJVp1Hp5pvR2MprjRG7Gp54Bj826XZwE")).toBe(true);
    expect(isValidKoraPublicKey("pk_test_MPc4cAQmn1Lsz9t9GETm3ga4GoLTE29Yarg9TuEU")).toBe(true);
  });

  test("isValidKoraPublicKey rejects malformed values", () => {
    expect(isValidKoraPublicKey("")).toBe(false);
    expect(isValidKoraPublicKey("sk_live_secret")).toBe(false);
    expect(isValidKoraPublicKey("pk_live_")).toBe(false);
    expect(isValidKoraPublicKey("   ")).toBe(false);
    expect(isValidKoraPublicKey("pk_live_has space")).toBe(false);
  });

  test("isKoraPublicKeyConfigured reflects KORA_PUBLIC_KEY", () => {
    expect(typeof isKoraPublicKeyConfigured()).toBe("boolean");
  });
});
