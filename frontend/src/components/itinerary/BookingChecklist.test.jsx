import { render, screen, fireEvent } from '@testing-library/react';
import BookingChecklist from './BookingChecklist';
import { bookingUrl, toursUrl, hasPartnerIds, stayPlaceName, cityPlaceName, staySearch } from '../../utils/partnerLinks';

const itinerary = {
  route: { bases: [
    { name: 'Hanoi', country: 'Vietnam', days: 2 },
    { name: 'Sapa', country: 'Vietnam', days: 3 },
    { name: 'Hanoi', country: 'Vietnam', days: 1 },
    { name: 'Hoi An', country: 'Vietnam', days: 3 },
  ] },
  stays: [{ base: 'Sapa', type: 'family homestay in Ta Van' }],
  days: [],
};

beforeEach(() => localStorage.clear());

test('partner links: same search, tagged only with an id', () => {
  const plain = new URL(bookingUrl({ place: 'Sapa, Vietnam', checkin: '2026-12-03', checkout: '2026-12-06', adults: 2 }, ''));
  expect(plain.searchParams.get('ss')).toBe('Sapa, Vietnam');
  expect(plain.searchParams.get('checkin')).toBe('2026-12-03');
  expect(plain.searchParams.has('aid')).toBe(false);
  expect(new URL(bookingUrl({ place: 'Sapa' }, '123')).searchParams.get('aid')).toBe('123');
  expect(new URL(toursUrl({ place: 'Hoi An' }, 'GYG1')).searchParams.get('partner_id')).toBe('GYG1');
  expect(hasPartnerIds({ BOOKING_AID: '', GYG_PARTNER_ID: '' })).toBe(false);
  expect(hasPartnerIds({ BOOKING_AID: '1', GYG_PARTNER_ID: '' })).toBe(true);
});

test('checklist: one row per stay in route order, nights and dates, ticks remembered', () => {
  const { unmount } = render(<BookingChecklist tripId="t1" itinerary={itinerary} travelDate="2026-12-01" />);
  const rows = screen.getAllByRole('checkbox');
  expect(rows).toHaveLength(5); // Hanoi, Sapa, Hanoi, Hoi An, flights
  expect(screen.getByText('Sapa').parentElement).toHaveTextContent('3 nights');
  expect(screen.getByText(/Suggested: family homestay in Ta Van/)).toBeInTheDocument();
  expect(screen.getByText(/2026-12-03 → 2026-12-06/)).toBeInTheDocument();
  // last base: no night on the final day
  expect(screen.getAllByText('Hoi An')[0].parentElement).toHaveTextContent('2 nights');
  // no commission claimed without partner ids
  expect(screen.getByText(/We don’t earn anything from them/)).toBeInTheDocument();
  fireEvent.click(rows[1]);
  unmount();
  render(<BookingChecklist tripId="t1" itinerary={itinerary} travelDate="2026-12-01" />);
  expect(screen.getAllByRole('checkbox')[1]).toBeChecked();
  const stayLinks = screen.getAllByRole('link', { name: 'Stays' });
  expect(stayLinks[0].getAttribute('rel')).toMatch(/sponsored/);
});

test('bracketed stop names: stays search the area, flights the city', () => {
  expect(stayPlaceName('Kathmandu (Patan)')).toBe('Patan');
  expect(stayPlaceName('Krabi (Ao Nang)')).toBe('Ao Nang');
  expect(stayPlaceName('Hoi An')).toBe('Hoi An');
  expect(cityPlaceName('Kathmandu (Patan)')).toBe('Kathmandu');
  expect(staySearch({ name: 'Krabi (Ao Nang)', country: 'Thailand' })).toBe('Ao Nang, Thailand');
});

test('trip-page flights link has a home city and a return date', () => {
  render(<BookingChecklist tripId="t2" itinerary={itinerary} travelDate="2026-12-01" from="Sydney" />);
  const q = (name) => new URL(screen.getByRole('link', { name }).getAttribute('href')).searchParams.get('q');
  // 9 days from 1 Dec → home on 9 Dec; no airports on this route, so the towns (one way each)
  expect(q('Flight there')).toBe('One way flights to Hanoi, Vietnam from Sydney on 2026-12-01');
  expect(q('Flight home')).toBe('One way flights to Sydney from Hoi An, Vietnam on 2026-12-09');
  const stays = screen.getAllByRole('link', { name: 'Stays' }).map((a) => new URL(a.getAttribute('href')).searchParams.get('ss'));
  expect(stays[1]).toBe('Sapa, Vietnam');
});

test('flights: into the arrival airport and home from the last stop\'s airport, not the towns', () => {
  const withAirports = {
    ...itinerary,
    route: { ...itinerary.route, bases: itinerary.route.bases.map((b) => ({ ...b, airport: b.name === 'Hoi An' ? { code: 'DAD', name: 'Da Nang International Airport' } : { code: 'HAN', name: 'Noi Bai International Airport' } })) },
  };
  render(<BookingChecklist tripId="t9" itinerary={withAirports} travelDate="2026-12-01" from="Sydney" />);
  expect(screen.getByText('Flights', { selector: 'strong' }).parentElement).toHaveTextContent('into Noi Bai International Airport (HAN), home from Da Nang International Airport (DAD)');
  const q = (name) => new URL(screen.getByRole('link', { name }).href).searchParams.get('q');
  expect(q('Flight there')).toBe('One way flights to HAN from Sydney on 2026-12-01');
  expect(q('Flight home')).toBe('One way flights to Sydney from DAD on 2026-12-09');
});
