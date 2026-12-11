import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

let lastTime = 0;
let counter = 0;

/** `<prefix>_<ulid>`：48 位毫秒时间戳 + 80 位随机数 + 10 位同毫秒序号，按时间可排序 */
export function newId(prefix: string): string {
  const now = Date.now();
  counter = now === lastTime ? (counter + 1) % 1024 : 0;
  lastTime = now;

  let time = '';
  let rest = now;
  for (let index = 0; index < 10; index += 1) {
    time = ALPHABET[rest % 32] + time;
    rest = Math.floor(rest / 32);
  }

  const bytes = randomBytes(10);
  let random = '';
  for (let index = 0; index < 16; index += 1) {
    const bit = index * 5;
    const byte = bit >> 3;
    const shift = bit & 7;
    const value = ((bytes[byte] << 8) | (bytes[byte + 1] ?? 0)) >> (11 - shift);
    random += ALPHABET[value & 31];
  }

  return `${prefix}_${time}${random}${ALPHABET[counter % 32]}${ALPHABET[(counter >> 5) % 32]}`;
}
