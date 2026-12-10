import { computeEqualSplits, computeWeightedSplits } from './splitUtils';

describe('splitUtils', () => {
  test('computeEqualSplits divides evenly and assigns rounding remainder to last included member', () => {
    const initial = [
      { userId: 'u1', included: true, amount: 0 },
      { userId: 'u2', included: true, amount: 0 },
      { userId: 'u3', included: true, amount: 0 },
    ];
    const result = computeEqualSplits(initial, 100);
    expect(result.map(s => s.amount)).toEqual([33.33, 33.33, 33.34]);
    expect(result.reduce((s, x) => s + x.amount, 0)).toBeCloseTo(100, 2);
  });

  test('computeEqualSplits sets excluded members to 0', () => {
    const initial = [
      { userId: 'u1', included: true, amount: 0 },
      { userId: 'u2', included: false, amount: 50 },
      { userId: 'u3', included: true, amount: 0 },
    ];
    const result = computeEqualSplits(initial, 100);
    expect(result.map(s => s.amount)).toEqual([50, 0, 50]);
  });

  test('computeWeightedSplits keeps sum exact to totalAmount for uneven totals', () => {
    const splits = [
      { userId: 'u1', amount: 0 },
      { userId: 'u2', amount: 0 },
      { userId: 'u3', amount: 0 },
    ];
    const weights = [
      { userId: 'u1', weight: 1 },
      { userId: 'u2', weight: 1 },
      { userId: 'u3', weight: 1 },
    ];
    const result = computeWeightedSplits(splits, weights, 100);
    expect(result.map(s => s.amount)).toEqual([33.33, 33.33, 33.34]);
    expect(result.reduce((s, x) => s + x.amount, 0)).toBeCloseTo(100, 2);
  });

  test('computeWeightedSplits handles all-zero weights safely', () => {
    const splits = [{ userId: 'u1', amount: 50 }, { userId: 'u2', amount: 50 }];
    const weights = [{ userId: 'u1', weight: 0 }, { userId: 'u2', weight: 0 }];
    const result = computeWeightedSplits(splits, weights, 100);
    expect(result.map(s => s.amount)).toEqual([0, 0]);
  });
});
