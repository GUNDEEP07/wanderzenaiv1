import { hoursNote, minutesOf, fetchGoogleIdeas, _clearGoogleIdeas } from './googlePlaces';

test('minutesOf reads 12- and 24-hour times', () => {
  expect(minutesOf('5:45 AM - 9:30 AM')).toBe(345);
  expect(minutesOf('9:00 AM – 10:00 PM')).toBe(540);
  expect(minutesOf('12:30 PM')).toBe(750);
  expect(minutesOf('12:00 AM')).toBe(0);
  expect(minutesOf('17:30')).toBe(1050);
  expect(minutesOf('soon')).toBeNull();
});

test('hoursNote: warns when the plan starts before Google opening hours (live Hoi An, Dec 27)', () => {
  expect(hoursNote('9:00 AM – 10:00 PM', '5:45 AM - 9:30 AM')).toMatch(/^Opens 9:00 AM per Google/);
  expect(hoursNote('9:00 AM – 10:00 PM', '3:30 PM - 6:30 PM')).toBeNull();
  expect(hoursNote('Open 24 hours', '5:45 AM')).toBeNull();
  expect(hoursNote('Closed', '10:00 AM')).toMatch(/closed that day/);
  expect(hoursNote(null, '10:00 AM')).toBeNull();
  expect(hoursNote('9:00 AM – 5:00 PM', '')).toBeNull();
});

test('must-see ideas ask Google for food that fits the food rules (diet param), and cache per rules', async () => {
  _clearGoogleIdeas();
  const calls = [];
  global.fetch = jest.fn(async (url) => { calls.push(String(url)); return { ok: true, json: async () => ({ ideas: [] }) }; });
  await fetchGoogleIdeas({ name: 'Hanoi', country: 'Vietnam' }, ['halal', 'no_beef']);
  await fetchGoogleIdeas({ name: 'Hanoi', country: 'Vietnam' });
  expect(new URL(calls[0], 'https://x').searchParams.get('diet')).toBe('halal,no_beef');
  expect(new URL(calls[1], 'https://x').searchParams.get('diet')).toBeNull();
  delete global.fetch;
});
