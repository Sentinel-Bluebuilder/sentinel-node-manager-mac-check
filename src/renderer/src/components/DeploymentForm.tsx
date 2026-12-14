import { priceProblem } from '../../../shared/price';
import { useEffect, useId, useState } from 'react';
import type { HostCapacity, VpnServiceType } from '../../../shared/types';
import { fmtSpendable } from '../lib/format';
import { useApp } from '../store/app';
import { ProcessorIdentity } from './HardwareSnapshot';
import { MIcon } from './MIcon';
import '../screens/deploy-local.css';
import './deployment-pricing.css';
import { type Msg, intlLocale, msg, t } from '../i18n';

/** 1 tDVPN bond (returned on removal). */
export const DEPLOY_MIN_DVPN = 1;
/** 0.05 SOL to the node key + 0.01 for the funding tx. */
export const DEPLOY_MIN_SOL = 0.06;

/** Docker reports the shared engine ceiling, not current load. */
export function DeploymentCapacity({ capacity, pending, dockerReachable }: {
  capacity: HostCapacity;
  pending?: boolean;
  dockerReachable?: boolean;
}) {
  const resources = [
    { label: t('Logical CPUs'), host: capacity.hostCores, docker: capacity.dockerCores, divisor: 1 },
    { label: t('Memory (GiB)'), host: capacity.hostMemoryMb, docker: capacity.dockerMemoryMb, divisor: 1024 },
  ];
  const known = (n?: number): n is number => n !== undefined && Number.isFinite(n) && n > 0;
  const missing = pending ? t('Reading hardware…') : t('Not reported');
  return (
    <section className="dl-capacity" aria-label={t('Host capacity')}>
      <div className="cap-summary">
        <div className="cap-identity">
          <ProcessorIdentity heading={t('Host capacity')} model={capacity.cpuModel || (pending ? t('Detecting processor…') : t('Processor unknown'))} />
        </div>
        <div className="cap-sheet">
          <table aria-label={t('Host and Docker capacity')}>
            <thead><tr><th scope="col">{t('Resource')}</th><th scope="col">{t('Docker capacity')}</th><th scope="col">{t('Host total')}</th></tr></thead>
            <tbody>{resources.map(({ label, host, docker, divisor }) => {
              const format = (value: number) => (value / divisor).toLocaleString(intlLocale(), { maximumFractionDigits: 1 });
              return (
                <tr key={label}>
                  <th scope="row">{t(label)}</th>
                  {[docker, host].map((value, i) => (
                    <td key={i}>
                      {known(value) ? <span className="cap-value">{format(value)}</span> :
                        <span className="cap-missing">{i === 0 && dockerReachable === false ? t('Docker offline') : missing}</span>}
                    </td>
                  ))}
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

type ProtocolOption = {
  id: VpnServiceType;
  label: string;
  /** Brand logo when the app ships one; otherwise a Material icon. */
  logo?: string;
  icon?: string;
  caption: Msg;
  blurb: Msg;
};

/** All six protocols the Solana dvpn program advertises (on-chain bitmask). */
export const PROTOCOL_OPTIONS: ProtocolOption[] = [
  { id: 'wireguard', label: 'WireGuard', logo: './brand/protocols/wireguard.svg', caption: msg('Kernel VPN over UDP'), blurb: msg('Fast, UDP, kernel VPN. The default.') },
  { id: 'amneziawg', label: 'AmneziaWG', logo: './brand/protocols/amneziawg.svg', caption: msg('Obfuscated WireGuard'), blurb: msg('WireGuard with obfuscated handshakes.') },
  { id: 'v2ray', label: 'V2Ray', logo: './brand/protocols/v2ray.png', caption: msg('WebSocket or gRPC'), blurb: msg('TLS proxy over WebSocket / gRPC.') },
  { id: 'xray', label: 'Xray', logo: './brand/protocols/xray.svg', caption: msg('VLESS or VMess'), blurb: msg('Faster V2Ray fork (VLESS / VMess).') },
  { id: 'openvpn', label: 'OpenVPN', logo: './brand/protocols/openvpn.svg', caption: msg('Broad device support'), blurb: msg('The classic, works almost everywhere.') },
  { id: 'hysteria2', label: 'Hysteria2', logo: './brand/protocols/hysteria2.svg', caption: msg('QUIC transport'), blurb: msg('QUIC; built for lossy, long links.') },
];

export function DeploymentProtocolPicker({ value, onChange, values, onChangeValues }: {
  value: VpnServiceType;
  onChange: (next: VpnServiceType) => void;
  /**
   * Several protocols on one node (multi-protocol node image only): every chosen protocol, main
   * first. With these set the picker is a multi-select that keeps at least one protocol on.
   */
  values?: VpnServiceType[];
  onChangeValues?: (next: VpnServiceType[]) => void;
}) {
  const group = useId();
  const multi = values !== undefined && onChangeValues !== undefined;
  const chosen = multi ? values : [value];
  const toggle = (id: VpnServiceType) => {
    if (!multi) return onChange(id);
    const next = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id];
    if (next.length === 0) return;
    onChangeValues(next);
    onChange(next[0]);
  };
  return (
    <fieldset className="dl-protocols">
      <legend className="dl-section-title">
        {multi ? t('VPN protocols') : t('VPN protocol')}
        {multi && <span>{t('one or more, one bond for all')}</span>}
      </legend>
      <div className="dl-choices">
        {PROTOCOL_OPTIONS.map((option) => {
          const on = chosen.includes(option.id);
          const main = multi && chosen.length > 1 && chosen[0] === option.id;
          return (
            <label key={option.id} className="dl-choice" data-primary={chosen[0] === option.id || undefined} title={t(option.blurb)}>
              <input
                type={multi ? 'checkbox' : 'radio'}
                name={group}
                value={option.id}
                checked={on}
                disabled={multi && on && chosen.length === 1}
                onChange={() => toggle(option.id)}
              />
              <span className="dl-choice-mark"><img src={option.logo} alt="" draggable={false} /></span>
              <span className="dl-choice-copy">
                <span>{t(option.label)}</span>
                {main ? (
                  <small className="dl-choice-main" title={t('Older client apps connect with this one')}>{t('Main protocol')}</small>
                ) : (
                  <small>{t(option.caption)}</small>
                )}
              </span>
            </label>
          );
        })}
      </div>
      {multi && chosen.length > 1 && (
        <label className="dl-main-pick">
          <span className="field-label">{t('Main protocol')}</span>
          <select
            className="field-input"
            value={chosen[0]}
            onChange={(e) => {
              const main = e.target.value as VpnServiceType;
              const next = [main, ...chosen.filter((x) => x !== main)];
              onChangeValues(next);
              onChange(main);
            }}
          >
            {chosen.map((id) => (
              <option key={id} value={id}>{PROTOCOL_OPTIONS.find((o) => o.id === id)?.label ?? id}</option>
            ))}
          </select>
          <small>{t('Older client apps connect with this one.')}</small>
        </label>
      )}
    </fieldset>
  );
}

type RateField = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  fallback?: string;
};

export function DeploymentPricing({ rates }: { rates: RateField[] }) {
  const group = useId();
  return (
    <fieldset className="dl-prices" aria-labelledby={group}>
      <legend className="dl-section-title">
        <span className="dl-price-title" id={group}>{t('Pricing')}</span>
        <span className="dl-rate-currency">
          <img src="./brand/sentinel-shield-transparent.png" alt="" />
          {t('1 tDVPN = $0.001 (fixed)')}
        </span>
      </legend>
      <div className="dl-rate-grid">
        {rates.map(({ label, value, onChange, min = '0.000001', fallback }, index) => {
          const usesFallback = fallback !== undefined && Number(value) === 0;
          const effectiveRate = usesFallback ? fallback : value;
          return (
            <label key={label}>
              <span className="field-label">{t(label)}</span>
              <span className="dl-rate-pair">
                <input className="field-input" type="number" step="0.000001" min={min}
                  aria-label={t('{label} in tDVPN', { label })} aria-describedby={`${group}-unit-${index}`}
                  placeholder={fallback} value={value} onChange={(e) => onChange(e.target.value)}
                  aria-invalid={!!priceProblem(usesFallback ? fallback : value)} />
                {usesFallback && <span aria-hidden="true" className="dl-rate-divider">=</span>}
                <span className="dl-rate-unit" id={`${group}-unit-${index}`} title={usesFallback ? t('0 uses the hourly rate, {fallback} tDVPN', { fallback }) : undefined}>
                  {usesFallback ? t('{fallback} (hourly rate)', { fallback }) : 'tDVPN'}
                  {!priceProblem(effectiveRate) && <small className="dl-usd">{Number(Number(effectiveRate) * 0.001).toLocaleString(intlLocale(),{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:9})}</small>}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function CheckRow({ icon, label, pass, children }: {
  icon: string;
  label: string;
  pass?: boolean;
  children: React.ReactNode;
}) {
  return (
    <li>
      <span className="dl-check-icon"><MIcon name={icon} size={17} aria-hidden /></span>
      <div><h3>{t(label)}</h3><div className="dl-check-detail">{children}</div></div>
      <span className={`dl-check-state ${pass === undefined ? 'pending' : pass ? 'passed' : 'attention'}`}>
        <MIcon name={pass === undefined ? 'more_horiz' : pass ? 'check_circle' : 'error_outline'} size={16} aria-hidden />
        <span className="sr-only">{pass === undefined ? t('Unconfirmed') : pass ? t('Passed') : t('Needs attention')}</span>
      </span>
    </li>
  );
}

function FundingAmount({ label, required, unit, balance }: {
  label: string;
  required: number;
  unit: string;
  balance?: number;
}) {
  const short = balance !== undefined && balance < required;
  return (
    <div>
      <h3>{t(label)}</h3>
      <p className="dl-funding-figure">{required} <span>{unit}</span></p>
      <p>{balance === undefined ? t('Balance unavailable') : t('{balance} available', { balance: unit === 'SOL' ? fmtSpendable(balance, 4, 9) : fmtSpendable(balance) })}</p>
      {short && <p className="dl-funding-short">{t('Short by {required} {unit}', { required: (required - balance).toLocaleString(intlLocale(), { maximumFractionDigits: unit === 'SOL' ? 9 : 6 }), unit })}</p>}
    </div>
  );
}

export function DeploymentFunding() {
  const wallet = useApp((state) => state.wallet);
  const balance = wallet?.balanceReadAt === undefined ? undefined : wallet;
  const navigate = useApp((state) => state.navigate);
  return (
    <section className="card dl-panel">
      <header className="dl-panel-head">
        <h2>{t('Wallet funding')}</h2>
        <button type="button" className="dl-text-action" onClick={() => navigate({ name: wallet?.address ? 'wallet' : 'wallet-setup' })}>
          {wallet?.address ? t('Open wallet') : t('Create or restore a wallet')}{' '}<MIcon name="arrow_forward" size={13} aria-hidden />
        </button>
      </header>
      <div className="dl-funding">
        <FundingAmount label={t('Node bond')} required={DEPLOY_MIN_DVPN} unit="tDVPN" balance={balance?.balanceDVPN} />
        <FundingAmount label={t('SOL minimum')} required={DEPLOY_MIN_SOL} unit="SOL" balance={balance?.balanceSOL} />
      </div>
      <dl className="dl-funding-split" aria-label={t('SOL funding breakdown')}>
        <div><dt>{t('Node key · rent and fees')}</dt><dd>{t('0.05 SOL')}</dd></div>
        <div><dt>{t('App wallet · fee buffer')}</dt><dd>{t('0.01 SOL')}</dd></div>
      </dl>
    </section>
  );
}

// ─── Several protocols per node ───

type DeployCapabilities = { multiProtocol: boolean; imageTag: string };

/** What this build can deploy: several protocols per node, and the node image it pins. */
export function useDeployCapabilities(): DeployCapabilities {
  const [caps, setCaps] = useState<DeployCapabilities>({ multiProtocol: false, imageTag: '' });
  useEffect(() => {
    // The preload bridge only reloads on a full app restart, so a window that has been open
    // since before this call existed does not have it. Stay on the single-protocol defaults
    // instead of throwing and taking the whole window down.
    if (typeof window.api.deploy?.capabilities !== 'function') {
      console.warn('deploy capabilities unavailable: restart the app to load the new bridge');
      return undefined;
    }
    let live = true;
    window.api.deploy
      .capabilities()
      .then((c) => {
        if (live) setCaps(c);
      })
      .catch((err: unknown) => console.warn('deploy capabilities unavailable', err));
    return () => {
      live = false;
    };
  }, []);
  return caps;
}

/** Whether this build can put several protocols on one node (needs a multi-protocol node image). */
export function useMultiProtocol(): boolean {
  return useDeployCapabilities().multiProtocol;
}

export { nodePortCount } from '../../../shared/port-block';

/** The protocol fields of a deploy request: the main protocol, plus the full list when several. */
export function deployProtocols(multi: boolean, service: VpnServiceType, services: VpnServiceType[]) {
  if (!multi || services.length <= 1) return { serviceType: multi ? services[0] ?? service : service };
  return { serviceType: services[0], serviceTypes: services };
}
