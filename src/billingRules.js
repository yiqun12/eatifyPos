export const BILLING_RULES = {
  RULE_1: 'first_hour_block_then_15min',      // 首小时(不足按1小时), 后续15分钟计费
  RULE_2: 'first_half_hour_block_then_15min', // 首半小时(不足按半小时), 半到1小时(按1小时), 后续15分钟计费
  RULE_3: 'first_hour_block_then_30min',      // 首小时(不足按1小时), 后续30分钟计费
  RULE_4: 'first_hour_block_then_minute',     // 首小时(不足按1小时), 后续分钟计费
  RULE_5: 'exact_minute',                     // 按分钟计费
  RULE_6: 'first_40min_30min_or_hour_then_10min', // 不足40分钟按30分钟，超过40分钟不足1小时按1小时，1小时后每10分钟
  CUSTOM_RULE: 'custom_rule',                 // 新增自定义规则
};

// Exportable utility function for price calculation
export function customTimerConfig(timer) {
  // Fall back per field to the same defaults used when opening a new table.
  const segment = value => {
    const n = typeof value === 'string' ? Number(value) : value;
    return Number.isSafeInteger(n) && n > 0 ? n : 15;
  };
  return {
    firstBlockDuration: Number(timer?.customFirstBlockDuration) === 30 ? 30 : 60,
    initialSegmentMinutes: segment(timer?.customInitialSegmentMinutes),
    subsequentSegmentMinutes: segment(timer?.customSubsequentSegmentMinutes)
  };
}

export function clearBillingRule(prefix) {
  for (const suffix of ["billingRule", "customFirstBlock", "customInitialSegment", "customSubsequentSegment"]) {
    localStorage.removeItem(prefix + "-" + suffix);
  }
}

export const calculatePriceForBillingRule = (totalMinutes, hourlyRate, ruleId, customRuleConfig) => {
    let price = 0;
    const minsElapsed = Math.max(0, totalMinutes); // Ensure minutes are not negative
    const rate = Math.max(0, hourlyRate); // Ensure rate is not negative

    if (rate === 0) return 0.00; // No charge if rate is zero

    switch (ruleId) {
        case BILLING_RULES.RULE_1:
            if (minsElapsed <= 60) price = rate;
            else price = rate + Math.ceil((minsElapsed - 60) / 15) * (rate / 4);
            break;
        case BILLING_RULES.RULE_2:
            if (minsElapsed <= 30) price = rate / 2;
            else if (minsElapsed <= 60) price = rate;
            else price = rate + Math.ceil((minsElapsed - 60) / 15) * (rate / 4);
            break;
        case BILLING_RULES.RULE_3:
            if (minsElapsed <= 60) price = rate;
            else price = rate + Math.ceil((minsElapsed - 60) / 30) * (rate / 2);
            break;
        case BILLING_RULES.RULE_4:
            if (minsElapsed <= 60) price = rate;
            else price = rate + (minsElapsed - 60) * (rate / 60);
            break;
        case BILLING_RULES.RULE_5:
            price = minsElapsed * (rate / 60);
            break;
        case BILLING_RULES.RULE_6:
            // 开台计费规则：
            // - 不足40分钟按30分钟算
            // - 超过40分钟不足1小时按1小时算
            // - 1小时之后每10分钟算一次
            if (minsElapsed <= 0) {
                price = 0;
            } else if (minsElapsed <= 40) {
                // 不足40分钟按30分钟算
                price = (30 / 60) * rate;
            } else if (minsElapsed <= 60) {
                // 超过40分钟不足1小时按1小时算
                price = rate;
            } else {
                // 1小时之后每10分钟算一次
                price = rate + Math.ceil((minsElapsed - 60) / 10) * (rate / 6);
            }
            break;
        case BILLING_RULES.CUSTOM_RULE:
            if (!customRuleConfig) {
                console.error("[calculatePriceForBillingRule] Custom rule selected but no config provided.");
                return 0.00; // Or handle error appropriately, returning 0 for safety
            }
            const firstBlock = parseInt(customRuleConfig.firstBlockDuration);
            const initialSegment = parseInt(customRuleConfig.initialSegmentMinutes);
            const subsequentSegment = parseInt(customRuleConfig.subsequentSegmentMinutes);

            if (isNaN(firstBlock) || !(firstBlock === 30 || firstBlock === 60) ||
                isNaN(initialSegment) || initialSegment <= 0 ||
                isNaN(subsequentSegment) || subsequentSegment <= 0) {
              console.error("[calculatePriceForBillingRule] Invalid custom rule parameters:", customRuleConfig);
              return 0.00; // Return 0 if params are invalid
            }

            const priceForFirstBlock = (firstBlock / 60) * rate;

            if (minsElapsed <= 0) {
              price = 0;
            } else if (minsElapsed <= firstBlock) {
              const billedUnitsInFirst = Math.ceil(minsElapsed / initialSegment);
              let billedMinutesForPrice = billedUnitsInFirst * initialSegment;
              if (billedMinutesForPrice >= firstBlock) {
                  price = priceForFirstBlock;
              } else {
                  price = (billedMinutesForPrice / 60) * rate;
              }
            } else { // minsElapsed > firstBlock
              price = priceForFirstBlock;
              const remainingMinutes = minsElapsed - firstBlock;
              const additionalUnits = Math.ceil(remainingMinutes / subsequentSegment);
              price += additionalUnits * (subsequentSegment / 60) * rate;
            }
            break;
        default:
            console.warn(`[calculatePriceForBillingRule] Unknown billing rule ID: ${ruleId}. Defaulting to exact minute calculation.`);
            price = minsElapsed * (rate / 60); // Fallback to exact minute for unknown rules
    }
    return Math.max(price, 0.00); // Ensure price is not negative, can be 0 if duration is 0
};
