import { describe, expect, it } from "vitest";
import { base32, hotp, verify } from "../worker/totp";

// RFC 6238 附录 B 的 SHA-1 测试向量；密钥为 ASCII "12345678901234567890"。
const key = new TextEncoder().encode("12345678901234567890");
const vectors: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("totp", () => {
  it("matches RFC 6238 vectors", async () => {
    for (const [t, code] of vectors)
      expect(await hotp(key, Math.floor(t / 30), 8)).toBe(code);
  });
  it("decodes base32 and rejects bad secrets", () => {
    expect(base32("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")).toEqual(key);
    expect(base32("gezd gnbv gy3t qojq gezd gnbv gy3t qojq")).toEqual(key);
    expect(base32("GEZDGNBV")).toBeNull();
    expect(base32("GEZDGNBVGY3TQOJ1")).toBeNull();
  });
  it("accepts ±1 step and returns the matched step", async () => {
    const now = 1111111111 * 1000;
    const step = Math.floor(1111111111 / 30);
    for (const d of [-1, 0, 1]) {
      const code = await hotp(key, step + d);
      expect(await verify(key, code, now)).toBe(step + d);
    }
    expect(await verify(key, await hotp(key, step + 2), now)).toBeNull();
    expect(await verify(key, "12345", now)).toBeNull();
  });
});
