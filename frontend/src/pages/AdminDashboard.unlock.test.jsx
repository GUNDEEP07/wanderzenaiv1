import { render, screen, within } from '@testing-library/react';
import { UnlockFunnel } from './AdminDashboard';

jest.mock('../context/AuthContext', () => ({ useAuth: () => ({ currentUser: null, getIdToken: async () => '' }) }));

const s = { secTitle: {}, kpi: {}, kpiNum: {}, kpiLabel: {}, table: {}, th: {}, td: {} };

test('shows totals, the unlock rate and a row per week (Dec 30)', () => {
  render(<UnlockFunnel s={s} data={{ weeksBack: 12, total: { freeTrips: 8, unlocked: 2, paidTrips: 4, unlockRate: 25 }, weeks: [
    { week: '2026-12-28', freeTrips: 8, unlocked: 2, paidTrips: 1, unlockRate: 25 },
    { week: '2026-12-21', freeTrips: 0, unlocked: 0, paidTrips: 3, unlockRate: null },
  ] }} />);
  const section = screen.getByRole('region', { name: /Free Day 1 → unlock · last 12 weeks/ });
  expect(within(section).getAllByText('Unlock rate')[0].previousSibling).toHaveTextContent('25%');
  const rows = within(section).getAllByRole('row');
  expect(rows).toHaveLength(3);
  expect(rows[2]).toHaveTextContent('2026-12-2100—3'); // week, free, unlocked, no rate, paid
});

test('no trips yet says so', () => {
  render(<UnlockFunnel s={s} data={{ weeksBack: 12, total: {}, weeks: [] }} />);
  expect(screen.getByText('No delivered trips in this period yet.')).toBeInTheDocument();
});
