// Supported currencies for manual expense/settlement selection and symbol display.
// Receipt scanning can return any ISO 4217 3-letter code; the helpers below keep
// default dropdowns compact (group-used + core 5) while allowing full search and
// custom 3-letter ISO codes.
export const CORE_CURRENCY_CODES = ['TWD', 'USD', 'EUR', 'JPY', 'GBP'];

export const CURRENCIES = [
  { code: 'TWD', name: 'Taiwan Dollar', symbol: 'NT$' },
  { code: 'USD', name: 'US Dollar', symbol: '$' },
  { code: 'EUR', name: 'Euro', symbol: '€' },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥' },
  { code: 'GBP', name: 'British Pound', symbol: '£' },
  { code: 'HUF', name: 'Hungarian Forint', symbol: 'Ft' },
  { code: 'KRW', name: 'South Korean Won', symbol: '₩' },
  { code: 'CNY', name: 'Chinese Yuan', symbol: '¥' },
  { code: 'HKD', name: 'Hong Kong Dollar', symbol: 'HK$' },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$' },
  { code: 'THB', name: 'Thai Baht', symbol: '฿' },
  { code: 'VND', name: 'Vietnamese Dong', symbol: '₫' },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$' },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'CA$' },
  { code: 'CHF', name: 'Swiss Franc', symbol: 'CHF' },
  { code: 'CZK', name: 'Czech Koruna', symbol: 'Kč' },
  { code: 'PLN', name: 'Polish Zloty', symbol: 'zł' },
  { code: 'SEK', name: 'Swedish Krona', symbol: 'kr' },
  { code: 'NOK', name: 'Norwegian Krone', symbol: 'kr' },
  { code: 'DKK', name: 'Danish Krone', symbol: 'kr' },
  { code: 'ISK', name: 'Icelandic Króna', symbol: 'kr' },
  { code: 'RON', name: 'Romanian Leu', symbol: 'lei' },
  { code: 'BGN', name: 'Bulgarian Lev', symbol: 'лв' },
  { code: 'TRY', name: 'Turkish Lira', symbol: '₺' },
  { code: 'NZD', name: 'New Zealand Dollar', symbol: 'NZ$' },
  { code: 'MYR', name: 'Malaysian Ringgit', symbol: 'RM' },
  { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp' },
  { code: 'PHP', name: 'Philippine Peso', symbol: '₱' },
  { code: 'INR', name: 'Indian Rupee', symbol: '₹' },
  { code: 'AED', name: 'UAE Dirham', symbol: 'AED' },
  { code: 'MXN', name: 'Mexican Peso', symbol: 'MX$' },
  { code: 'BRL', name: 'Brazilian Real', symbol: 'R$' },
  { code: 'ZAR', name: 'South African Rand', symbol: 'R' }
];

const CURRENCY_MAP = CURRENCIES.reduce((acc, currency) => {
  acc[currency.code] = currency;
  return acc;
}, {});

const formatOption = (code, shortLabel = false) => {
  const normalized = String(code).trim().toUpperCase();
  const entry = CURRENCY_MAP[normalized];
  if (!entry) {
    return { value: normalized, label: normalized };
  }
  return {
    value: entry.code,
    label: shortLabel ? entry.code : `${entry.code} - ${entry.name}`
  };
};

export const getCurrencySymbol = (code, { twdSymbol = 'NT$' } = {}) => {
  if (!code) return '';
  const normalized = String(code).trim().toUpperCase();
  if (normalized === 'TWD') return twdSymbol;
  return CURRENCY_MAP[normalized]?.symbol || normalized;
};

export const formatCurrencyTriggerLabel = (code) => {
  if (!code) return 'TWD';
  const normalized = String(code).trim().toUpperCase();
  if (normalized === 'TWD') return 'TWD';
  const symbol = CURRENCY_MAP[normalized]?.symbol;
  if (!symbol || symbol === normalized) return normalized;
  return `${symbol} ${normalized}`;
};

/**
 * Build compact (primary) and full currency option lists.
 * Primary list pins currencies already used in this group (and the currently selected
 * currency) ahead of the 5 core currencies, keeping the initial menu short.
 */
export const getGroupedCurrencyOptions = ({
  currentCurrency = null,
  groupCurrencies = [],
  includeNoneOption = false,
  noneLabel = 'Keep original currencies (No conversion)',
  shortLabel = false
} = {}) => {
  const pinnedCodes = [];
  const addUnique = (code) => {
    if (!code) return;
    const normalized = String(code).trim().toUpperCase();
    if (normalized && !pinnedCodes.includes(normalized)) {
      pinnedCodes.push(normalized);
    }
  };

  // Pin group-used currencies first so trip currencies (e.g. HUF) sit right at the top
  (groupCurrencies || []).forEach(addUnique);
  if (currentCurrency) addUnique(currentCurrency);
  CORE_CURRENCY_CODES.forEach(addUnique);

  const primaryOptions = pinnedCodes.map((code) => formatOption(code, shortLabel));
  if (includeNoneOption) {
    primaryOptions.unshift({ value: '', label: noneLabel });
  }

  const pinnedSet = new Set(pinnedCodes);
  const moreOptions = CURRENCIES
    .filter((c) => !pinnedSet.has(c.code))
    .map((c) => formatOption(c.code, shortLabel));

  return {
    primaryOptions,
    moreOptions,
    allOptions: [...primaryOptions, ...moreOptions]
  };
};

export const getCurrencyOptions = (currentCurrency, { shortLabel = false, groupCurrencies = [] } = {}) => {
  return getGroupedCurrencyOptions({ currentCurrency, groupCurrencies, shortLabel }).allOptions;
};

export const buildCustomCurrencyOption = (searchTerm, existingOptions = []) => {
  const normalized = String(searchTerm || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) return null;
  const alreadyExists = existingOptions.some((opt) => {
    const value = typeof opt === 'object' ? opt.value : opt;
    return String(value).toUpperCase() === normalized;
  });
  if (alreadyExists) return null;
  return { value: normalized, label: `Use "${normalized}"` };
};
