/** Offline activation-code verifier for the optional +18 gate.
 * Format: MBOX18- followed by 12 hexadecimal payload chars and a 4-char checksum.
 * This is a checksum/obfuscation scheme, NOT encryption or strong anti-tampering.
 */
const PREFIX = "MBOX18-";
const HEX = "0123456789ABCDEF";

function calculateChecksum(payload: string): string {
  let value = 0x18B0;
  for (let i = 0; i < payload.length; i++) {
    const digit = HEX.indexOf(payload[i]);
    value = (value * 33 + digit + (i + 1) * 17) & 0xFFFF;
  }
  return value.toString(16).toUpperCase().padStart(4, "0");
}

export function validateAdultActivationCode(age: number, input: string): boolean {
  if (!Number.isInteger(age) || age < 18 || age > 120) return false;
  const code = input.trim().toUpperCase().replace(/\s+/g, "");
  if (!code.startsWith(PREFIX)) return false;
  const suffix = code.slice(PREFIX.length);
  if (!/^[0-9A-F]{16}$/.test(suffix)) return false;
  const payload = suffix.slice(0, 12);
  const checksum = suffix.slice(12);
  return calculateChecksum(payload) === checksum;
}

export function normalizeAdultActivationCode(input: string): string {
  return input.trim().toUpperCase().replace(/\s+/g, "");
}
