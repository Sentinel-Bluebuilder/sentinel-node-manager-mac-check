// node money.mjs nodes      addresses and unlock times of this app's nodes
// node money.mjs withdraw   nodes.withdrawBond: refused early, then run at the unlock time (local nodes)
// node money.mjs cleanup    start removal of every node left, finish the local ones, return the funds
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BACK_TO = '9enW4xCJrmytnEC6VsJYPbcT2ng3QTUwUkAHSrKR9Xrj';
const KEEP_SOL = 0.02; // fees for closing test channels after their 2 h grace
const { connectCli, sleep } = await import(pathToFileURL(path.join(process.env.SRC, 'scripts/e2e/nm032/nm032-cli.mjs')));
const cli = await connectCli();
const log = (m) => console.log(`${new Date().toISOString()}  ${m}`);

async function run(line, ms = 180_000) {
  const t = Date.now();
  let r;
  try {
    r = await cli.run(line, ms);
  } catch (err) {
    r = { ok: false, error: `client: ${err.message}` };
  }
  let json;
  if (r.ok) {
    try {
      json = JSON.parse(r.text);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
  }
  const good = r.ok && json?.ok !== false;
  return { good, json, text: String(r.ok ? r.text : r.error), ms: Date.now() - t };
}
const show = (line, r) => log(`> ${line}  ok=${r.good} ${r.ms} ms  ${r.text.replace(/\s+/g, ' ').slice(0, 400)}`);
async function nodes() {
  const r = await run('nodes.list');
  if (!r.good || !Array.isArray(r.json)) throw new Error(`nodes.list: ${r.text.slice(0, 200)}`);
  return r.json;
}
const brief = (n) => JSON.stringify({ id: n.id, moniker: n.moniker, target: n.target, host: n.host, operator: n.operatorAddress, nodePda: n.nodePda, unbonding: n.unbondingPda, stage: n.removalStage, unbondsAt: n.unbondsAt, error: n.removalError });

/** Drive local removals to the end. True when none is left. */
async function finishLocal(maxMin) {
  const end = Date.now() + maxMin * 60_000;
  const early = new Set();
  let shown = 0;
  while (Date.now() < end) {
    const left = (await nodes()).filter((n) => n.target !== 'remote');
    if (!left.length) return true;
    for (const n of left) {
      const wait = n.unbondsAt ? Date.parse(n.unbondsAt) - Date.now() : Infinity;
      if (n.removalStage !== 'unbonding') continue;
      if (wait > 20_000 && !early.has(n.id)) {
        early.add(n.id);
        show(`nodes.withdrawBond ${n.id} (before the unlock: must be refused)`, await run(`nodes.withdrawBond ${n.id}`));
      } else if (wait <= 5_000) {
        // The app adds 15 s to the unlock time, for this command and for its own poller (every 60 s).
        if (wait > -16_000) await sleep(wait + 16_000);
        show(`nodes.withdrawBond ${n.id}`, await run(`nodes.withdrawBond ${n.id}`, 600_000));
        await sleep(7_000);
      }
    }
    if (Date.now() - shown > 300_000) {
      shown = Date.now();
      left.forEach((n) => log(`waiting ${brief(n)}`));
    }
    const next = Math.min(...left.map((n) => (n.unbondsAt ? Date.parse(n.unbondsAt) - Date.now() : 15_000)));
    await sleep(Math.max(2_000, Math.min(15_000, next)));
  }
  return false;
}

const what = process.argv[2];
let rc = 0;
if (what === 'nodes') {
  const list = await nodes();
  log(`${list.length} node(s)`);
  list.forEach((n) => console.log(brief(n)));
} else if (what === 'haslocal') {
  const ok = (await nodes()).some((n) => n.target !== 'remote' && !n.removalStage && n.status !== 'error');
  log(ok ? 'a local node is there' : 'no usable local node: stopping here');
  rc = ok ? 0 : 1;
} else if (what === 'withdraw') {
  rc = (await finishLocal(70)) ? 0 : 1;
  log(rc ? 'a local node is still there' : 'no local node left');
} else if (what === 'cleanup') {
  for (const n of (await nodes()).filter((x) => !x.removalStage)) {
    show(`nodes.remove ${n.id}`, await run(`nodes.remove ${n.id}`));
    await sleep(45_000);
  }
  // NOWAIT=1: the bonds are taken back later, outside this job; the keys are in the encrypted backup.
  if (process.env.NOWAIT !== '1' && !(await finishLocal(70))) rc = 1;
  show('nodes.sweepTestChannels', await run('nodes.sweepTestChannels', 600_000));
  await sleep(7_000);
  (await nodes()).forEach((n) => log(`LEFT ${brief(n)}`));
  const w = await run('wallet.refreshBalance');
  if (w.good && w.json.address === process.env.EXPECT_ADDRESS) {
    const sol = Math.floor((w.json.balanceSOL - KEEP_SOL) * 1e6) / 1e6;
    if (process.env.KEEP_FUNDS === '1') log('funds stay in the wallet for the next job');
    else if (sol > 0 || w.json.balanceDVPN > 0) {
      const line = `wallet.send --to ${BACK_TO} --amount ${w.json.balanceDVPN}${sol > 0 ? ` --sol ${sol}` : ''}`;
      show(line, await run(line));
    }
    await sleep(7_000);
    show('wallet.refreshBalance', await run('wallet.refreshBalance'));
  } else {
    log('wallet not available, funds stay in it (its key is kept elsewhere)');
    rc = 1;
  }
}
cli.close();
process.exit(rc);
