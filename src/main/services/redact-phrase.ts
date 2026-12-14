import { wordlist } from '@scure/bip39/wordlists/english';

const WORDS = new Set(wordlist);
const RUN = /[A-Za-z]+(?:[\s,]+[A-Za-z]+){11,}/g;
const KEY_NUMBERS = /\[\s*(?:\d{1,3}\s*,\s*){31,}\d{1,3}\s*\]/g;

/**
 * Hides a recovery phrase (12 or more words of the BIP-39 list in a row) and the number list of a key
 * file, wherever they stand in a text. The field names of a log line say nothing about a phrase that
 * ended up inside an error message.
 */
export function redactPhrases(text: string): string {
  return text.replace(KEY_NUMBERS, '[redacted]').replace(RUN, (run) => {
    const parts = run.split(/([\s,]+)/); // word, gap, word, gap, …
    const out: string[] = [];
    for (let i = 0; i < parts.length; ) {
      let end = i;
      while (end < parts.length && WORDS.has(parts[end].toLowerCase())) end += 2;
      if ((end - i) / 2 >= 12) {
        out.push('[redacted]');
        i = end - 1; // the gap after the last word
      } else {
        end = Math.max(end - 1, i + 1);
        out.push(...parts.slice(i, end));
        i = end;
      }
      if (i < parts.length) out.push(parts[i]); // the gap
      i += 1;
    }
    return out.join('');
  });
}
