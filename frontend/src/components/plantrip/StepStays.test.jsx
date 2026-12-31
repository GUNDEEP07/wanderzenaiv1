import { render, screen, fireEvent, within } from '@testing-library/react';
import StepStays, { stayPlan, stayLinks, flightsUrl, flightLinks } from './StepStays';
import { fetchDestinationInsights } from '../../api/destinationInsights';
import { _clearStopInsights } from '../../api/stopInsights';

jest.mock('../../api/destinationInsights', () => ({ fetchDestinationInsights: jest.fn() }));

const STOPS = [
  { name: 'Da Nang', country: 'Vietnam', fromDay: 1, toDay: 2, stayType: 'beachside guesthouse on My Khe' },
  { name: 'Hoi An', country: 'Vietnam', fromDay: 3, toDay: 5, stayType: 'garden homestay' },
];

test('nights per stop follow the route (no night on the last day)', () => {
  const plan = stayPlan(STOPS, '2026-12-25', 5);
  expect(plan.map(p => [p.name, p.nights, p.checkin, p.checkout])).toEqual([
    ['Da Nang', 2, '2026-12-25', '2026-12-27'],
    ['Hoi An', 2, '2026-12-27', '2026-12-29'],
  ]);
  expect(stayPlan(STOPS, '', 5)[0].checkin).toBe('');
});

test('booking links carry the town, dates and group', () => {
  const [dn] = stayPlan(STOPS, '2026-12-25', 5);
  const { airbnb, booking } = stayLinks(dn, 2);
  const a = new URL(airbnb), b = new URL(booking);
  expect(decodeURIComponent(a.pathname)).toBe('/s/Da Nang, Vietnam/homes');
  expect(a.searchParams.get('checkin')).toBe('2026-12-25');
  expect(a.searchParams.get('checkout')).toBe('2026-12-27');
  expect(b.searchParams.get('ss')).toBe('Da Nang, Vietnam');
  expect(b.searchParams.get('group_adults')).toBe('2');
});

test('flights: one round trip when the trip starts and ends in one place, else there + home (Google Flights wording, live Dec 31)', () => {
  const q = (u) => new URL(u).searchParams.get('q');
  const two = flightLinks({ from: 'Sydney', firstStop: STOPS[0], lastStop: STOPS[1], startDate: '2026-12-25', endDate: '2026-12-29' });
  expect(two.map((l) => [l.label, q(l.url)])).toEqual([
    ['Flight there', 'One way flights to Da Nang, Vietnam from Sydney on 2026-12-25'],
    ['Flight home', 'One way flights to Sydney from Hoi An, Vietnam on 2026-12-29'],
  ]);
  expect(q(flightsUrl({ from: '', firstStop: STOPS[0], lastStop: STOPS[0] }))).toBe('Flights to Da Nang, Vietnam');
  expect(q(flightsUrl({ from: 'Sydney', firstStop: STOPS[0], lastStop: STOPS[0], startDate: '2026-12-25', endDate: '2026-12-29' })))
    .toBe('Flights to Da Nang, Vietnam from Sydney on 2026-12-25 through 2026-12-29');
  expect(q(flightLinks({ from: '', firstStop: STOPS[0], lastStop: STOPS[1], endDate: '2026-12-29' })[1].url)).toBe('One way flights from Hoi An, Vietnam on 2026-12-29');
});

test('flights use the route\'s checked airports over town names (Dec 31 2026: Sapa has no airport)', () => {
  const q = (u) => new URL(u).searchParams.get('q');
  const links = flightLinks({ from: 'Sydney', firstStop: STOPS[0], lastStop: STOPS[1], startDate: '2026-12-25', endDate: '2026-12-29', toAirport: 'DAD', homeAirport: 'HUI' });
  expect(links.map((l) => q(l.url))).toEqual(['One way flights to DAD from Sydney on 2026-12-25', 'One way flights to Sydney from HUI on 2026-12-29']);
  // same airport both ways → one round trip, even though the towns differ
  expect(q(flightsUrl({ from: 'Sydney', firstStop: STOPS[0], lastStop: STOPS[1], toAirport: 'DAD', homeAirport: 'DAD' }))).toBe('Flights to DAD from Sydney');
});

test('"already booked" hides the suggestions', () => {
  const onAlreadyBooked = jest.fn();
  const { rerender } = render(<StepStays stops={STOPS} startDate="2026-12-25" days={5} onOrigin={jest.fn()} onAlreadyBooked={onAlreadyBooked} />);
  expect(screen.getByRole('region', { name: 'Stay in Hoi An' })).toHaveTextContent('2 nights · 27–29 Dec');
  fireEvent.click(screen.getByLabelText("I've already booked flights and stays"));
  expect(onAlreadyBooked).toHaveBeenCalledWith(true);
  rerender(<StepStays stops={STOPS} startDate="2026-12-25" days={5} alreadyBooked onOrigin={jest.fn()} onAlreadyBooked={onAlreadyBooked} />);
  expect(screen.queryByRole('region', { name: 'Stay in Hoi An' })).toBeNull();
});

describe('estimated cost', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    _clearStopInsights();
    fetchDestinationInsights.mockImplementation(async (dest, styles, start, end, opts) => ({
      thingsToDo: [],
      estimates: dest.startsWith('Da Nang')
        ? { currency: 'AUD', stays: [{ style: 'homestay', label: 'Beach guesthouse', low: 60, high: 90 }, { style: 'boutique', label: 'Boutique hotel', low: 150, high: 210 }], flights: opts.from ? { cheapest: { low: 700, high: 900 }, direct: null, note: 'via Singapore' } : null }
        : { currency: 'AUD', stays: [{ style: 'homestay', label: 'Garden homestay', low: 50, high: 70 }], flights: null },
    }));
  });

  const renderIt = (props = {}) => render(<StepStays stops={STOPS} startDate="2026-12-25" endDate="2026-12-29" days={5} adults={2}
    origin="Sydney" onOrigin={jest.fn()} alreadyBooked={false} onAlreadyBooked={jest.fn()}
    currency="AUD" budget="3000" budgetScope="full-trip" onStayChoice={jest.fn()} onFlightChoice={jest.fn()} {...props} />);

  test('asks once per stop, home city only with the first stop, and adds flights + stays', async () => {
    renderIt();
    expect(await screen.findByText(/Adding up typical prices/)).toBeInTheDocument(); // no half total while loading
    await screen.findByText(/Flights · 2 ×/);
    const total = screen.getByRole('region', { name: 'Estimated trip cost' });
    expect(screen.queryByText(/Adding up typical prices/)).toBeNull();
    expect(fetchDestinationInsights).toHaveBeenCalledTimes(2);
    const calls = fetchDestinationInsights.mock.calls.map((c) => [c[0], c[4].from]);
    expect(calls).toEqual([['Da Nang, Vietnam', 'Sydney'], ['Hoi An, Vietnam', '']]);
    // flights 2 × 700–900; Da Nang 2 nights × 60–90; Hoi An 2 nights × 50–70 → A$1,620–2,120 (a range, no single number)
    expect(within(total).getByText('A$1,620–2,120 AUD')).toBeInTheDocument();
    expect(within(total).getByText('Leaves about A$880–1,380 of your A$3,000 budget for food and activities (about A$226 a day).')).toBeInTheDocument();
    expect(within(total).getByText(/not live prices/)).toBeInTheDocument();
    expect(screen.queryByText('Direct only')).toBeNull(); // no direct flights offered
  });

  test('picking a stay style reports it (the planner puts it on the route)', async () => {
    const onStayChoice = jest.fn();
    renderIt({ onStayChoice });
    const dn = screen.getByRole('region', { name: 'Stay in Da Nang' });
    fireEvent.click(await within(dn).findByRole('radio', { name: /Boutique hotel/ }));
    expect(onStayChoice).toHaveBeenCalledWith('Da Nang, Vietnam', expect.objectContaining({ style: 'boutique', label: 'Boutique hotel' }));
  });

  test('the style shown as chosen is recorded, so the review and the trip use it (walkthrough Dec 27)', async () => {
    const onStayChoice = jest.fn();
    renderIt({ onStayChoice, stayChoices: { 'Hoi An, Vietnam': 'homestay' } });
    await screen.findByText(/Flights · /);
    // Da Nang had no choice yet → its first (shown, priced) style is recorded; Hoi An's own pick is kept.
    expect(onStayChoice).toHaveBeenCalledWith('Da Nang, Vietnam', expect.objectContaining({ style: 'homestay', label: 'Beach guesthouse' }));
    expect(onStayChoice.mock.calls.filter((c) => c[0] === 'Hoi An, Vietnam')).toHaveLength(0);
  });

  test('already booked: no style is recorded for them', async () => {
    const onStayChoice = jest.fn();
    renderIt({ onStayChoice, alreadyBooked: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(onStayChoice).not.toHaveBeenCalled();
  });

  test('chosen style changes the total; over budget says so', async () => {
    renderIt({ stayChoices: { 'Da Nang, Vietnam': 'boutique' }, budget: '1500' });
    await screen.findByText(/Flights · /);
    const total = screen.getByRole('region', { name: 'Estimated trip cost' });
    expect(within(total).getByRole('alert')).toHaveTextContent('more than your A$1,500 budget, even at the low end');
  });

  test('a budget just above the range, with more than a night\'s stay a day left, has no warning', async () => {
    renderIt({ budget: '2300' });
    await screen.findByText(/Flights · /);
    // (2,300 − 1,870) / 5 = A$86 a day ≥ A$50 a night → no alert (tight is covered in tripCost.test.js)
    expect(within(screen.getByRole('region', { name: 'Estimated trip cost' })).queryByRole('alert')).toBeNull();
  });

  test('a budget inside the range may be over', async () => {
    renderIt({ budget: '2000' });
    await screen.findByText(/Flights · /);
    expect(within(screen.getByRole('region', { name: 'Estimated trip cost' })).getByRole('alert')).toHaveTextContent('could use all of your A$2,000 budget');
  });
});

test('flight times: tap when you land and when you fly home (also when already booked); tap again to clear', () => {
  const onFlightTimes = jest.fn();
  const { rerender } = render(<StepStays stops={STOPS} startDate="2026-12-25" days={5} onOrigin={jest.fn()} onAlreadyBooked={jest.fn()} flightTimes={null} onFlightTimes={onFlightTimes} />);
  const land = screen.getByRole('group', { name: 'You land' });
  fireEvent.click(within(land).getByRole('button', { name: /Late night/ }));
  expect(onFlightTimes).toHaveBeenLastCalledWith({ arrive: 'late' });
  rerender(<StepStays stops={STOPS} startDate="2026-12-25" days={5} alreadyBooked onOrigin={jest.fn()} onAlreadyBooked={jest.fn()} flightTimes={{ arrive: 'late' }} onFlightTimes={onFlightTimes} />);
  const land2 = screen.getByRole('group', { name: 'You land' });
  expect(within(land2).getByRole('button', { name: /Late night/ })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(within(land2).getByRole('button', { name: /Late night/ }));
  expect(onFlightTimes).toHaveBeenLastCalledWith({ arrive: null });
  fireEvent.click(within(screen.getByRole('group', { name: 'Your flight home leaves' })).getByRole('button', { name: /Morning/ }));
  expect(onFlightTimes).toHaveBeenLastCalledWith({ arrive: 'late', depart: 'morning' });
});
