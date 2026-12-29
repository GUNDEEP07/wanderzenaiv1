import { render, screen } from '@testing-library/react';
import TrustStrip, { trustFacts } from './TrustStrip';
import * as gt from '../../api/googleTravel';

const route = { bases: [
  { name: 'Matera', country: 'Italy', days: 2 },
  { name: 'Polignano a Mare', country: 'Italy', days: 2, transferIn: { mode: 'car', hours: 1 } },
  { name: 'Lecce', country: 'Italy', days: 2, transferIn: { mode: 'car', hours: 1.5 } },
] };

afterEach(() => jest.restoreAllMocks());

test('places confirmed = ok + swapped; transfers from Google when usable', () => {
  const [a, b, c] = route.bases;
  const times = { [gt.legKey(a, b)]: { driveMin: 71, transitMin: 166 }, [gt.legKey(b, c)]: { driveMin: 59, transitMin: 115 } };
  const facts = trustFacts({ route, googleCheck: { checked: 30, ok: 26, swapped: [{}, {}], unverified: [{}, {}] } }, times);
  expect(facts.map((f) => f.text)).toEqual(['28 of 30 places confirmed on Google Maps', '2 swapped for better-rated spots', 'longest transfer 1 h 11']);
});

test('locked free trip: counts are numbers; no Google times → the route estimate, said as "about"', () => {
  const facts = trustFacts({ route, googleCheck: { checked: 24, ok: 9, swapped: 8, unverified: 7 } }, {});
  expect(facts.map((f) => f.text)).toEqual(['17 of 24 places confirmed on Google Maps', '8 swapped for better-rated spots', 'longest transfer about 1 h 30']);
});

test('one base, an old trip with no check, or nothing to say', () => {
  expect(trustFacts({ route: { bases: [{ name: 'Da Nang', days: 3 }] } }).map((f) => f.text)).toEqual(['one base, no packing up']);
  expect(trustFacts({ googleCheck: { checked: 2, ok: 2, swapped: [] } })).toEqual([]);
  expect(trustFacts(null)).toEqual([]);
});

test('renders a sentence-cased strip with the Google Maps credit', () => {
  jest.spyOn(gt, 'useLegTimes').mockReturnValue({});
  render(<TrustStrip itinerary={{ route: { bases: [{ name: 'Da Nang', days: 3 }] }, googleCheck: { checked: 12, ok: 11, swapped: [] } }} />);
  const strip = screen.getByLabelText('Checks on this plan');
  expect(strip).toHaveTextContent('✓11 of 12 places confirmed on Google Maps');
  expect(strip).toHaveTextContent('one base, no packing up');
  expect(strip).toHaveTextContent('Google Maps');
});

test('renders nothing without facts', () => {
  jest.spyOn(gt, 'useLegTimes').mockReturnValue({});
  const { container } = render(<TrustStrip itinerary={{}} />);
  expect(container).toBeEmptyDOMElement();
});
