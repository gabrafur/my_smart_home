// COOLIX sends three bytes, each followed by its complement, twice.
// The temperature nibble is non-linear. Keep the captured cool/auto fan fields.
// https://github.com/crankyoldgit/IRremoteESP8266/blob/master/src/ir_Coolix.h
const temperatures = [0, 1, 3, 2, 6, 7, 5, 4, 12, 13, 9, 8, 10, 11];
let bytes;
if (msg.payload === "off") bytes = [0xb2, 0x7b, 0xe0];
else if (msg.payload === "light") bytes = [0xb5, 0xf5, 0xa5];
else if (typeof msg.payload === "string" && /^(1[7-9]|2[0-9]|30)$/.test(msg.payload)) {
    bytes = [0xb2, 0xbf, temperatures[Number(msg.payload) - 17] << 4];
} else return null;

const frame = [4398, -4398];
for (const byte of bytes) {
    for (const value of [byte, byte ^ 255]) {
        for (let mask = 128; mask; mask >>= 1) frame.push(553, value & mask ? -1624 : -553);
    }
}
frame.push(553);
msg.intent = msg.payload;
msg.payload = { ir_code_to_send: { modulation: 38000, timings: [...frame, -5214, ...frame] } };
return msg;
