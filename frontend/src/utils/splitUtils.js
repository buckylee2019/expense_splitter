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
    return splits.map(split => ({ ...split, amount: 0 }));
  }

  let lastPositiveIdx = -1;
  splits.forEach((split, idx) => {
    if ((weightMap.get(split.userId) || 0) > 0) lastPositiveIdx = idx;
  });

  let assigned = 0;
  return splits.map((split, idx) => {
    const w = weightMap.get(split.userId) || 0;
    if (w <= 0) return { ...split, amount: 0 };
    if (idx === lastPositiveIdx) {
      return { ...split, amount: roundCents(total - assigned) };
    }
    const share = roundCents((total * w) / totalWeight);
    assigned = roundCents(assigned + share);
    return { ...split, amount: share };
  });
};
