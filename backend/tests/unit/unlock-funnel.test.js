'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { shapeFunnel } = require(path.join(__dirname, '../../layers/shared/nodejs/unlock-funnel.js'));

test('shapeFunnel: weekly rates and a total; no free trips → null rate', () => {
  const r = shapeFunnel([
    { week: '2026-12-28', free_trips: 8, unlocked: 2, paid_trips: 1 },
    { week: '2026-12-21', free_trips: 0, unlocked: 0, paid_trips: 3 },
  ]);
  assert.deepEqual(r.weeks.map((w) => w.unlockRate), [25, null]);
  assert.deepEqual(r.total, { freeTrips: 8, unlocked: 2, paidTrips: 4, unlockRate: 25 });
  assert.deepEqual(shapeFunnel([]).total, { freeTrips: 0, unlocked: 0, paidTrips: 0, unlockRate: null });
});
