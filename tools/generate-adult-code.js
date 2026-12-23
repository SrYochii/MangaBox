#!/usr/bin/env node
const crypto = require("node:crypto");
const HEX = "0123456789ABCDEF";
function checksum(payload) {
  let value = 0x18B0;
  for (let i = 0; i < payload.length; i++) {
    const digit = HEX.indexOf(payload[i]);
    value = (value * 33 + digit + (i + 1) * 17) & 0xFFFF;
  }
  return value.toString(16).toUpperCase().padStart(4, "0");
}
const count = Math.max(1, Math.min(1000, Number(process.argv[2]) || 1));
for (let n = 0; n < count; n++) {
  const payload = crypto.randomBytes(6).toString("hex").toUpperCase();
  console.log(`MBOX18-${payload}${checksum(payload)}`);
}
