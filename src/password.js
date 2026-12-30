import { randomInt } from 'node:crypto';

// No look-alike characters (0/O, 1/l/I), so it can also be read out or typed by hand.
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export const generatePassword = (length = 14) =>
  Array.from({ length }, () => CHARS[randomInt(CHARS.length)]).join('');
