import { priceProblem, type PriceProblem } from '../../../shared/price';
import { msg, t, type Msg } from '../i18n';

export type PricingUnit = 'tDVPN' | 'USD';

const TEXT: Record<PriceProblem, Msg> = {
  low: msg('Every price must be greater than 0. The smallest is 0.000001 tDVPN.'),
  high: msg('A price cannot be more than 1,000,000,000 tDVPN.'),
  decimals: msg('A price can have at most 6 decimals.'),
};

/** The first thing wrong with these prices in words, or undefined when all can be used. */
export function pricesError(values: readonly (string | number)[], unit: PricingUnit = 'tDVPN'): string | undefined {
  for (const v of values) {
    const problem = priceProblem(v);
    if (problem) return unit === 'USD'
      ? t('Enter a USD price from 0.000000001 to 1,000,000, with up to 9 decimal places.')
      : t(TEXT[problem]);
  }
  return undefined;
}
