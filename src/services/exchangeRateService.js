const { db } = require('../config/firestore');
const { decimalsFor } = require('../utils/itemizedSplit');

const COLLECTION = 'exchange_rates';
const ISO_CURRENCY_RE = /^[A-Z]{3}$/;
const FETCH_TIMEOUT_MS = 6000;
const TODAY_MEMORY_TTL_MS = 60 * 60 * 1000; // 1 hour for today's rate table

// In-memory cache: dateKey -> { date, base: 'USD', rates, source, fetchedAt, cachedAt }
const memoryCache = new Map();
const inFlightFetches = new Map();

let customFetcher = null;

const setFetcher = (fn) => {
  customFetcher = fn;
};

const clearCache = () => {
  memoryCache.clear();
  inFlightFetches.clear();
};

const normalizeCurrencyCode = (code) => {
  if (code === undefined || code === null || code === '') return null;
  const normalized = String(code).trim().toUpperCase();
  if (!ISO_CURRENCY_RE.test(normalized)) {
    throw new Error(`Invalid currency code: ${code}`);
  }
  return normalized;
};

const normalizeExchangeRateOverride = (override) => {
  if (override === undefined || override === null) return null;
  if (typeof override !== 'object') {
    throw new Error('exchangeRateOverride must be an object or null');
  }
  const rate = Number(override.rate);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error('Exchange rate must be a positive number');
  }
  const targetCurrency = normalizeCurrencyCode(override.targetCurrency);
  if (!targetCurrency) {
    throw new Error('exchangeRateOverride requires a valid targetCurrency');
  }
  return { rate, targetCurrency };
};

const todayUtcKey = () => new Date().toISOString().slice(0, 10);

/**
 * Convert an ISO timestamp, datetime-local string, or Date into a YYYY-MM-DD key.
 * Preserves the calendar date prefix when a date string already starts with YYYY-MM-DD
 * so local dates do not shift across timezones. Clamps future dates to today (UTC).
 */
const toDateKey = (dateInput) => {
  const today = todayUtcKey();
  if (!dateInput) return today;

  let key = null;
  if (typeof dateInput === 'string') {
    const match = dateInput.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) {
      key = match[1];
    }
  }
  if (!key) {
    const parsed = new Date(dateInput);
    if (!Number.isNaN(parsed.getTime())) {
      key = parsed.toISOString().slice(0, 10);
    }
  }
  if (!key) return today;
  return key > today ? today : key;
};

const fetchJsonWithTimeout = async (url) => {
  const fetchImpl = customFetcher || global.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('Global fetch is unavailable');
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeout = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : null;
  try {
    const res = await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
    if (!res || !res.ok) {
      throw new Error(`HTTP ${res ? res.status : 'unknown'} from ${url}`);
    }
    return await res.json();
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};

const normalizeRatesMap = (rawRates) => {
  const rates = { USD: 1 };
  if (!rawRates || typeof rawRates !== 'object') return rates;
  for (const [k, v] of Object.entries(rawRates)) {
    const code = String(k).trim().toUpperCase();
    const num = Number(v);
    if (ISO_CURRENCY_RE.test(code) && Number.isFinite(num) && num > 0) {
      rates[code] = num;
    }
  }
  rates.USD = 1;
  return rates;
};

/**
 * Fetch a USD-based daily rate table for a specific YYYY-MM-DD date from free public APIs.
 * Supports TWD, HUF, and 200+ currencies with historical dates via fawazahmed0/currency-api.
 */
const fetchDailyRateTableFromExternal = async (dateKey) => {
  const today = todayUtcKey();
  const isToday = dateKey >= today;

  const candidates = [];
  if (!isToday) {
    candidates.push(
      {
        url: `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${dateKey}/v1/currencies/usd.json`,
        source: 'fawazahmed0-cdn',
        parse: (data) => ({ date: data.date || dateKey, rates: normalizeRatesMap(data.usd) })
      },
      {
        url: `https://${dateKey}.currency-api.pages.dev/v1/currencies/usd.json`,
        source: 'fawazahmed0-pages',
        parse: (data) => ({ date: data.date || dateKey, rates: normalizeRatesMap(data.usd) })
      }
    );
  }

  candidates.push(
    {
      url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
      source: 'fawazahmed0-latest',
      parse: (data) => ({ date: data.date || dateKey, rates: normalizeRatesMap(data.usd) })
    },
    {
      url: 'https://latest.currency-api.pages.dev/v1/currencies/usd.json',
      source: 'fawazahmed0-pages-latest',
      parse: (data) => ({ date: data.date || dateKey, rates: normalizeRatesMap(data.usd) })
    },
    {
      url: 'https://open.er-api.com/v6/latest/USD',
      source: 'open-er-api',
      parse: (data) => ({ date: dateKey, rates: normalizeRatesMap(data.rates) })
    }
  );

  let lastError = null;
  for (const candidate of candidates) {
    try {
      const data = await fetchJsonWithTimeout(candidate.url);
      const parsed = candidate.parse(data);
      if (Object.keys(parsed.rates).length > 10) {
        return {
          date: dateKey,
          effectiveDate: parsed.date || dateKey,
          base: 'USD',
          rates: parsed.rates,
          source: candidate.source,
          fetchedAt: new Date().toISOString()
        };
      }
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error(`Failed to fetch exchange rates for ${dateKey}`);
};

const getDailyRateTable = async (dateInput) => {
  const dateKey = toDateKey(dateInput);
  const today = todayUtcKey();

  const cached = memoryCache.get(dateKey);
  if (cached) {
    const expired = dateKey >= today && (Date.now() - cached.cachedAt > TODAY_MEMORY_TTL_MS);
    if (!expired) {
      return cached;
    }
  }

  if (inFlightFetches.has(dateKey)) {
    return inFlightFetches.get(dateKey);
  }

  const promise = (async () => {
    // 1. Check Firestore cache
    try {
      if (db && typeof db.collection === 'function') {
        const doc = await db.collection(COLLECTION).doc(dateKey).get();
        if (doc && doc.exists) {
          const data = doc.data();
          if (data && data.rates && Object.keys(data.rates).length > 1) {
            const entry = { ...data, date: dateKey, cachedAt: Date.now() };
            memoryCache.set(dateKey, entry);
            return entry;
          }
        }
      }
    } catch (err) {
      console.warn(`Firestore exchange rate cache read failed for ${dateKey}:`, err.message);
    }

    // 2. Fetch from external API
    const fetched = await fetchDailyRateTableFromExternal(dateKey);
    const entry = { ...fetched, cachedAt: Date.now() };
    memoryCache.set(dateKey, entry);

    // 3. Persist to Firestore cache (best effort; do not fail request on cache write error)
    try {
      if (db && typeof db.collection === 'function') {
        const { cachedAt, ...toStore } = entry;
        await db.collection(COLLECTION).doc(dateKey).set(toStore);
      }
    } catch (err) {
      console.warn(`Firestore exchange rate cache write failed for ${dateKey}:`, err.message);
    }

    return entry;
  })();

  inFlightFetches.set(dateKey, promise);
  try {
    return await promise;
  } finally {
    inFlightFetches.delete(dateKey);
  }
};

const getExchangeRate = async (fromCurrency, toCurrency, dateInput) => {
  const from = normalizeCurrencyCode(fromCurrency) || 'TWD';
  const to = normalizeCurrencyCode(toCurrency);
  const dateKey = toDateKey(dateInput);

  if (!to) {
    throw new Error('Target currency is required');
  }
  if (from === to) {
    return { from, to, rate: 1, date: dateKey, source: 'identity' };
  }

  const table = await getDailyRateTable(dateKey);
  const fromPerUsd = table.rates[from];
  const toPerUsd = table.rates[to];
  if (!fromPerUsd || !toPerUsd) {
    throw new Error(`Exchange rate unavailable for ${from} -> ${to} on ${dateKey}`);
  }

  const rawRate = toPerUsd / fromPerUsd;
  const rate = Number(rawRate.toPrecision(8));
  return {
    from,
    to,
    rate,
    date: table.effectiveDate || dateKey,
    source: table.source
  };
};

const roundCurrency = (value, currency) => {
  const decimals = decimalsFor(currency);
  const scale = 10 ** decimals;
  return Math.round(Number(value) * scale) / scale;
};

// Largest-remainder scaling so converted splits/payers always add up exactly to convertedTotal
const scaleAmountsToTotal = (amounts, rate, targetCurrency, targetTotalOverride = null) => {
  const decimals = decimalsFor(targetCurrency);
  const scale = 10 ** decimals;
  const rawValues = amounts.map((amt) => (Number(amt) || 0) * rate * scale);
  const rawTotal = rawValues.reduce((sum, v) => sum + v, 0);
  const totalMinor = targetTotalOverride !== null
    ? Math.round(Number(targetTotalOverride) * scale)
    : Math.round(rawTotal);

  if (amounts.length === 0) return [];

  const floors = rawValues.map((v) => Math.floor(v + 1e-9));
  let leftover = totalMinor - floors.reduce((sum, u) => sum + u, 0);

  if (leftover > 0) {
    rawValues
      .map((v, index) => ({ index, frac: v - floors[index] }))
      .sort((a, b) => b.frac - a.frac || a.index - b.index)
      .forEach(({ index }) => {
        if (leftover > 0) {
          floors[index] += 1;
          leftover -= 1;
        }
      });
  } else if (leftover < 0) {
    rawValues
      .map((v, index) => ({ index, frac: v - floors[index] }))
      .sort((a, b) => a.frac - b.frac || a.index - b.index)
      .forEach(({ index }) => {
        if (leftover < 0) {
          floors[index] -= 1;
          leftover += 1;
        }
      });
  }

  return floors.map((u) => u / scale);
};

/**
 * Convert an expense into `targetCurrency` using either its manual exchangeRateOverride
 * (if matching targetCurrency) or the cached daily exchange rate for expense.date.
 * Returns null when no conversion is needed (no targetCurrency or already in targetCurrency).
 */
const convertExpense = async (expense, targetCurrency) => {
  const target = normalizeCurrencyCode(targetCurrency);
  if (!target) return null;

  const sourceCurrency = (expense.currency || 'TWD').toUpperCase();
  if (sourceCurrency === target) return null;

  const dateKey = toDateKey(expense.date || expense.createdAt);
  let rate;
  let rateDate = dateKey;
  let isCustom = false;

  const override = expense.exchangeRateOverride;
  if (
    override &&
    String(override.targetCurrency || '').toUpperCase() === target &&
    Number.isFinite(Number(override.rate)) &&
    Number(override.rate) > 0
  ) {
    rate = Number(override.rate);
    isCustom = true;
  } else {
    const fetched = await getExchangeRate(sourceCurrency, target, dateKey);
    rate = fetched.rate;
    rateDate = fetched.date;
  }

  const originalAmount = Number(expense.amount) || 0;
  const convertedAmount = roundCurrency(originalAmount * rate, target);

  const splits = Array.isArray(expense.splits) ? expense.splits : [];
  const scaledSplits = scaleAmountsToTotal(
    splits.map((s) => Number(s.amount) || 0),
    rate,
    target,
    convertedAmount
  );
  const convertedSplits = splits.map((split, idx) => ({
    ...split,
    amount: scaledSplits[idx]
  }));

  let convertedPaidBy = expense.paidBy;
  if (expense.isMultiplePayers && Array.isArray(expense.paidBy)) {
    const scaledPayers = scaleAmountsToTotal(
      expense.paidBy.map((p) => Number(p.amount) || 0),
      rate,
      target,
      convertedAmount
    );
    convertedPaidBy = expense.paidBy.map((payer, idx) => ({
      ...payer,
      amount: scaledPayers[idx]
    }));
  }

  return {
    targetCurrency: target,
    rate,
    date: rateDate,
    isCustom,
    amount: convertedAmount,
    paidBy: convertedPaidBy,
    splits: convertedSplits
  };
};

/**
 * Convert a settlement into `targetCurrency` using the daily rate on its settledAt date.
 * Returns null when no conversion is needed.
 */
const convertSettlement = async (settlement, targetCurrency) => {
  const target = normalizeCurrencyCode(targetCurrency);
  if (!target) return null;

  const sourceCurrency = (settlement.currency || 'TWD').toUpperCase();
  if (sourceCurrency === target) return null;

  const dateKey = toDateKey(settlement.settledAt || settlement.createdAt);
  const fetched = await getExchangeRate(sourceCurrency, target, dateKey);
  const convertedAmount = roundCurrency((Number(settlement.amount) || 0) * fetched.rate, target);

  return {
    targetCurrency: target,
    rate: fetched.rate,
    date: fetched.date,
    amount: convertedAmount
  };
};

/**
 * Safely convert an expense for display or balance aggregation.
 * If external FX lookup fails (e.g., offline), logs a warning and returns null
 * so callers fall back cleanly to the expense's original currency.
 */
const safeConvertExpense = async (expense, targetCurrency) => {
  try {
    return await convertExpense(expense, targetCurrency);
  } catch (err) {
    console.warn(`Failed to convert expense ${expense?.id || ''} to ${targetCurrency}:`, err.message);
    return null;
  }
};

const safeConvertSettlement = async (settlement, targetCurrency) => {
  try {
    return await convertSettlement(settlement, targetCurrency);
  } catch (err) {
    console.warn(`Failed to convert settlement ${settlement?.id || ''} to ${targetCurrency}:`, err.message);
    return null;
  }
};

module.exports = {
  normalizeCurrencyCode,
  normalizeExchangeRateOverride,
  toDateKey,
  getDailyRateTable,
  getExchangeRate,
  roundCurrency,
  scaleAmountsToTotal,
  convertExpense,
  convertSettlement,
  safeConvertExpense,
  safeConvertSettlement,
  setFetcher,
  clearCache
};
