// Copies logs to out/ with the test key, RPC key, key arrays and recovery phrases removed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const T = process.env.RUNNER_TEMP;
const S = process.env.SRC;
const out = path.resolve('out');
fs.mkdirSync(out, { recursive: true });
const data = path.join(os.homedir(), 'Library/Application Support/sentinel-node-manager-solana');
const list = (d) => (fs.existsSync(d)
  ? fs.readdirSync(d).map((f) => path.join(d, f)).filter((f) => fs.statSync(f).isFile())
  : []);
const files = [
  ...list(T).filter((f) => /\.(log|json|txt)$/.test(f) && !/test-key/.test(f)),
  ...list(path.join(data, 'logs')),
  ...list(path.join(S, 'tests/e2e/reports')),
  ...['cli-rest-state.json', 'e2e-state.json', 'e2e-calls.json', 'cli-args-result.json'].map((f) => path.join(S, 'tests/e2e', f)).filter((f) => fs.existsSync(f)),
];
const key = (process.env.TEST_KEY || '').trim();
const rpcKey = (process.env.HELIUS_RPC_URL || '').match(/key=([^&\s]+)/)?.[1];
for (const f of files) {
  let t = fs.readFileSync(f, 'utf8');
  for (const s of [key, rpcKey]) if (s) t = t.split(s).join('***');
  t = t
    .replace(/\[(\s*\d{1,3}\s*,){31,}\s*\d{1,3}\s*\]/g, '[***]')
    .replace(/(\\*"mnemonic\\*"\s*:\s*\\*")[a-z ]+/gi, '$1***');
  fs.writeFileSync(path.join(out, path.basename(f)), t);
}
console.log(files.map((f) => path.basename(f)).join('\n'));
