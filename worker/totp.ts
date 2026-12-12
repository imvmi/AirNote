// TOTP（RFC 6238）：HMAC-SHA1、30 秒一步、6 位数字，与常见验证器 App 默认设置一致。
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const STEP = 30;

/** 解析 Base32 密钥，允许空格、短横线、小写和末尾的 =；格式无效或少于 80 位时返回 null。 */
export function base32(secret: string): Uint8Array<ArrayBuffer> | null {
  const s = secret.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  if (s.length < 16 || /[^A-Z2-7]/.test(s)) return null;
  const out: number[] = [];
  let bits = 0,
    value = 0;
  for (const c of s) {
    value = (value << 5) | ALPHABET.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 255);
    }
  }
  return new Uint8Array(out);
}

export async function hotp(
  key: Uint8Array<ArrayBuffer>,
  counter: number,
  digits = 6,
) {
  const msg = new ArrayBuffer(8);
  const view = new DataView(msg);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const k = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg));
  const o = h[19] & 15;
  const n =
    ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, "0");
}

/**
 * 校验验证码，允许前后各一个时间步的时钟误差。
 * 返回匹配到的时间步编号（用于防重放），不匹配返回 null。
 */
export async function verify(
  key: Uint8Array<ArrayBuffer>,
  code: string,
  now = Date.now(),
) {
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / 1000 / STEP);
  let found: number | null = null;
  // 三个窗口都算一遍，耗时不随匹配位置变化。
  for (const c of [current - 1, current, current + 1]) {
    const expected = await hotp(key, c);
    let v = 0;
    for (let i = 0; i < 6; i++)
      v |= expected.charCodeAt(i) ^ code.charCodeAt(i);
    if (v === 0 && found === null) found = c;
  }
  return found;
}
