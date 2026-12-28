import { travelerTypeOf, formForApi, stopsOf } from './PlanTrip';
import { resumeStep } from '../utils/planSteps';

jest.mock('../context/AuthContext', () => ({ useAuth: () => ({}) }));
jest.mock('../api/itinerary', () => ({}));
jest.mock('../components/plantrip/StepRoute', () => ({ __esModule: true, default: () => null, routeKey: () => '' }));
jest.mock('../components/plantrip/StepBasics', () => () => null);
jest.mock('react-router-dom', () => ({ useNavigate: () => jest.fn(), useLocation: () => ({}) }));

test('traveller type comes from who is travelling (no separate question)', () => {
  expect(travelerTypeOf({ adults: 1, kids: [] })).toBe('Solo');
  expect(travelerTypeOf({ adults: 2, kids: [] })).toBe('Couple');
  expect(travelerTypeOf({ adults: 2, kids: [6] })).toBe('Family');
  expect(travelerTypeOf({ adults: 4 })).toBe('Group of friends');
});

test('dates are dropped when not fixed', () => {
  const f = formForApi({ datesFlexible: true, travelDate: '2026-12-25', travelDateEnd: '2026-12-29', tripPrefs: { adults: 2 } });
  expect([f.travelDate, f.travelDateEnd, f.travelerType]).toEqual(['', '', 'Couple']);
  expect(formForApi({ travelDate: '2026-12-25', tripPrefs: {} }).travelDate).toBe('2026-12-25');
});

test('stops carry their trip days; a town visited twice keeps its first visit', () => {
  const form = { destinations: [{ name: 'Vietnam' }], route: { bases: [
    { name: 'Hanoi', days: 2, lat: 21, lng: 105 }, { name: 'Sapa', days: 3 }, { name: 'Hanoi', days: 1 },
  ] } };
  expect(stopsOf(form).map(s => [s.name, s.fromDay, s.toDay, s.country])).toEqual([['Hanoi', 1, 2, 'Vietnam'], ['Sapa', 3, 5, 'Vietnam']]);
});

test('old saved plans resume at the matching new step', () => {
  expect([0, 1, 2, 3, 4, 5].map(n => resumeStep({}, n))).toEqual([0, 0, 1, 3, 2, 4]);
  expect(resumeStep({ planVersion: 3 }, 2)).toBe(2);
  expect(resumeStep({ planVersion: 3 }, 9)).toBe(4);
});

describe('preferFirst / formForApi (Home and Explore hand-off)', () => {
  const { preferFirst, formForApi } = require('./PlanTrip');
  test('moves the picked route first and leaves the rest in order', () => {
    const o = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(preferFirst(o, 'c').map(x => x.id)).toEqual(['c', 'a', 'b']);
    expect(preferFirst(o, 'zzz')).toBe(o);
    expect(preferFirst(o, null)).toBe(o);
  });
  test('the hint never reaches the API', () => {
    expect(formForApi({ preferRouteId: 'vn-north-slow', tripPrefs: {} })).not.toHaveProperty('preferRouteId');
  });
});

test('safeStep never opens a step whose earlier answers are missing (Dec 27 live bug)', () => {
  const { safeStep } = require('../utils/planSteps');
  const basics = { destinations: [{ name: 'Thailand' }], budget: '3000' };
  const routed = { ...basics, route: { bases: [{ name: 'Krabi', days: 4 }] } };
  // A dashboard pick: country + days, no budget, no route — must start at Trip basics.
  expect(safeStep({ destinations: [{ name: 'Thailand' }], budget: '' }, 4)).toBe(0);
  expect(safeStep({ destinations: [], budget: '3000' }, 2)).toBe(0);
  expect(safeStep(basics, 4)).toBe(1);   // no route yet → Your route
  expect(safeStep(routed, 4)).toBe(4);   // everything there → where they were
  expect(safeStep(routed, 9)).toBe(4);
  expect(safeStep({}, 0)).toBe(0);
});

test('stopsOf: one stop per town for must-sees, every visit for stays (UAT Dec 29)', () => {
  const form = { destinations: [{ name: 'Laos', country: 'Laos' }], route: { bases: [
    { name: 'Vientiane', country: 'Laos', days: 2 }, { name: 'Vang Vieng', country: 'Laos', days: 3 }, { name: 'Vientiane', country: 'Laos', days: 2 },
  ] } };
  expect(stopsOf(form).map(s => s.name)).toEqual(['Vientiane', 'Vang Vieng']);
  expect(stopsOf(form, { visits: true }).map(s => [s.name, s.fromDay, s.toDay])).toEqual([['Vientiane', 1, 2], ['Vang Vieng', 3, 5], ['Vientiane', 6, 7]]);
});
