import { computeEqualSplits, computeWeightedSplits, inferWeightsFromSplits } from './splitUtils';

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

  test('computeWeightedSplits keeps sum exact to totalAmount and persists weights', () => {
    const splits = [
      { userId: 'u1', amount: 0 },
      { userId: 'u2', amount: 0 },
      { userId: 'u3', amount: 0 },
    ];
    const weights = [
      { userId: 'u1', weight: 1 },
      { userId: 'u2', weight: 0 },
      { userId: 'u3', weight: 2 },
    ];
    const result = computeWeightedSplits(splits, weights, 100);
    expect(result.map(s => s.amount)).toEqual([33.33, 0, 66.67]);
    expect(result.map(s => s.weight)).toEqual([1, 0, 2]);
    expect(result.map(s => s.included)).toEqual([true, false, true]);
    expect(result.reduce((s, x) => s + x.amount, 0)).toBeCloseTo(100, 2);
  });

  test('computeWeightedSplits handles all-zero weights safely', () => {
    const splits = [{ userId: 'u1', amount: 50 }, { userId: 'u2', amount: 50 }];
    const weights = [{ userId: 'u1', weight: 0 }, { userId: 'u2', weight: 0 }];
    const result = computeWeightedSplits(splits, weights, 100);
    expect(result.map(s => s.amount)).toEqual([0, 0]);
    expect(result.map(s => s.weight)).toEqual([0, 0]);
    expect(result.map(s => s.included)).toEqual([false, false]);
  });

  test('inferWeightsFromSplits recovers 1 / 0 / 2 shares from legacy weighted expense without saved weights', () => {
    const members = [
      { user: 'emily' },
      { user: 'huang' },
      { user: 'renqing' },
      { user: 'm4' },
      { user: 'm5' },
      { user: 'm6' },
      { user: 'm7' },
      { user: 'm8' },
      { user: 'm9' },
    ];
    // huang omitted because amount was 0; others have no saved weight (or stale weight: 1)
    const existingSplits = [
      { userId: 'emily', amount: 101.7, weight: 1 },
      { userId: 'renqing', amount: 203.4, weight: 1 },
      { userId: 'm4', amount: 101.7 },
      { userId: 'm5', amount: 101.7 },
      { userId: 'm6', amount: 101.7 },
      { userId: 'm7', amount: 101.7 },
      { userId: 'm8', amount: 101.7 },
      { userId: 'm9', amount: 101.7 },
    ];
    const inferred = inferWeightsFromSplits(members, existingSplits, 915.3, 'weight');
    expect(inferred).toEqual([
      { userId: 'emily', weight: 1 },
      { userId: 'huang', weight: 0 },
      { userId: 'renqing', weight: 2 },
      { userId: 'm4', weight: 1 },
      { userId: 'm5', weight: 1 },
      { userId: 'm6', weight: 1 },
      { userId: 'm7', weight: 1 },
      { userId: 'm8', weight: 1 },
      { userId: 'm9', weight: 1 },
    ]);
  });

  test('inferWeightsFromSplits trusts saved weights when consistent with amounts', () => {
    const members = [{ user: 'u1' }, { user: 'u2' }, { user: 'u3' }];
    const existingSplits = [
      { userId: 'u1', amount: 50, weight: 2 },
      { userId: 'u3', amount: 50, weight: 2 },
    ];
    const inferred = inferWeightsFromSplits(members, existingSplits, 100, 'weight');
    expect(inferred).toEqual([
      { userId: 'u1', weight: 2 },
      { userId: 'u2', weight: 0 },
      { userId: 'u3', weight: 2 },
    ]);
  });

  test('inferWeightsFromSplits recovers half-share ratios like 1.5 : 2', () => {
    const members = [{ user: 'u1' }, { user: 'u2' }];
    const existingSplits = [
      { userId: 'u1', amount: 42.86 },
      { userId: 'u2', amount: 57.14 },
    ];
    const inferred = inferWeightsFromSplits(members, existingSplits, 100, 'weight');
    expect(inferred).toEqual([
      { userId: 'u1', weight: 1.5 },
      { userId: 'u2', weight: 2 },
    ]);
  });

  test('inferWeightsFromSplits sets excluded members to 0 for non-weight split types', () => {
    const members = [{ user: 'u1' }, { user: 'u2' }, { user: 'u3' }];
    const existingSplits = [
      { userId: 'u1', amount: 50 },
      { userId: 'u3', amount: 50 },
    ];
    const inferred = inferWeightsFromSplits(members, existingSplits, 100, 'equal');
    expect(inferred).toEqual([
      { userId: 'u1', weight: 1 },
      { userId: 'u2', weight: 0 },
      { userId: 'u3', weight: 1 },
    ]);
  });
});
