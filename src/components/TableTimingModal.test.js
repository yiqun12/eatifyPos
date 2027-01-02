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

test.each([
  [BILLING_RULES.RULE_5, 4.50, 1, 0.08],
  [BILLING_RULES.RULE_5, 4.50, 3, 0.23],
  [BILLING_RULES.RULE_5, 6.30, 1, 0.11],
  [BILLING_RULES.RULE_5, 10.50, 1, 0.18],
  [BILLING_RULES.RULE_5, 4.49, 1, 0.07],
  [BILLING_RULES.RULE_5, 4.51, 1, 0.08],
  [BILLING_RULES.RULE_6, 19.99, 1, 10],
  [BILLING_RULES.RULE_6, 29.99, 40, 15],
  [BILLING_RULES.RULE_6, 29.99, 41, 29.99],
  [BILLING_RULES.RULE_1, 6.02, 61, 7.53],
  [BILLING_RULES.RULE_2, 9.99, 30, 5],
  [BILLING_RULES.RULE_3, 9.99, 61, 14.99],
  [BILLING_RULES.RULE_4, 4.50, 61, 4.58],
  [BILLING_RULES.CUSTOM_RULE, 6.02, 16, 3.01],
  [BILLING_RULES.CUSTOM_RULE, 6.03, 61, 7.04],
])('%s at $%s/hour for %i min rounds the whole fee once to $%s', (rule, rate, minutes, expected) => {
  expect(calculatePriceForBillingRule(minutes, rate, rule, customTimerConfig(timer))).toBe(expected);
});
