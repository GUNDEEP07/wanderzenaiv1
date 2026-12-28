import { formatMinutes, fastestMin, legText, overLimit, limitText, legKey, legsOf, longestLeg, weatherEmoji, fetchLegTimes, _cache } from './googleTravel';

test('minutes, fastest mode and the leg line', () => {
  expect(formatMinutes(230)).toBe('3 h 50');
  expect(formatMinutes(120)).toBe('2 h');
  expect(formatMinutes(5)).toBe('5 min');
  expect(formatMinutes(null)).toBe('');
  expect(fastestMin({ driveMin: 230, transitMin: 200 })).toBe(200);
  expect(fastestMin({ driveMin: null, transitMin: null })).toBeNull();
  expect(legText({ driveMin: 230, transitMin: 260 })).toBe('3 h 50 by car · 4 h 20 by public transport');
  expect(legText({ driveMin: 230, transitMin: null })).toBe('3 h 50 by car');
  expect(legText(undefined)).toBe('');
});

test('over the traveller limit uses the fastest way; "long" has no limit', () => {
  expect(overLimit({ driveMin: 240, transitMin: 200 }, 'short')).toBe(true);
  expect(overLimit({ driveMin: 240, transitMin: 200 }, 'medium')).toBe(false);
  expect(overLimit({ driveMin: 1000 }, 'long')).toBe(false);
  expect(limitText('short')).toBe('2.5 h');
  expect(limitText('long')).toBe('');
});

test('legs, keys and the longest leg of a route', () => {
  const a = { name: 'Hoi An', country: 'Vietnam', lat: 15.88, lng: 108.33 };
  const b = { name: 'Hue', country: 'Vietnam' };
  const c = { name: 'Phong Nha', country: 'Vietnam' };
  expect(legsOf([a, b, c])).toEqual([[a, b], [b, c]]);
  expect(legKey(a, b)).toBe('15.880,108.330|hue, vietnam');
  const times = { [legKey(a, b)]: { driveMin: 230, transitMin: 260 }, [legKey(b, c)]: { driveMin: 250, transitMin: null } };
  // Longest by the fastest way: Hue → Phong Nha (250) beats Hoi An → Hue (230).
  expect(longestLeg([a, b, c], times)).toEqual({ leg: { driveMin: 250, transitMin: null }, from: b, to: c });
  // A leg without an answer yet → no Google line for the card (the estimate stays).
  expect(longestLeg([a, b, c], { [legKey(a, b)]: times[legKey(a, b)] })).toBeNull();
  expect(longestLeg([a], {})).toBeNull();
});

test('weather emoji from Google condition types', () => {
  expect(weatherEmoji('CLEAR')).toBe('☀️');
  expect(weatherEmoji('HEAVY_RAIN')).toBe('🌧️');
  expect(weatherEmoji('THUNDERSTORM')).toBe('⛈️');
  expect(weatherEmoji('PARTLY_CLOUDY')).toBe('⛅');
  expect(weatherEmoji('')).toBe('🌤️');
});

test('fetchLegTimes without an API URL (tests, preview builds) asks nobody', async () => {
  _cache.clear();
  const fetchImpl = jest.fn();
  expect(await fetchLegTimes([[{ name: 'A' }, { name: 'B' }]], { fetchImpl })).toEqual({});
  expect(fetchImpl).not.toHaveBeenCalled();
});

test('usableLeg: no Google times for flights, ferries or answers over twice the estimate (live, Dec 28)', () => {
  const { usableLeg } = require('./googleTravel');
  const ok = { driveMin: 167, transitMin: 246 };
  expect(usableLeg({ transferIn: { mode: 'car', hours: 3.5 } }, ok)).toBe(ok);
  expect(usableLeg({ transferIn: { mode: 'flight', hours: 2.5 } }, { driveMin: 699, transitMin: 885 })).toBeNull();
  expect(usableLeg({ transferIn: { mode: 'car', hours: 3, note: 'Car + short ferry' } }, { driveMin: null, transitMin: 409 })).toBeNull();
  expect(usableLeg({ transferIn: { mode: 'train', hours: 2 } }, { driveMin: 300 })).toBeNull();
  expect(usableLeg({}, ok)).toBe(ok);
  // A route with a flight leg keeps its own estimate on the card.
  const hanoi = { name: 'Hanoi' }; const hoiAn = { name: 'Hoi An', transferIn: { mode: 'flight', hours: 2.5 } };
  expect(longestLeg([hanoi, hoiAn], { [legKey(hanoi, hoiAn)]: { driveMin: 699, transitMin: 885 } })).toBeNull();
});

test('usableLeg: a train leg with only a car time falls back to the estimate (Japan, UAT Dec 29)', () => {
  const { usableLeg } = require('./googleTravel');
  expect(usableLeg({ transferIn: { mode: 'train', hours: 2.75, note: 'Shinkansen via Odawara' } }, { driveMin: 295, transitMin: null })).toBeNull();
  const both = { driveMin: 295, transitMin: 160 };
  expect(usableLeg({ transferIn: { mode: 'train', hours: 2.75 } }, both)).toBe(both);
  const car = { driveMin: 101, transitMin: null };
  expect(usableLeg({ transferIn: { mode: 'car', hours: 2 } }, car)).toBe(car);
});
