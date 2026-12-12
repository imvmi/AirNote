// 生成 TOTP 密钥：node scripts/totp-secret.mjs [账号名]
// 输出 Base32 密钥（填入验证器 App 和 Worker Secret TOTP_SECRET）以及 otpauth:// 链接。
import { randomBytes } from "node:crypto";
const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const bytes = randomBytes(20);
let bits = 0,
  value = 0,
  secret = "";
for (const b of bytes) {
  value = (value << 8) | b;
  bits += 8;
  while (bits >= 5) {
    bits -= 5;
    secret += A[(value >> bits) & 31];
  }
}
const account = process.argv[2] || "owner";
console.log("密钥（Base32）：", secret);
console.log("分组显示：      ", secret.match(/.{4}/g).join(" "));
console.log(
  "otpauth 链接：  ",
  `otpauth://totp/${encodeURIComponent("青笺:" + account)}?secret=${secret}&issuer=${encodeURIComponent("青笺")}&algorithm=SHA1&digits=6&period=30`,
);
