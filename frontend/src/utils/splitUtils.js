const roundCents = (value) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * Distribute totalAmount equally across included splits, rounding each share to
 * 2 decimal places and assigning any rounding remainder to the last included
 * member so the sum always matches totalAmount.
 */
export const computeEqualSplits = (splits, totalAmount) => {
  const total = roundCents(totalAmount);
  const includedIndices = [];
  splits.forEach((split, idx) => {
    if (split.included) includedIndices.push(idx);
  });

  if (includedIndices.length === 0) {
    return splits.map(split => ({ ...split, amount: 0 }));
  }

  const baseShare = Math.floor((total * 100) / includedIndices.length) / 100;
  let assigned = 0;
  const lastIdx = includedIndices[includedIndices.length - 1];

  return splits.map((split, idx) => {
    if (!split.included) return { ...split, amount: 0 };
    if (idx === lastIdx) {
      return { ...split, amount: roundCents(total - assigned) };
    }
    assigned = roundCents(assigned + baseShare);
    return { ...split, amount: baseShare };
  });
};

/**
 * Distribute totalAmount proportionally by weights, rounding each share to
 * 2 decimal places and assigning any rounding remainder to the last positive-weight
 * member so the sum always matches totalAmount.
 */
export const computeWeightedSplits = (splits, weights, totalAmount) => {
  const total = roundCents(totalAmount);
  const weightMap = new Map(weights.map(w => [w.userId, Math.max(0, Number(w.weight) || 0)]));
  const totalWeight = splits.reduce((sum, s) => sum + (weightMap.get(s.userId) || 0), 0);

  if (totalWeight <= 0) {
    return splits.map(split => ({ ...split, amount: 0, weight: 0, included: false }));
  }

  let lastPositiveIdx = -1;
  splits.forEach((split, idx) => {
    if ((weightMap.get(split.userId) || 0) > 0) lastPositiveIdx = idx;
  });

  let assigned = 0;
  return splits.map((split, idx) => {
    const w = weightMap.get(split.userId) || 0;
    if (w <= 0) return { ...split, amount: 0, weight: 0, included: false };
    if (idx === lastPositiveIdx) {
      return { ...split, amount: roundCents(total - assigned), weight: w, included: true };
    }
    const share = roundCents((total * w) / totalWeight);
    assigned = roundCents(assigned + share);
    return { ...split, amount: share, weight: w, included: true };
  });
};

const CANDIDATE_MIN_SHARES = [1, 0.5, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];

/**
 * Reconstruct per-member weights when loading an existing expense for editing.
 * Uses persisted split.weight values when they are present and consistent with
 * saved amounts; otherwise infers clean 0.5-step weights from saved amounts so
 * legacy expenses (saved before weight persistence) still display accurate shares.
 */
export const inferWeightsFromSplits = (members, existingSplits, totalAmount, splitType = 'weight') => {
  const memberIds = (members || []).map(m => (typeof m === 'string' ? m : (m.user || m.userId)));
  const splitByUser = new Map();
  (existingSplits || []).forEach(split => {
    const uid = split.userId || split.user;
    if (uid) splitByUser.set(uid, split);
  });

  const savedAmountOf = (userId) => Math.max(0, Number(splitByUser.get(userId)?.amount) || 0);
  const positiveAmounts = memberIds.map(savedAmountOf).filter(a => a > 0);

  if (splitType !== 'weight') {
    if (positiveAmounts.length === 0) {
      return memberIds.map(userId => ({ userId, weight: 1 }));
    }
    return memberIds.map(userId => ({
      userId,
      weight: savedAmountOf(userId) > 0 ? 1 : 0
    }));
  }

  if (positiveAmounts.length === 0) {
    return memberIds.map(userId => ({ userId, weight: 1 }));
  }

  const effectiveTotal = Number(totalAmount) > 0
    ? Number(totalAmount)
    : positiveAmounts.reduce((sum, a) => sum + a, 0);
  const dummySplits = memberIds.map(userId => ({ userId, amount: 0 }));

  const measureError = (candidateWeights) => {
    const simulated = computeWeightedSplits(dummySplits, candidateWeights, effectiveTotal);
    let maxErr = 0;
    let sumErr = 0;
    simulated.forEach(sim => {
      const err = Math.abs(sim.amount - savedAmountOf(sim.userId));
      if (err > maxErr) maxErr = err;
      sumErr += err;
    });
    return { maxErr, sumErr };
  };

  // 1. Trust saved weights if every positive split has an explicit weight and they reproduce the amounts
  const allPositiveHaveWeight = memberIds.every(userId => {
    const amt = savedAmountOf(userId);
    if (amt <= 0) return true;
    const rawWeight = splitByUser.get(userId)?.weight;
    return rawWeight !== undefined && rawWeight !== null && Number(rawWeight) > 0;
  });

  if (allPositiveHaveWeight) {
    const savedWeights = memberIds.map(userId => {
      const amt = savedAmountOf(userId);
      if (amt <= 0) return { userId, weight: 0 };
      return { userId, weight: Number(splitByUser.get(userId).weight) };
    });
    if (measureError(savedWeights).maxErr <= 0.02) {
      return savedWeights;
    }
  }

  // 2. Legacy expenses without persisted/accurate weights: infer clean 0.5-step weights from saved amounts
  const minPositive = Math.min(...positiveAmounts);
  let bestLooseCandidate = null;
  let bestLooseErr = Infinity;

  for (const minShare of CANDIDATE_MIN_SHARES) {
    const unit = minPositive / minShare;
    const candidateWeights = memberIds.map(userId => {
      const amt = savedAmountOf(userId);
      if (amt <= 0) return { userId, weight: 0 };
      const snapped = Math.max(0.5, Math.round((amt / unit) * 2) / 2);
      return { userId, weight: snapped };
    });

    const { maxErr, sumErr } = measureError(candidateWeights);
    if (maxErr <= 0.015) {
      return candidateWeights;
    }
    if (maxErr <= 0.05 && sumErr < bestLooseErr) {
      bestLooseErr = sumErr;
      bestLooseCandidate = candidateWeights;
    }
  }

  if (bestLooseCandidate) {
    return bestLooseCandidate;
  }

  // 3. Fallback: exact proportional ratios normalized to smallest positive share
  return memberIds.map(userId => {
    const amt = savedAmountOf(userId);
    return {
      userId,
      weight: amt > 0 ? Math.max(0.01, Math.round((amt / minPositive) * 100) / 100) : 0
    };
  });
};
