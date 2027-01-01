import { BILLING_RULES, calculatePriceForBillingRule, customTimerConfig, clearBillingRule } from './TableTimingModal';

const timer = {
  customFirstBlockDuration: '60',
  customInitialSegmentMinutes: '15',
  customSubsequentSegmentMinutes: '10'
};

test.each([[1, 1.5], [15, 1.5], [16, 3], [60, 6], [61, 7]])(
  'a stored custom timer bills %i minutes correctly', (minutes, expected) => {
    expect(calculatePriceForBillingRule(minutes, 6, BILLING_RULES.CUSTOM_RULE, customTimerConfig(timer))).toBe(expected);
  }
);

test.each([undefined, null, true, false, [1], ' ', 0, -1, '2.5', 'bad'].map(x => [x]))('uses the default only for the invalid custom segment %p', value => {
  expect(customTimerConfig({ ...timer, customInitialSegmentMinutes: value })).toEqual({
    firstBlockDuration: 60, initialSegmentMinutes: 15, subsequentSegmentMinutes: 10
  });
});

test('ending one timed item clears only its own settings', () => {
  const keys = ['billingRule', 'customFirstBlock', 'customInitialSegment', 'customSubsequentSegment'];
  for (const key of keys) {
    localStorage.setItem('shop-a-' + key, '15');
    localStorage.setItem('shop-b-' + key, '30');
  }
  clearBillingRule('shop-a');
  for (const key of keys) {
    expect(localStorage.getItem('shop-a-' + key)).toBeNull();
    expect(localStorage.getItem('shop-b-' + key)).toBe('30');
  }
});
