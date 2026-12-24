import React, { useState, useEffect } from 'react';
import api from '../services/api';
import { decimalsFor } from '../utils/itemizedSplit';

const extractDateKey = (dateStr) => {
  if (typeof dateStr === 'string') {
    const match = dateStr.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  return new Date().toISOString().slice(0, 10);
};

const formatConvertedAmount = (amount, targetCurrency) => {
  const decimals = decimalsFor(targetCurrency);
  const scale = 10 ** decimals;
  const rounded = Math.round(amount * scale) / scale;
  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
};

const ExchangeRateField = ({
  sourceCurrency,
  targetCurrency,
  date,
  amount,
  override,
  onOverrideChange
}) => {
  const [autoRate, setAutoRate] = useState(null);
  const [rateDate, setRateDate] = useState('');
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState('');
  const [inputValue, setInputValue] = useState('');

  const from = (sourceCurrency || '').toUpperCase();
  const to = (targetCurrency || '').toUpperCase();
  const dateKey = extractDateKey(date);
  const needsConversion = Boolean(from && to && from !== to);

  const activeOverride =
    override &&
    String(override.targetCurrency || '').toUpperCase() === to &&
    Number(override.rate) > 0
      ? override
      : null;

  useEffect(() => {
    if (!needsConversion) {
      setAutoRate(null);
      setRateDate('');
      setFetchError('');
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setFetchError('');

    api
      .get('/api/exchange-rates', {
        params: { from, to, date: dateKey }
      })
      .then((res) => {
        if (cancelled) return;
        const rate = Number(res.data?.rate);
        if (Number.isFinite(rate) && rate > 0) {
          setAutoRate(rate);
          setRateDate(res.data?.date || dateKey);
        } else {
          setAutoRate(null);
          setFetchError('Daily rate unavailable — enter a custom rate');
        }
      })
      .catch(() => {
        if (cancelled) return;
        setAutoRate(null);
        setFetchError('Could not load daily rate — enter a custom rate');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [needsConversion, from, to, dateKey]);

  // Keep input text synced when switching override/autoRate externally
  useEffect(() => {
    if (activeOverride) {
      setInputValue(String(activeOverride.rate));
    } else if (autoRate !== null) {
      setInputValue(String(autoRate));
    } else {
      setInputValue('');
    }
  }, [activeOverride, autoRate]);

  if (!needsConversion) return null;

  const handleInputChange = (e) => {
    const val = e.target.value;
    setInputValue(val);

    if (val.trim() === '') {
      onOverrideChange(null);
      return;
    }

    const parsed = parseFloat(val);
    if (Number.isFinite(parsed) && parsed > 0) {
      if (autoRate !== null && Math.abs(parsed - autoRate) < 1e-12) {
        onOverrideChange(null);
      } else {
        onOverrideChange({ rate: parsed, targetCurrency: to });
      }
    }
  };

  const handleReset = () => {
    onOverrideChange(null);
    if (autoRate !== null) {
      setInputValue(String(autoRate));
    }
  };

  const effectiveRate = activeOverride ? Number(activeOverride.rate) : autoRate;
  const numericAmount = parseFloat(amount);
  const convertedPreview =
    Number.isFinite(numericAmount) && numericAmount > 0 && Number.isFinite(effectiveRate) && effectiveRate > 0
      ? numericAmount * effectiveRate
      : null;

  return (
    <div className="form-group exchange-rate-box">
      <div className="exchange-rate-header">
        <label htmlFor="exchange-rate-input">
          Exchange Rate ({from} → {to})
        </label>
        {activeOverride ? (
          <span className="exchange-rate-badge custom">Custom rate</span>
        ) : (
          <span className="exchange-rate-badge auto">
            {loading ? 'Loading rate...' : (rateDate ? `${rateDate} rate` : 'Daily rate')}
          </span>
        )}
      </div>

      <div className="exchange-rate-row">
        <span className="exchange-rate-prefix">1 {from} =</span>
        <input
          id="exchange-rate-input"
          type="number"
          step="any"
          min="0"
          value={inputValue}
          onChange={handleInputChange}
          placeholder={loading ? 'Loading...' : 'Enter rate'}
          className="exchange-rate-input"
          aria-label={`Exchange rate from ${from} to ${to}`}
        />
        <span className="exchange-rate-suffix">{to}</span>
        {activeOverride && (
          <button
            type="button"
            className="exchange-rate-reset"
            onClick={handleReset}
          >
            Reset
          </button>
        )}
      </div>

      {convertedPreview !== null && (
        <div className="exchange-rate-preview">
          ≈ {to} {formatConvertedAmount(convertedPreview, to)}
        </div>
      )}

      {fetchError && !activeOverride && (
        <div className="exchange-rate-error">{fetchError}</div>
      )}
    </div>
  );
};

export default ExchangeRateField;
