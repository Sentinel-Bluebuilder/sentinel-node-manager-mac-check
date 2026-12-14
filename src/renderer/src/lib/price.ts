import { priceProblem, type PriceProblem } from '../../../shared/price';
import { msg, t, type Msg } from '../i18n';

const TEXT: Record<PriceProblem, Msg> = {
  low: msg('Every price must be greater than 0. The smallest is 0.000001 tDVPN.'),
  high: msg('A price cannot be more than 1,000,000,000 tDVPN.'),
  decimals: msg('A price can have at most 6 decimals.'),
};

/** The first thing wrong with these prices in words, or undefined when all can be used. */
export function pricesError(values: readonly (string | number)[]): string | undefined {
  for (const v of values) {
    const problem = priceProblem(v);
    if (problem) return t(TEXT[problem]);
  }
  return undefined;
}
