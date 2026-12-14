import type { Route } from '../store/app';
import { type Msg, msg } from '../i18n';

// Every number and button name here was checked against the code and the live devnet program
// (program.status: feeBps 200, minNodeBond 1 tDVPN, unbondingSeconds 3600,
// channelCloseGraceSeconds 7200, nodeListingTtlSeconds 86400). Change them together.

type GuideRoute = Extract<Route, {
  name: 'wallet' | 'earnings' | 'usage' | 'nodes' | 'deploy-local' | 'deploy-ssh' | 'deploy-ssh-batch' | 'manage-docker' | 'on-chain-specs'
  | 'activity' | 'settings' | 'cli' | 'system' | 'network';
}>;

export interface HelpGuide {
  icon: string;
  title: Msg;
  body: Msg;
  action?: { label: Msg; route: GuideRoute };
}

interface HelpSection {
  icon: string;
  label: Msg;
  heading: Msg;
  intro: Msg;
  guides: HelpGuide[];
}

const myNodes = { label: msg('Open My Nodes'), route: { name: 'nodes' } } as const;
const thisComputer = { label: msg('Deploy locally'), route: { name: 'deploy-local' } } as const;
const cloudServer = { label: msg('Deploy via SSH'), route: { name: 'deploy-ssh' } } as const;

export const HELP_SECTIONS: HelpSection[] = [
  {
    icon: 'rocket_launch',
    label: msg('Get started'), heading: msg('Your first node'), intro: msg('Fund your devnet wallet, choose where the node runs, then pick its protocols and prices.'), guides: [
      {
        icon: 'account_balance_wallet',
        title: msg('Fund your app wallet'),
        body: msg('Each node needs 1 tDVPN for its bond and 0.06 SOL: 0.05 SOL goes to the node’s own key for rent and fees, 0.01 SOL stays as a buffer. In Wallet, choose Receive to copy your Solana devnet address or scan its QR code. The app checks the balance before it moves anything.'),
        action: { label: msg('Open wallet'), route: { name: 'wallet' } },
      },
      {
        icon: 'alt_route',
        title: msg('Choose where the node runs'),
        body: msg('Choose Deploy locally to run the node in Docker on this computer. Choose Deploy via SSH to run it on a remote server. Many cloud servers does the same for up to 1,000 servers in one batch. Every option creates the same kind of node.'),
      },
      {
        icon: 'desktop_windows',
        title: msg('Host on this computer'),
        body: msg('Start Docker Desktop on Windows or macOS, or Docker Engine on Linux. Forward the node’s ports, TCP and UDP, from your router to this computer. The first suggested port is 20000. One computer can run up to 3 nodes, and they share its CPU, disk and bandwidth. Keep the computer and Docker running so users can connect.'),
        action: thisComputer,
      },
      {
        icon: 'cloud',
        title: msg('Host on a cloud server'),
        body: msg('Use an Ubuntu or Debian VPS that you can log in to over SSH as root, or as a user with passwordless sudo. Sign in with a password or an SSH key. The app installs Docker if it is missing. Open the node’s ports, TCP and UDP, in the provider’s firewall. The first suggested port is 41000. Test connection checks the login before anything is funded.'),
        action: cloudServer,
      },
      {
        icon: 'grid_view',
        title: msg('Host on many cloud servers'),
        body: msg('Paste one server per line as host, user, SSH port, node name, first port, or add rows by hand. Test all SSH checks up to 20 logins at a time. Deploys run 1, 5, 10 or 20 servers at once (10 by default), never two on the same server. The app checks that the wallet can fund every row first. Above 20 rows, add your own RPC endpoint: the public devnet RPC rate-limits large batches.'),
        action: { label: msg('Open Many cloud servers'), route: { name: 'deploy-ssh-batch' } },
      },
      {
        icon: 'price_change',
        title: msg('Set node prices'),
        body: msg('Enter a positive tDVPN price per GB, per hour and per lease-hour; there is no cap. To change prices later, open the node and choose Edit pricing. The node restarts and publishes the new prices on chain.'),
        action: myNodes,
      },
    ],
  },
  {
    icon: 'hub',
    label: msg('Protocols & ports'), heading: msg('Protocols and ports'), intro: msg('One node can serve several VPN protocols with one bond and one funding.'), guides: [
      {
        icon: 'checklist',
        title: msg('Serve several protocols on one node'),
        body: msg('Tick one or more of WireGuard, AmneziaWG, V2Ray, Xray, OpenVPN and Hysteria2 when you deploy. The node lists all of them on chain under one bond. Users pick the protocol their app supports. Several protocols need node image 0.3.8 or later, which the app downloads by default.'),
      },
      {
        icon: 'star',
        title: msg('The main protocol'),
        body: msg('With two or more protocols, choose a main protocol. Older client apps only know one protocol per node, so they connect with the main one. Newer apps can use any protocol the node lists.'),
      },
      {
        icon: 'settings_ethernet',
        title: msg('How many ports a node uses'),
        body: msg('A node with one protocol uses 5 consecutive ports. A node with several uses one port for its API, one each for WireGuard, AmneziaWG, OpenVPN and Hysteria2, and three each for V2Ray and Xray: all six protocols take 11 ports. The deploy form shows the exact range. Nodes on the same computer or server need ranges that do not overlap.'),
      },
      {
        icon: 'swap_horiz',
        title: msg('Change a node’s protocols'),
        body: msg('Open the node, tick or untick protocols, choose the main one, then Apply protocols. The node restarts and keeps its first port; the range grows or shrinks with the protocols, so open any new ports in the firewall. The app waits until the chain lists the new set. A node on an older image shows a note: applying several protocols also updates its image.'),
        action: myNodes,
      },
      {
        icon: 'dns',
        title: msg('HNS resolver'),
        body: msg('Handshake (HNS) is a naming system no company or government controls. With the HNS Resolver on, users of your node can open HNS names on every protocol; normal websites work as before. It downloads about 210 MB once, then uses about 10 MB of memory. After you switch it on, HNS names resolve once the Handshake chain has synced, which can take a few minutes.'),
      },
    ],
  },
  {
    icon: 'tune',
    label: msg('Node operations'), heading: msg('Running a node'), intro: msg('Open a node in My Nodes to test it, collect revenue and keep it listed.'), guides: [
      {
        icon: 'science',
        title: msg('Test a connection'),
        body: msg('Test node opens a real paid session and sends traffic through the tunnel from the node’s own host. Test from here does the same from this computer, so it proves the node is reachable from outside. Both buttons test the main protocol; nodes.test <id> --service <protocol> in the CLI tests another one.'),
        action: myNodes,
      },
      {
        icon: 'savings',
        title: msg('Get test escrow back'),
        body: msg('Each test locks 0.2 tDVPN in a payment channel; the session spends a tiny part of it. The app starts closing the channel, and 2 hours later the unspent part returns to your wallet automatically. Wallet shows test escrow still out. Reclaim test escrow runs the next step now.'),
        action: { label: msg('Open wallet'), route: { name: 'wallet' } },
      },
      {
        icon: 'payments',
        title: msg('Withdraw revenue'),
        body: msg('Users pay with signed vouchers, which the node redeems on chain. The program keeps a 2% protocol fee. Open the node and choose Withdraw to move its revenue to your wallet, or use Claim all in My Nodes for every node at once. Use Redeem now first if the node still holds unredeemed vouchers.'),
        action: myNodes,
      },
      {
        icon: 'paid',
        title: msg('Read the Earnings page'),
        body: msg('Earnings follows the money. Not collected yet is what users have paid that the node still holds as vouchers. Ready to withdraw is what the node has collected on chain. Withdrawn is what reached your wallet. Earned counts every payment collected since the app first read the node, after the protocol fee, and keeps the total of a node after it is removed. The app records earnings when it reads them, so striped bars include time the app was closed.'),
        action: { label: msg('Open Earnings'), route: { name: 'earnings' } },
      },
      {
        icon: 'group',
        title: msg('P2P payments and subscriptions'),
        body: msg('Earnings has a tab for each. P2P payments lists every payment from a user. Subscriptions shows which plans have your nodes and what income to expect. A provider pays your node per hour through one lease, however many of its plans have the node. To get into a plan, give a provider the address of your node.'),
        action: { label: msg('Open Earnings'), route: { name: 'earnings' } },
      },
      {
        icon: 'data_usage',
        title: msg('Read the Usage page'),
        body: msg('Usage shows what your nodes served. Data served is everything users sent and received, counted inside the node; 1 GB is 1,000,000,000 bytes. Some protocols count their own overhead, so a user’s meter can show a little less. Connected time adds up all sessions: two users for one hour are two hours. Leased time is how long providers reserved a node, whether or not anyone was connected. Connection tests count as usage. History starts with the sessions a node still lists when the app first reads it, and stays after a node is removed.'),
        action: { label: msg('Open Usage'), route: { name: 'usage' } },
      },
      {
        icon: 'group',
        title: msg('How users are counted'),
        body: msg('One user is one wallet, however many sessions, nodes or payment types it used in the range. New users had their first session on record in the range; returning users were there before. Connected now counts users with an open session when the app last read the node. A session without traffic stays open for up to 15 minutes. Nodes on an older image do not say who uses a subscription: the page then shows a plus sign after the number, and how many sessions have no user.'),
        action: { label: msg('Open Usage'), route: { name: 'usage' } },
      },
      {
        icon: 'sell',
        title: msg('How usage is paid'),
        body: msg('Subscriptions are sessions a provider pays for through its plan. Peer-to-peer users pay the node directly, per GB or per hour. Not reported means the node runs an older image that does not say which of the two it is: restart the node to update it, and sessions it still lists move to the right type. The totals do not change.'),
        action: { label: msg('Open Usage'), route: { name: 'usage' } },
      },
      {
        icon: 'fact_check',
        title: msg('Listing, Re-list and Inspect'),
        body: msg('A listing is valid for 24 hours and a running node renews it before it ends. Re-list renews it now. Redeem now settles outstanding vouchers. Inspect checks the node’s signed metadata and TLS pin as a client would, and that the node can be found on chain.'),
        action: myNodes,
      },
      {
        icon: 'restart_alt',
        title: msg('Restart, stop and start nodes'),
        body: msg('Open a node to Restart or Stop it. Restart also moves a node on an older prebuilt image to the one this app uses. In My Nodes, Stop all stops every running node and keeps their data; Start all brings them back. A stopped node stays listed until its listing runs out, but users cannot connect to it.'),
        action: myNodes,
      },
      {
        icon: 'receipt_long',
        title: msg('Read a node’s logs'),
        body: msg('The node page shows the latest container logs. Export saves them as plain text, as a log file or as JSON with timestamp, level, message and fields. Activity lists everything the app did: deploys, node changes, wallet transfers and tests.'),
        action: { label: msg('Open Activity'), route: { name: 'activity' } },
      },
      {
        icon: 'memory',
        title: msg('On-chain hardware specs'),
        body: msg('At deploy, each node publishes its CPU, core count and memory on chain as a memo signed by its key. The figures are reported by the operator, not checked by the network. On-Chain Specs shows this computer’s snapshot and exactly what gets published. If the hardware changes, open the node and choose Publish specs.'),
        action: { label: msg('Open On-Chain Specs'), route: { name: 'on-chain-specs' } },
      },
    ],
  },
  {
    icon: 'inventory_2',
    label: msg('Removing nodes'), heading: msg('Removing a node'), intro: msg('Removal returns the bond and every remaining token to your wallet.'), guides: [
      {
        icon: 'delete_sweep',
        title: msg('What Remove node does'),
        body: msg('Remove node runs these steps in order: redeem outstanding vouchers, stop the container, delist the node, close it on chain, wait for the bond to unlock, withdraw the bond, then sweep the node key’s funds to your wallet. The node page shows each step.'),
        action: myNodes,
      },
      {
        icon: 'schedule',
        title: msg('When the bond comes back'),
        body: msg('After the node closes, its bond stays locked for 1 hour (the program’s unbonding period). The app then withdraws it by itself while it is open. If you quit, removal resumes the next time the app starts. Withdraw bond on the node page does the same step by hand.'),
        action: myNodes,
      },
      {
        icon: 'link_off',
        title: msg('Removing when a server is gone'),
        body: msg('Closing a node and withdrawing its bond are signed by a small helper that normally runs in Docker on this computer. If this computer has no Docker, Settings → Servers can use any Linux server you reach over SSH; the node key is copied there for one command and deleted right after. Firewall rules and files stay on a server the app can no longer reach.'),
        action: { label: msg('Open Settings'), route: { name: 'settings', section: 'servers' } },
      },
    ],
  },
  {
    icon: 'shield_lock',
    label: msg('Keys & recovery'), heading: msg('Wallet and node keys'), intro: msg('Your app wallet and each node have separate keys. Keep a backup of each.'), guides: [
      {
        icon: 'vpn_key',
        title: msg('Back up your wallet and node keys'),
        body: msg('Keep your wallet’s recovery phrase or original Solana key file offline. A key-file wallet has no phrase. The app encrypts its local copies with the operating system’s keychain; if the computer has no keychain, deploys are refused before any funds move. Each node also has its own signing key on its host.'),
      },
      {
        icon: 'visibility',
        title: msg('Find a node’s recovery phrase'),
        body: msg('Right after a deploy, the app asks you to save the node’s phrase once. Later, open the node and choose Recovery phrase. Store the words privately: anyone with them controls the node, its bond and its revenue.'),
        action: myNodes,
      },
      {
        icon: 'restore',
        title: msg('Recover nodes on a new computer'),
        body: msg('Restore the app wallet with its phrase or key file. In My Nodes, choose Recover nodes: it reads the wallet’s history for every node it funded, for free and without sending anything. Each node returns with its prices and status. Use Reconnect servers to manage the ones on cloud servers again.'),
        action: myNodes,
      },
      {
        icon: 'link',
        title: msg('Reconnect servers after a restart'),
        body: msg('SSH logins are kept in memory until the app quits. After a restart, choose Reconnect servers in My Nodes and enter each login. Tick Remember logins on this computer to save them encrypted, so you are not asked again; Settings → Servers lists and forgets saved logins.'),
        action: myNodes,
      },
      {
        icon: 'swap_vert',
        title: msg('Send tokens'),
        body: msg('In Wallet, choose Send funds. Enter a Solana address, a tDVPN and/or SOL amount and an optional memo, then review the transfer before it is sent. Log out removes the wallet from this device; you need its phrase or key file to restore it.'),
        action: { label: msg('Open wallet'), route: { name: 'wallet' } },
      },
      {
        icon: 'folder_off',
        title: msg('Remove local app data'),
        body: msg('Back up your wallet and node keys first, and finish removing any nodes you are retiring. Quit the app, then delete its sentinel-node-manager-solana folder: %APPDATA% on Windows, ~/Library/Application Support on macOS, ~/.config on Linux. This erases the local encrypted backups.'),
      },
    ],
  },
  {
    icon: 'terminal',
    label: msg('Automation'), heading: msg('Command line and agents'), intro: msg('Everything the app does can be run as a command.'), guides: [
      {
        icon: 'terminal',
        title: msg('The built-in CLI'),
        body: msg('Open CLI and type a command such as nodes.list or wallet.refreshBalance. Click a command on the left to insert its usage; the up and down keys recall history. The CLI calls the same functions as the buttons, so results match the app.'),
        action: { label: msg('Open CLI'), route: { name: 'cli' } },
      },
      {
        icon: 'cable',
        title: msg('Use PowerShell, scripts or an AI agent'),
        body: msg('Start the CLI server in CLI. It listens only on this computer: a named pipe on Windows, ~/.sentinel-node-manager-solana/cli.sock on macOS and Linux. One client runs commands at a time; the others watch read-only. On Windows, the CLI screen can open a PowerShell window already connected.'),
        action: { label: msg('Open CLI'), route: { name: 'cli' } },
      },
      {
        icon: 'code',
        title: msg('Deploy from a command'),
        body: msg('deploy.start --target remote --moniker my-node --gb 0.002 --hr 0.001 --protocols wireguard,v2ray --port 41000 --ssh-host 1.2.3.4 --ssh-key-file <path>. Use --service for a single protocol and --hns to turn on the HNS resolver. deploy.status shows progress.'),
        action: { label: msg('Open CLI'), route: { name: 'cli' } },
      },
    ],
  },
  {
    icon: 'gavel',
    label: msg('Network rules'), heading: msg('Devnet rules and limits'), intro: msg('The Sentinel program on Solana devnet sets these values. The app reads them before each deploy.'), guides: [
      {
        icon: 'account_balance',
        title: msg('Bond, fee and timings'),
        body: msg('Bond: 1 tDVPN minimum per node. Protocol fee: 2% of what users pay. Unbonding: 1 hour after a node closes. Listing: valid for 24 hours, renewed by a running node before it ends. Payment channels: 2 hours to close after closing starts.'),
      },
      {
        icon: 'science',
        title: msg('Devnet only'),
        body: msg('This app runs on Solana devnet. tDVPN and devnet SOL are test tokens with no value. The node software and every number on this page can change before a mainnet release.'),
      },
      {
        icon: 'settings',
        title: msg('RPC endpoints and fees'),
        body: msg('Settings → Network lists the Solana RPC endpoints the app uses and checks whether each one answers. Add your own endpoint for large batches. The priority fee setting adds a small tip per transaction so it lands faster when the network is busy.'),
        action: { label: msg('Open Settings'), route: { name: 'settings', section: 'network' } },
      },
      {
        icon: 'download',
        title: msg('Where the node software comes from'),
        body: msg('By default the app downloads the prebuilt node image for the host’s CPU (x86_64 or arm64), checks its SHA-256 against the hash built into the app, and loads it into Docker. Settings → Node runtime can build it from a source folder instead; several protocols per node need the prebuilt image.'),
        action: { label: msg('Open Settings'), route: { name: 'settings', section: 'runtime' } },
      },
    ],
  },
  {
    icon: 'build',
    label: msg('Troubleshooting'), heading: msg('Find the problem'), intro: msg('Start with the symptom you see in Node Manager.'), guides: [
      {
        icon: 'block',
        title: msg('Nobody can reach the node on this computer'),
        body: msg('Open Network. It shows whether your router, a second router or your provider stops incoming connections. A router can be opened. A provider that shares one public address between customers cannot: ask it for a public IP address, set up a relay, or run the node on a server.'),
        action: { label: msg('Open Network'), route: { name: 'network' } },
      },
      {
        icon: 'swap_calls',
        title: msg('What a relay does'),
        body: msg('A relay is a small Linux server of yours with a public address. Users connect to it, and a WireGuard tunnel takes the traffic to the node on this computer. You pay for the server, all node traffic passes through it, and the node is offline when it is. Your node key stays on this computer.'),
        action: { label: msg('Open Network'), route: { name: 'network' } },
      },
      {
        icon: 'cloud_off',
        title: msg('Docker is unreachable'),
        body: msg('On Windows or macOS, open Manage Docker and start Docker Desktop. On Linux, start Docker Engine. Refresh once the engine is ready. Force-quit only when Docker Desktop is stuck on starting: it kills Docker’s processes and shuts down WSL on Windows.'),
        action: { label: msg('Open Manage Docker'), route: { name: 'manage-docker' } },
      },
      {
        icon: 'hourglass_empty',
        title: msg('Deployment appears stuck'),
        body: msg('Read the latest line of the deploy log. The first deployment on a host downloads the node image (about 100 MB); later ones reuse it. Check Activity for a recorded error.'),
        action: { label: msg('Open Activity'), route: { name: 'activity' } },
      },
      {
        icon: 'key_off',
        title: msg('The server login fails'),
        body: msg('Check the host, SSH port, user, and the password or key. "All configured authentication methods failed" means the server refused the login. The user must be root or have passwordless sudo. Test connection checks this before anything is funded.'),
        action: cloudServer,
      },
      {
        icon: 'block',
        title: msg('Ports overlap another node'),
        body: msg('Each node on a computer or server needs its own port range. If the form says the ports overlap, pick a first port above the other node’s range; the message names that node and its range.'),
      },
      {
        icon: 'money_off',
        title: msg('Not enough funds'),
        body: msg('A deploy needs 1 tDVPN and 0.06 SOL in the wallet. A batch needs that for every row, and tells you how many rows the wallet covers. The check runs before anything is sent, so nothing is lost.'),
        action: { label: msg('Open wallet'), route: { name: 'wallet' } },
      },
      {
        icon: 'help',
        title: msg('What each node status means'),
        body: msg('Online: the node answers and users can find it. Starting: it was started in the last few minutes. Stopped: you stopped it. Node down: its server is on, but the node does not answer; restart it. Server down: the server is switched off or deleted; turn it on, or remove the node to get its bond back. Not listed: it runs, but users cannot find it until you restart it. Can’t check: the app could not reach it just now and tries again by itself.'),
        action: myNodes,
      },
      {
        icon: 'wifi_off',
        title: msg('A listed node is unreachable'),
        body: msg('Run Inspect from the node’s page, then Test from here. Check the node’s port range in the host firewall. For a node on this computer, also check router forwarding; for a cloud server, the provider firewall.'),
        action: myNodes,
      },
      {
        icon: 'layers',
        title: msg('Several protocols are refused'),
        body: msg('Several protocols need the prebuilt node image 0.3.8 or later. If Settings → Node runtime builds from source, switch it to prebuilt, or pick one protocol.'),
        action: { label: msg('Open Settings'), route: { name: 'settings', section: 'runtime' } },
      },
      {
        icon: 'archive',
        title: msg('Export diagnostics for support'),
        body: msg('Choose Export diagnostics and pick where to save the ZIP. It holds app logs, the last 50 events, node details without key backups, and settings with RPC keys removed. Review it before sharing.'),
      },
    ],
  },
];
