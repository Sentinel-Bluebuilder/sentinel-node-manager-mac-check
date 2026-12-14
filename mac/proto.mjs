// node proto.mjs tests   deploy with three protocols, one paid test each, full evidence per protocol
// node proto.mjs repair  if amneziawg got no data: checksum repair (A), then no segmentation offload (B), test again
// node proto.mjs speed   50 MB with and without a tunnel, with and without the checksum rule
// node proto.mjs spare   the node commands the long runs never reached; only if minutes are left
// One app connection; chain actions 7 s apart; docker commands touch this app's containers only.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { connectCli, sleep } = await import(pathToFileURL(path.join(process.env.SRC, 'scripts/e2e/nm032/nm032-cli.mjs')));
const T = process.env.RUNNER_TEMP;
const PROTOCOLS = (process.env.PROTOCOLS ?? 'wireguard,amneziawg,openvpn').split(',');
const BITS = { wireguard: 1, v2ray: 2, openvpn: 4, amneziawg: 8, xray: 16, hysteria2: 32 };
const NO_DATA_AFTER_MS = 45_000; // a working session is over about 15 s after it opened
const cli = await connectCli();
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (m) => console.log(`${stamp()}  ${m}`);
let failed = 0;

async function run(line, ms = 180_000) {
  const r = await cli.run(line, ms);
  const text = String(r.ok ? r.text : r.error);
  let json;
  try {
    json = JSON.parse(text);
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }
  const ok = r.ok && json?.ok !== false;
  log(`> ${line.replace(/--file "[^"]*"/, '--file ***').slice(0, 160)}  ok=${ok}${ok ? '' : `  ${text.replace(/\s+/g, ' ').slice(0, 200)}`}`);
  return { ok, json, text };
}
async function must(line, ms) {
  const r = await run(line, ms);
  if (!r.ok) throw new Error(`${line.split(' ')[0]}: ${r.text.slice(0, 300)}`);
  return r.json ?? r.text;
}
async function check(name, fn) {
  try {
    log(`PASS  ${name}  - ${await fn()}`);
    return true;
  } catch (err) {
    failed += 1;
    log(`FAIL  ${name}  - ${err.message}`);
    return false;
  }
}
const assert = (c, m) => {
  if (!c) throw new Error(m);
};
/** Never throws: the rest of the evidence is kept even when a tool is missing in the image. */
const docker = (...args) => new Promise((resolve) => {
  execFile('docker', args, { timeout: 130_000, maxBuffer: 64 * 1024 * 1024 }, (err, out, stderr) => {
    resolve({ ok: !err, text: `${out}${stderr}${err ? `\n[docker: ${err.message.split('\n')[0].slice(0, 200)}]` : ''}` });
  });
});
// tcpdump, ethtool and tc, run beside the node on the node's own network. The node image has none of them.
const TOOLS = 'snm-mac-tools';
let toolsReady = false;
async function makeTools() {
  if (toolsReady) return;
  toolsReady = true;
  const r = await new Promise((resolve) => {
    execFile('docker', ['run', '--name', TOOLS, 'alpine:3.20', 'apk', 'add', '--no-cache', 'tcpdump', 'ethtool', 'iproute2'], { timeout: 180_000 }, (err, out, stderr) => resolve(err ? `${err.message} ${stderr}`.slice(0, 300) : ''));
  });
  if (!r) await docker('commit', TOOLS, TOOLS);
  await docker('rm', '-f', TOOLS);
  log(r ? `tools image failed: ${r}` : 'tools image ready');
}
const tools = (nodeBox, script) => docker('run', '--rm', '--network', `container:${nodeBox}`, '--cap-add', 'NET_ADMIN', '--cap-add', 'NET_RAW', '--entrypoint', 'sh', TOOLS, '-c', script);
const TUNNEL = { wireguard: 'dvwg-n1', amneziawg: 'dvaw-n1', openvpn: 'dvov-n1' };
const localNode = async () => (await must('nodes.list')).find((n) => n.target === 'local' && !n.removalStage);

// ─── evidence ───

const NET = `
uname -r
echo "# ip -s link"; ip -s link
echo "# ip addr"; ip addr
echo "# ip rule"; ip rule
echo "# ip route, all tables"; ip route show table all; ip -6 route
echo "# nft list ruleset"; nft list ruleset
echo "# wg and awg"; wg show 2>&1; awg show 2>&1
echo "# sockets"; ss -tunap 2>&1 | cut -c1-200
echo "# counters (InCsumErrors = broken checksums)"; grep -E '^(Ip|Udp|Tcp):' /proc/net/snmp
echo "# mtu"; for i in /sys/class/net/*; do echo "$(basename $i) mtu $(cat $i/mtu)"; done
`;
// From inside the client: does nothing pass, or only large packets?
const PROBE = `
echo "# downloads by size"
for n in 1 1000 20000 1000000; do
  curl -4 -s -m 5 -o /dev/null -w "$n B: got %{size_download}, http %{http_code}, connect %{time_connect}s, total %{time_total}s\\n" "https://speed.cloudflare.com/__down?bytes=$n"
done
echo "# ping by payload size"
for s in 56 1200 1372; do echo "size $s: $(ping -c 2 -W 2 -s $s 1.1.1.1 2>&1 | tail -2 | tr '\\n' ' ')"; done
`;
async function evidence(label, nodeBox, clientBox, service) {
  const f = path.join(T, `net-${label}.txt`);
  const add = (title, text) => fs.appendFileSync(f, `\n===== ${stamp()} ${title}\n${text}\n`);
  add('node container: network', (await docker('exec', nodeBox, 'sh', '-c', NET)).text);
  if (clientBox) {
    add('client container: network', (await docker('exec', clientBox, 'sh', '-c', NET)).text);
    // The captures run while the probes make traffic. Wanted: "cksum ... (correct)" or "(incorrect", and the lengths.
    await makeTools(); // only to look at a test that already failed
    const tun = TUNNEL[service];
    const dump = (dev, filter) => tools(nodeBox, `timeout -s INT 25 tcpdump -ni ${dev} -vv -c 40 '${filter}' 2>&1`);
    const captures = Promise.all([
      dump('eth0', 'tcp port 443'),
      tun ? dump(tun, 'tcp') : { text: 'no tunnel device for this protocol' },
      tools(nodeBox, `for d in eth0 ${tun ?? ''}; do echo "## $d"; ethtool -k $d; done; tc -s qdisc show; tc -s filter show dev eth0 ingress`),
    ]);
    await sleep(3_000);
    add('client container: probes', (await docker('exec', clientBox, 'sh', '-c', PROBE)).text);
    const [eth, tunnel, offload] = await captures;
    add('capture on the node: eth0', eth.text);
    add(`capture on the node: ${tun}`, tunnel.text);
    add('node: offload settings and tc', offload.text);
    const count = (t, w) => t.split(w).length - 1;
    log(`${label}: eth0 checksums ${count(eth.text, '(correct)')} correct, ${count(eth.text, '(incorrect')} incorrect; ${tun} ${count(tunnel.text, '(correct)')} correct, ${count(tunnel.text, '(incorrect')} incorrect`);
    add('client container: network after the probes', (await docker('exec', clientBox, 'sh', '-c', NET)).text);
    add('node container: network after the probes', (await docker('exec', nodeBox, 'sh', '-c', NET)).text);
    add('client daemon log', (await docker('exec', clientBox, 'sh', '-c', 'find /root/.dvpnd /tmp -name client.log -exec tail -60 {} +')).text);
  }
}
async function openSessions(nodeBox) {
  const r = await docker('exec', nodeBox, 'sentinel-dvpn', '--home', '/root/.dvpnd/ctl', '--output', 'json', 'node', 'sessions', '--instance', 'n1');
  if (!r.ok) return [];
  try {
    const j = JSON.parse(r.text);
    return (j.sessions ?? j).filter((x) => x.status !== 'closed');
  } catch (err) {
    log(`sessions not readable: ${err.message}`);
    return [];
  }
}
/** Only the client this app started for this node. */
async function clientOf(nodeId) {
  for (const id of (await docker('ps', '-q')).text.split(/\s+/).filter((x) => /^[0-9a-f]{12}$/.test(x))) {
    const r = await docker('inspect', id);
    if (!r.ok) continue;
    const [c] = JSON.parse(r.text);
    if (c?.Config.Env.some((e) => e.startsWith('TC=test-client-')) && (c.HostConfig.Binds ?? []).some((b) => b.includes(nodeId))) return id;
  }
  return undefined;
}

// ─── deploy and tests ───

async function boxOf(nodeId) {
  const id = (await docker('ps', '-q', '--filter', `label=sentinel-sol.node-id=${nodeId}`)).text.trim();
  assert(/^[0-9a-f]{12}$/.test(id), `node container: ${id.slice(0, 200)}`);
  return id;
}
/** The daemon answers again in a container that was started after `since`. */
async function ready(nodeId, since) {
  for (let i = 0; i < 40; i += 1) {
    const id = (await docker('ps', '-q', '--filter', `label=sentinel-sol.node-id=${nodeId}`)).text.trim();
    const at = id ? (await docker('inspect', '--format', '{{.State.StartedAt}}', id)).text.trim() : '';
    if (Date.parse(at) > Date.parse(since) - 2_000 && (await run(`nodes.daemon ${nodeId}`)).ok) {
      await sleep(15_000); // listing again on chain
      return `container started ${at}, daemon answers`;
    }
    await sleep(3_000);
  }
  throw new Error('not ready after 2 minutes');
}
const rule = (nodeBox, when) => check(`checksum rule set by the app, ${when}`, async () => {
  const f = await docker('exec', nodeBox, 'tc', 'filter', 'show', 'dev', 'eth0', 'ingress');
  const logs = await docker('logs', nodeBox);
  const entry = await docker('inspect', '--format', '{{json .Config.Entrypoint}}', nodeBox);
  fs.appendFileSync(path.join(T, 'net-rule.txt'), `\n===== ${stamp()} ${when}\n${entry.text}\n${f.text}\n`);
  assert(f.ok && /csum \(iph, tcp, udp\)/.test(f.text), `rule missing: ${f.text.slice(0, 300)}`);
  assert(logs.ok && !logs.text.includes('checksum rule not set'), 'the node log says "checksum rule not set"');
  return f.text.replace(/\s+/g, ' ').trim();
});
/** nodes.test only loads 1 MB. Its script waits 4 s after the session opens: hold that wait, load more, let it go on. */
const bigDownload = (nodeId, nodeBox, p, bytes) => check(`${bytes / 1e6} MB over ${p}`, async () => {
  await sleep(7_000);
  let over = false;
  const test = run(`nodes.test ${nodeId} --client host --service ${p}`, 420_000).finally(() => {
    over = true;
  });
  while (!over && !(await openSessions(nodeBox)).length) await sleep(300);
  const box = await clientOf(nodeId);
  assert(box, 'the client was gone before the download could start');
  const r = await new Promise((resolve) => {
    execFile('docker', ['exec', box, 'sh', '-c', `
      i=0; P=''; while [ -z "$P" ] && [ $i -lt 200 ]; do P=$(pidof sleep || pidof curl); i=$((i+1)); [ -n "$P" ] || usleep 50000; done
      [ -n "$P" ] || { echo "nothing to hold"; exit 3; }
      kill -STOP $P; sleep 3
      curl -4 -s -m 200 -o /dev/null -w "got %{size_download} http %{http_code} in %{time_total}s at %{speed_download} B/s\\n" "https://speed.cloudflare.com/__down?bytes=${bytes}"
      kill -CONT $P`], { timeout: 240_000 }, (err, out, stderr) => resolve(`${out}${stderr}${err ? ` [${err.message.split('\n')[0].slice(0, 120)}]` : ''}`.trim()));
  });
  const t = await test;
  assert(r.includes(`got ${bytes} `), r.slice(0, 300) || 'no output');
  assert(t.ok, `the session itself then failed: ${(t.json?.error ?? t.text).slice(0, 200)}`);
  return r;
});

/** One paid test over protocol p; label names its evidence files. True when it passed. */
async function paidTest(nodeId, nodeBox, p, label) {
  await sleep(7_000);
  const since = new Date().toISOString();
  await evidence(`${label}-before`, nodeBox);
  const ok = await check(`paid session over ${p}${label === p ? '' : `, ${label}`}`, async () => {
    let over = false;
    const test = run(`nodes.test ${nodeId} --client host --service ${p}`, 420_000).finally(() => {
      over = true;
    });
    let opened = 0;
    let cut = false;
    while (!over) {
      if (!opened && (await openSessions(nodeBox)).length) {
        opened = Date.now();
        log(`${p}: session open`);
      }
      if (opened && Date.now() - opened > NO_DATA_AFTER_MS) {
        const box = await clientOf(nodeId);
        if (box) {
          log(`${p}: no result ${NO_DATA_AFTER_MS / 1000} s after the session opened; saving both sides, then ending this test`);
          await evidence(`${label}-live`, nodeBox, box, p);
          await docker('kill', box);
          cut = true;
        }
        break;
      }
      await sleep(1_000);
    }
    const r = await test;
    fs.writeFileSync(path.join(T, `test-${label}.txt`), r.text);
    assert(!cut, 'the download did not finish; test ended early, see the net- and test- files');
    assert(r.ok, (r.json?.error ?? r.text).slice(0, 300));
    assert(r.json.serviceType === p && r.json.downloadedBytes > 0, `ran over ${r.json.serviceType}, ${r.json.downloadedBytes} B`);
    assert(r.json.revenueAfter > r.json.revenueBefore, `revenue ${r.json.revenueBefore} -> ${r.json.revenueAfter}`);
    return `${r.json.downloadedBytes} B, revenue ${r.json.revenueBefore} -> ${r.json.revenueAfter}`;
  });
  await evidence(`${label}-after`, nodeBox);
  fs.writeFileSync(path.join(T, `node-log-${label}.txt`), (await docker('logs', '--timestamps', '--since', since, nodeBox)).text);
  // A client that was cut off keeps its place; the sessions phase expects an empty node.
  const left = (await run(`nodes.sessions ${nodeId}`)).json;
  for (const s of Array.isArray(left) ? left : []) {
    await sleep(7_000);
    await run(`nodes.closeSession ${nodeId} --id ${s.id}`);
  }
  return ok;
}

async function deployNode() {
  await must(`wallet.importKey --file "${process.env.TEST_KEYFILE}"`);
  const w = await must('wallet.refreshBalance');
  assert(w.address === process.env.EXPECT_ADDRESS, 'wrong wallet');
  log(`wallet ${w.balanceSOL} SOL, ${w.balanceDVPN} tDVPN`);
  const settings = path.join(process.env.HOME, 'Library/Group Containers/group.com.docker/settings-store.json');
  fs.writeFileSync(path.join(T, 'net-docker.txt'), [
    `settings-store.json: ${fs.existsSync(settings) ? fs.readFileSync(settings, 'utf8') : 'missing'}`,
    (await docker('info')).text,
    (await docker('network', 'inspect', 'bridge')).text,
  ].join('\n=====\n'));

  const j = await must(`deploy.start --target local --moniker mac-proto --gb 0.002 --hr 0.001 --lease 0.001 --protocols ${PROTOCOLS.join(',')} --port 26000 --skip-port-check`, 120_000);
  let st;
  for (let i = 0; i < 48; i += 1) {
    st = await must(`deploy.status ${j.jobId}`);
    if (['done', 'error', 'cancelled'].includes(st?.phase)) break;
    await sleep(5_000);
  }
  assert(st?.phase === 'done', `deploy ended as ${st?.phase}: ${st?.log}`);
  const n = await localNode();
  assert(n, 'deploy done, but no local node is listed');
  const chain = await must(`nodes.chain ${n.id}`);
  const want = PROTOCOLS.reduce((sum, p) => sum + BITS[p], 0);
  await check(`deploy with ${PROTOCOLS.join(', ')}`, () => {
    assert(chain.protocols === want, `protocol bits ${chain.protocols}, expected ${want}`);
    return `${n.id}, protocol bits ${want}`;
  });
  const nodeBox = (await docker('ps', '-q', '--filter', `label=sentinel-sol.node-id=${n.id}`)).text.trim();
  assert(/^[0-9a-f]{12}$/.test(nodeBox), `node container: ${nodeBox.slice(0, 200)}`);
  return { n, nodeBox };
}

async function tests() {
  const { n, nodeBox } = await deployNode();
  const passed = {};
  await rule(nodeBox, 'after the deploy');
  for (const p of PROTOCOLS) passed[p] = await paidTest(n.id, nodeBox, p, p);

  await sleep(7_000);
  const restarted = await check('nodes.restart', async () => {
    const t = new Date().toISOString();
    await must(`nodes.restart ${n.id}`, 240_000);
    return ready(n.id, t);
  });
  if (restarted) {
    const box = await boxOf(n.id);
    await rule(box, 'after nodes.restart');
    for (const p of ['amneziawg', 'openvpn']) await paidTest(n.id, box, p, `after-restart-${p}`);
  }

  await sleep(7_000);
  const again = await check('docker restart of the node container', async () => {
    const t = new Date().toISOString();
    const r = await docker('restart', await boxOf(n.id));
    assert(r.ok, r.text.slice(0, 300));
    return ready(n.id, t);
  });
  if (again) {
    const box = await boxOf(n.id);
    await rule(box, 'after docker restart');
    await paidTest(n.id, box, 'amneziawg', 'after-docker-restart-amneziawg');
    await bigDownload(n.id, box, 'amneziawg', 50_000_000);
  }
  fs.writeFileSync(path.join(T, 'proto-result.json'), JSON.stringify({ nodeBox, passed }));
}

// ─── candidate repairs, on the node's network only ───

async function repair() {
  const { nodeBox, passed } = JSON.parse(fs.readFileSync(path.join(T, 'proto-result.json'), 'utf8'));
  if (passed.amneziawg) {
    log('SKIP  repairs: amneziawg already works');
    return;
  }
  const n = await localNode();
  assert(n, 'no local node');
  const apply = async (name, script) => {
    const r = await tools(nodeBox, script);
    fs.appendFileSync(path.join(T, 'net-repairs.txt'), `\n===== ${stamp()} ${name}\n${script}\n${r.text}\n`);
    log(`${r.ok ? 'PASS' : 'FAIL'}  ${name} applied  - ${r.text.replace(/\s+/g, ' ').slice(0, 300)}`);
    if (!r.ok) failed += 1;
    return r.ok;
  };
  let works = '';
  const a = await apply('repair A', 'set -e; tc qdisc add dev eth0 clsact; tc filter add dev eth0 ingress protocol ip matchall action csum ip4h tcp udp; tc filter show dev eth0 ingress');
  if (a && (await paidTest(n.id, nodeBox, 'amneziawg', 'repair-A-amneziawg'))) works = 'A';
  if (!works) {
    await apply('repair B', `rc=0; for d in eth0 ${TUNNEL.amneziawg} ${TUNNEL.openvpn}; do ethtool -K $d tso off gso off gro off || rc=1; ethtool -k $d | grep -E 'segmentation|receive-offload'; done; exit $rc`);
    if (await paidTest(n.id, nodeBox, 'amneziawg', 'repair-AB-amneziawg')) works = a ? 'A+B' : 'B';
  }
  if (works) await paidTest(n.id, nodeBox, 'openvpn', `repair-${works.replace('+', '')}-openvpn`);
  log(works ? `PASS  a repair works for amneziawg  - ${works}` : 'FAIL  no repair works for amneziawg');
  if (!works) failed += 1;
}

// ─── speed: is a slow tunnel ours, or Docker's network on this Mac? ───

/** The same file without a tunnel: the host slows down clients that fetch too much, so this is the control. */
const directDownload = (bytes) => {
  const CURL = ['-4', '-s', '-m', '150', '-o', '/dev/null', '-w', 'got %{size_download} http %{http_code} in %{time_total}s at %{speed_download} B/s', `https://speed.cloudflare.com/__down?bytes=${bytes}`];
  return (name, file, args) => check(name, async () => {
    const out = await new Promise((resolve) => {
      execFile(file, [...args, ...CURL], { timeout: 170_000 }, (err, o, e) => resolve(`${o}${e}${err ? ` [${err.message.split('\n')[0].slice(0, 120)}]` : ''}`.trim()));
    });
    assert(out.includes(`got ${bytes} `), out.slice(0, 300) || 'no output');
    return out;
  });
};

async function speed() {
  const { n, nodeBox } = await deployNode();
  await rule(nodeBox, 'before the speed test');
  const bytes = 50_000_000;
  const direct = directDownload(bytes);
  const image = (await docker('inspect', '--format', '{{.Config.Image}}', nodeBox)).text.trim();
  for (const t of [1, 2]) {
    await direct(`(a) the Mac itself, try ${t}`, '/usr/bin/curl', []);
    await direct(`(b) node container, no tunnel, try ${t}`, 'docker', ['exec', nodeBox, 'curl']);
    await direct(`(c) second container, no tunnel, try ${t}`, 'docker', ['run', '--rm', '--entrypoint', 'curl', image]);
    await bigDownload(n.id, nodeBox, 'wireguard', bytes);
    await bigDownload(n.id, nodeBox, 'amneziawg', bytes);
  }
  const off = await docker('exec', nodeBox, 'tc', 'qdisc', 'del', 'dev', 'eth0', 'clsact');
  const left = await docker('exec', nodeBox, 'tc', 'filter', 'show', 'dev', 'eth0', 'ingress');
  await check('checksum rule removed for the comparison', () => {
    assert(off.ok && !left.text.includes('csum'), `${off.text} ${left.text}`.slice(0, 300));
    return 'gone';
  });
  for (const t of [1, 2]) await direct(`(f) node container, no tunnel, no rule, try ${t}`, 'docker', ['exec', nodeBox, 'curl']);
}

// ─── offload: do large packets still reach the tunnel with a wrong checksum? ───

async function offload() {
  const { n, nodeBox } = await deployNode();
  await rule(nodeBox, 'before the offload test');
  await makeTools();
  const bytes = 50_000_000;
  const direct = directDownload(bytes);
  const control = (when) => direct(`control, no tunnel, ${when}`, 'docker', ['exec', nodeBox, 'curl']);
  /** 50 MB with a capture of the tunnel (headers only) and the counters around it. */
  const measured = async (p, label) => {
    const dev = TUNNEL[p];
    const stats = `ip -s link show ${dev}; tc -s filter show dev eth0 ingress; grep -E '^(Ip|Tcp|Udp):' /proc/net/snmp; for d in eth0 ${dev}; do echo "## $d"; ethtool -k $d | grep -E 'checksumming|segmentation|receive-offload'; done`;
    await control(`before ${p} ${label}`);
    const before = await tools(nodeBox, stats);
    const cap = tools(nodeBox, `timeout -s INT 110 tcpdump -ni ${dev} -B 16384 -vv -c 4000 'tcp src port 443' 2>&1 | grep -oE '(correct|incorrect)|length [0-9]+$' | paste - - | awk '{w=$1; l=$3; k=(l==0?"0":l<=1448?"1-1448":"over 1448"); c[w" length "k]++} END{for(x in c) print c[x], x}'`);
    const ok = await bigDownload(n.id, nodeBox, p, bytes);
    await control(`after ${p} ${label}`);
    const packets = (await cap).text.trim();
    const after = await tools(nodeBox, stats);
    fs.appendFileSync(path.join(T, 'net-offload.txt'), `\n===== ${stamp()} ${label} ${p}\n--- packets towards the client\n${packets}\n--- before\n${before.text}\n--- after\n${after.text}\n`);
    log(`${label} ${p}: packets towards the client: ${packets.replace(/\n/g, '; ')}`);
    return ok;
  };
  await bigDownload(n.id, nodeBox, 'wireguard', bytes);
  for (const p of ['amneziawg', 'openvpn']) await measured(p, 'app rule only,');
  await check('segmentation offload switched off (repair B)', async () => {
    const r = await tools(nodeBox, `rc=0; for d in eth0 ${TUNNEL.amneziawg} ${TUNNEL.openvpn}; do ethtool -K $d tso off gso off gro off || rc=1; done; exit $rc`);
    assert(r.ok, r.text.slice(0, 300));
    return 'eth0 and both tunnels';
  });
  for (const p of ['amneziawg', 'openvpn']) await measured(p, 'with repair B,');
  await bigDownload(n.id, nodeBox, 'wireguard', bytes);
}

// ─── spare ───

async function spare() {
  const n = await localNode();
  assert(n, 'no local node');
  const chain = () => must(`nodes.chain ${n.id}`);
  const step = async (line, proof) => {
    await sleep(7_000);
    await check(line.split(' ')[0], async () => {
      await must(line, 240_000);
      return proof ? proof() : 'ok';
    });
  };
  await step(`nodes.redeem ${n.id}`);
  const before = (await chain()).revenue;
  await step(`nodes.withdraw --nodeId ${n.id}`, async () => {
    const after = (await chain()).revenue;
    assert(after < before, `revenue ${before} -> ${after}`);
    return `revenue ${before} -> ${after}`;
  });
  await step(`nodes.updatePricing --nodeId ${n.id} --gb 0.003 --hr 0.002 --lease 0.002`, async () => `chain now: ${JSON.stringify(await chain()).slice(0, 500)}`);
  await step(`nodes.relist ${n.id}`);
  await step(`nodes.restart ${n.id}`);
  await step(`nodes.stop ${n.id}`);
  await step(`nodes.start ${n.id}`);
  await step(`nodes.setProtocols ${n.id} --protocols wireguard,v2ray`, async () => {
    const bits = (await chain()).protocols;
    assert(bits === 3, `protocol bits ${bits}, expected 3`);
    return 'protocol bits 3';
  });
}

try {
  if (process.argv[2] === 'tests') await tests();
  else if (process.argv[2] === 'repair') await repair();
  else if (process.argv[2] === 'spare') await spare();
  else if (process.argv[2] === 'speed') await speed();
  else if (process.argv[2] === 'deploy') await deployNode();
  else if (process.argv[2] === 'offload') await offload();
  else throw new Error('use: tests | repair | spare | speed | offload | deploy');
} catch (err) {
  failed += 1;
  log(`FAIL  ${process.argv[2]}: ${err.message}`);
}
cli.close();
process.exit(failed ? 1 : 0);
