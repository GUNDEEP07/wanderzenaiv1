import { choiceFor, routeEnds, airportHours, airportName, hoursLabel, fetchStopAirport, sameChoice } from './airports';

const PID = 'ChIJaaaaaaaaaaaaaaaaaaaa';
const HOI_AN = { name: 'Hoi An', airport: { code: 'DAD', name: 'Da Nang International Airport', hours: 0.75 } };

test('choiceFor: our hint when Google confirmed it; only the placeId when the traveller took Google\'s', () => {
  const result = {
    best: { placeId: PID, name: 'Da Nang International Airport', fromHint: true, km: 22 },
    others: [{ placeId: 'ChIJbbbbbbbbbbbbbbbbbbbb', name: 'Chu Lai International Airport', fromHint: false, km: 70 }],
  };
  expect(choiceFor('arrive', HOI_AN, result)).toEqual({ placeId: PID, code: 'DAD', name: 'Da Nang International Airport', hours: 0.75, near: 'Hoi An' });
  // Google's name is never kept
  expect(choiceFor('arrive', HOI_AN, result, 'ChIJbbbbbbbbbbbbbbbbbbbb')).toEqual({ placeId: 'ChIJbbbbbbbbbbbbbbbbbbbb', code: null, name: null, hours: null, near: 'Hoi An', picked: true });
  // Google couldn't check: the bare hint
  expect(choiceFor('arrive', HOI_AN, null)).toEqual({ placeId: null, code: 'DAD', name: 'Da Nang International Airport', hours: 0.75, near: 'Hoi An' });
  expect(choiceFor('arrive', { name: 'Nowhere' }, { best: null, others: [] })).toBeNull();
});

test('routeEnds: a choice for a stop that is no longer first/last falls back to that stop\'s hint', () => {
  const route = {
    bases: [HOI_AN, { name: 'Hue', airport: { code: 'HUI', name: 'Phu Bai International Airport' } }],
    airports: { arrive: { placeId: PID, near: 'Hoi An' }, depart: { placeId: PID, near: 'Hoi An' } },
  };
  const { arrive, depart } = routeEnds(route);
  expect(arrive.placeId).toBe(PID);
  expect(depart).toEqual({ placeId: null, code: 'HUI', name: 'Phu Bai International Airport', hours: null, near: 'Hue' });
});

test('hours, names and labels', () => {
  expect(airportHours({ driveMin: 45, hours: 0.75 })).toBe(0.75);
  expect(airportHours({ driveMin: 600, hours: 2.5 })).toBe(2.5); // islands: trust our estimate
  expect(hoursLabel(0.75)).toBe('45 min');
  expect(hoursLabel(5.5)).toBe('5 h 30');
  expect(hoursLabel(null)).toBe('');
  expect(airportName({ name: 'Da Nang International Airport', code: 'DAD' })).toBe('Da Nang International Airport (DAD)');
  expect(airportName({ code: 'HUI' })).toBe('HUI');
  expect(airportName({ placeId: PID }, 'Live Name Airport')).toBe('Live Name Airport');
  expect(sameChoice({ a: 1 }, { a: 1 })).toBe(true);
});

test('no API URL (tests, preview builds) asks nobody', async () => {
  const fetchImpl = jest.fn();
  expect(await fetchStopAirport('arrive', HOI_AN, { fetchImpl })).toBeNull();
  expect(fetchImpl).not.toHaveBeenCalled();
});
