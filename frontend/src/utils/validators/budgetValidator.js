/**
 * Budget validation utilities
 * Validates budget values and detects suspicious inputs (likely typos or errors)
 */

// US$200 (Dec 31 2026, Gundeep): $500 refused real budget trips (a ₹25,000 Nepal week); the planner's
// "tight" warning now flags low budgets instead of refusing them.
const MIN_BUDGET = 200;
const MAX_BUDGET = 50000;

// The limits are in US dollars; other currencies scale by a rough rate so ₹60,000 (about US$700)
// isn't refused as "over 50000" (UAT Dec 29 2026). Rough on purpose: it only catches typos.
const PER_USD = { USD: 1, EUR: 0.95, GBP: 0.8, AUD: 1.55, CAD: 1.4, SGD: 1.35, INR: 85, JPY: 150 };
const roundNice = (n) => {
  const p = 10 ** Math.max(0, String(Math.round(n)).length - 2);
  return Math.round(n / p) * p;
};
/** { min, max } for a currency code; unknown codes use the US-dollar limits. */
export const budgetLimits = (currency = 'USD') => {
  const k = PER_USD[String(currency || '').toUpperCase()] || 1;
  return { min: roundNice(MIN_BUDGET * k), max: roundNice(MAX_BUDGET * k) };
};
const fmt = (n, currency) => `${String(currency || 'USD').toUpperCase()} ${n.toLocaleString('en')}`;

/**
 * Validates if a budget value is within acceptable range
 * @param {number} budget - The budget value to validate
 * @returns {Object} Validation result with shape { valid: boolean, error: string | null }
 */
export const validateBudget = (budget, currency = 'USD') => {
  const { min, max } = budgetLimits(currency);
  // Check if budget is a number
  if (typeof budget !== 'number' || isNaN(budget)) {
    return {
      valid: false,
      error: 'Budget must be a valid number'
    };
  }

  // Check if budget is greater than zero
  if (budget <= 0) {
    return {
      valid: false,
      error: 'Budget must be more than 0'
    };
  }

  // Check if budget is within valid range
  if (budget < min) {
    return {
      valid: false,
      error: `Budget must be at least ${fmt(min, currency)}`
    };
  }

  if (budget > max) {
    return {
      valid: false,
      error: `Budget can be at most ${fmt(max, currency)}`
    };
  }

  return {
    valid: true,
    error: null
  };
};

/**
 * Checks if a budget value is suspiciously low (likely a typo)
 * A suspiciously low budget is less than $100
 * @param {number} budget - The budget value to check
 * @returns {boolean} True if budget appears to be a typo
 */
export const isBudgetSuspiciouslyLow = (budget) => {
  return typeof budget === 'number' && !isNaN(budget) && budget > 0 && budget < 100;
};

/**
 * Checks if a budget value is suspiciously high (likely an error)
 * A suspiciously high budget is greater than $100,000
 * @param {number} budget - The budget value to check
 * @returns {boolean} True if budget appears to be an error
 */
export const isBudgetSuspiciouslyHigh = (budget) => {
  return typeof budget === 'number' && !isNaN(budget) && budget > 100000;
};
