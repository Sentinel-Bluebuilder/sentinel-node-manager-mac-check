import { MIcon } from './MIcon';
import '../screens/system.css';
import { t } from '../i18n';

type CpuVendor = 'amd' | 'nvidia' | 'intel' | 'apple' | 'arm' | 'unknown';

function detectCpuVendor(model: string): CpuVendor {
  const m = model.toLowerCase();
  if (/\bamd\b|ryzen|epyc|threadripper|radeon/.test(m)) return 'amd';
  if (/nvidia|geforce|quadro|tesla|grace/.test(m)) return 'nvidia';
  if (/\bintel\b|core\s*i[3579]|xeon|pentium|celeron/.test(m)) return 'intel';
  if (/\bapple\b|\bm[123]\b/.test(m)) return 'apple';
  if (/\barm\b|cortex|snapdragon|ampere/.test(m)) return 'arm';
  return 'unknown';
}

/**
 * Vendor wordmarks. Rendered as text-based SVGs so they read clearly at any
 * size and stay sharp under HiDPI. Brand colours used directly. The hosting
 * badge in `SpecsSnapshotCard` paints a neutral light tile behind these so
 * the AMD/Intel/Nvidia hues stay legible in both light and dark themes.
 */
function VendorMark({ vendor, size = 18 }: { vendor: CpuVendor; size?: number }) {
  switch (vendor) {
    case 'amd':
      // AMD pre-2013 wordmark — sourced from
      // https://commons.wikimedia.org/wiki/File:AMD_logo_pre-2013.svg
      // (public domain). Black "AMD" + the green arrow tile.
      return (
        <svg
          width={size * 3.2}
          height={size * 0.76}
          viewBox="0 0 800 190.803"
          aria-label="AMD"
          role="img"
        >
          <g>
            <path
              fill="#000000"
              d="M187.888,178.12H143.52l-13.573-32.735H56.003L43.637,178.12H0L66.667,12.776h47.761L187.888,178.12z M91.155,52.285L66.912,116.53h50.913L91.155,52.285z"
            />
            <path
              fill="#000000"
              d="M349.056,12.776h35.88V178.12h-41.219V74.842l-44.608,51.878h-6.301l-44.605-51.878V178.12h-41.219V12.776h35.88l53.093,61.336L349.056,12.776z"
            />
            <path
              fill="#000000"
              d="M489.375,12.776c60.364,0,91.391,37.573,91.391,82.909c0,47.517-30.058,82.435-96,82.435h-68.369V12.776H489.375z M457.613,147.815h26.906c41.457,0,53.823-28.127,53.823-52.375c0-28.368-15.276-52.363-54.308-52.363h-26.422V147.815L457.613,147.815z"
            />
          </g>
          <g>
            <polygon
              fill="#00A76D"
              points="748.028,51.981 662.769,51.981 610.797,0 800,0 800,189.21 748.028,137.235"
            />
            <polygon
              fill="#00A76D"
              points="662.708,137.296 662.708,62.397 609.2,115.901 609.2,190.804 684.089,190.804 737.594,137.296"
            />
          </g>
        </svg>
      );
    case 'nvidia':
      // NVIDIA wordmark in brand green.
      return (
        <svg
          width={size * 3}
          height={size}
          viewBox="0 0 120 40"
          aria-label="NVIDIA"
          role="img"
        >
          <text
            x="60"
            y="30"
            textAnchor="middle"
            fontFamily="'Inter', 'Helvetica Neue', Arial, sans-serif"
            fontWeight="800"
            fontSize="26"
            letterSpacing="0.5"
            fill="#76B900"
          >
            {t('NVIDIA')}
          </text>
        </svg>
      );
    case 'intel':
      // Intel wordmark in brand blue, rounded lowercase.
      return (
        <svg
          width={size * 2.4}
          height={size}
          viewBox="0 0 96 40"
          aria-label={t('Intel')}
          role="img"
        >
          <text
            x="48"
            y="30"
            textAnchor="middle"
            fontFamily="'Inter', 'Helvetica Neue', Arial, sans-serif"
            fontWeight="700"
            fontSize="26"
            letterSpacing="-0.5"
            fill="#0071C5"
          >
            intel
          </text>
        </svg>
      );
    case 'apple':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="#000000"
          aria-label={t('Apple')}
          role="img"
        >
          <path d="M16.5 12.5 C16.5 10.5 18 9.5 18 9.5 C17 8 15.5 8 14.5 8 C13 8 12.5 8.7 11.5 8.7 C10.5 8.7 9.5 8 8.2 8 C6.5 8 4.5 9.2 4.5 12.5 C4.5 16 7 19 8.5 19 C9.4 19 10 18.3 11.5 18.3 C13 18.3 13.4 19 14.5 19 C15.7 19 17 17 17.5 15.5 C17 15.3 16.5 14.3 16.5 12.5 Z M13.5 7 C14.2 6.2 14.5 5 14.4 4 C13.4 4.1 12.4 4.7 11.7 5.5 C11.1 6.2 10.7 7.4 10.8 8.4 C11.8 8.5 12.8 7.9 13.5 7 Z" />
        </svg>
      );
    case 'arm':
      return (
        <svg
          width={size * 2.4}
          height={size}
          viewBox="0 0 96 40"
          aria-label={t('Arm')}
          role="img"
        >
          <text
            x="48"
            y="30"
            textAnchor="middle"
            fontFamily="'Inter', 'Helvetica Neue', Arial, sans-serif"
            fontWeight="800"
            fontSize="26"
            fill="#0091BD"
          >
            arm
          </text>
        </svg>
      );
    default:
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="#6b7280"
          aria-hidden
        >
          <rect x="6" y="6" width="12" height="12" rx="2" />
          <rect x="9" y="9" width="6" height="6" rx="1" fill="#ffffff" />
        </svg>
      );
  }
}

export function ProcessorIdentity({ model, heading }: { model: string; heading?: string }) {
  return (
    <div className="sy-cpu sy-cpu-box">
      <div className="sy-vendor">
        <VendorMark vendor={detectCpuVendor(model)} size={18} />
      </div>
      <div className="min-w-0">
        {heading ? <h3 className="sy-label">{heading}</h3> : <div className="sy-label">{t('Processor')}</div>}
        <div className="sy-row-title">{model}</div>
      </div>
    </div>
  );
}

export function NodeShare({
  icon,
  name,
  available,
  total,
  ratio,
}: {
  icon: string;
  name: string;
  available?: string;
  total: string;
  ratio?: number;
}) {
  return (
    <div className="sy-meter sy-tone-accent">
      <div className="sy-meter-top">
        <span className="sy-label sy-meter-name">
          <MIcon name={icon} size={14} />
          {name}
        </span>
        <span className="sy-text sy-num">
          {available === undefined ? total : <>{available} <span className="sy-of">{t('of {total}', { total })}</span></>}
        </span>
      </div>
      {ratio !== undefined && <div className="sy-bar" aria-hidden="true">
        <i style={{ width: `${Math.max(0, Math.min(1, ratio)) * 100}%` }} />
      </div>}
    </div>
  );
}
