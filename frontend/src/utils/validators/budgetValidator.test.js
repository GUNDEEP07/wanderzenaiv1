import { validateBudget, budgetLimits } from './budgetValidator';

test('limits scale by currency, so a rupee or yen budget is not refused (UAT Dec 29)', () => {
  expect(validateBudget(60000, 'INR').valid).toBe(true);
  expect(validateBudget(900000, 'JPY').valid).toBe(true);
  expect(validateBudget(60000, 'USD')).toEqual({ valid: false, error: 'Budget can be at most USD 50,000' });
  expect(validateBudget(300, 'AUD').error).toBe('Budget must be at least AUD 780');
  expect(budgetLimits('INR')).toEqual({ min: 43000, max: 4300000 });
  expect(budgetLimits('xyz')).toEqual({ min: 500, max: 50000 });
});
