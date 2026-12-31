import { render, screen, fireEvent } from '@testing-library/react';
import RouteAirports from './RouteAirports';
import * as api from '../../api/airports';

const PID = (n) => `ChIJ${'a'.repeat(20)}${n}`;
const route = {
  forKey: 'k',
  bases: [
    { name: 'Hoi An', days: 3, airport: { code: 'DAD', name: 'Da Nang International Airport', hours: 0.75 } },
    { name: 'Bandipur', days: 2, airport: { code: 'PKR', name: 'Pokhara International Airport', hours: 2.5 } },
  ],
};
const live = {
  arrive: { best: { placeId: PID(1), name: 'Da Nang International Airport', fromHint: true, km: 22, driveMin: 40 }, others: [{ placeId: PID(2), name: 'Chu Lai International Airport', fromHint: false, km: 71 }], hintFound: true },
  depart: { best: { placeId: PID(3), name: 'Some Airport', fromHint: false, km: 150, driveMin: 250 }, others: [], hintFound: false },
};

afterEach(() => jest.restoreAllMocks());

test('shows both airports checked on Google Maps, warns when the last stop is far, saves the choice', () => {
  jest.spyOn(api, 'useRouteAirports').mockReturnValue({ ...live, loading: false });
  const onChange = jest.fn();
  render(<RouteAirports route={route} onChange={onChange} />);
  expect(screen.getByText('Da Nang International Airport (DAD)')).toBeInTheDocument();
  expect(screen.getByText(/about 40 min to Hoi An/)).toBeInTheDocument();
  expect(screen.getAllByText(/Checked on Google Maps/)).toHaveLength(2);
  // our PKR hint wasn't confirmed: Google's airport, its live name, flagged, and far
  expect(screen.getByText('Some Airport')).toBeInTheDocument();
  expect(screen.getByText(/couldn’t confirm Pokhara International Airport \(PKR\)/)).toBeInTheDocument();
  expect(screen.getByText(/Bandipur is about 4 h 10 from the airport/)).toBeInTheDocument();
  // saved: our hint + placeId for the arrival; only the placeId for Google's airport
  expect(onChange).toHaveBeenCalledWith({ ...route, airports: {
    arrive: { placeId: PID(1), code: 'DAD', name: 'Da Nang International Airport', hours: 0.75, near: 'Hoi An' },
    depart: { placeId: PID(3), code: null, name: null, hours: null, near: 'Bandipur' },
  } });
});

test('the traveller can pick another airport nearby', () => {
  jest.spyOn(api, 'useRouteAirports').mockReturnValue({ ...live, loading: false });
  const onChange = jest.fn();
  render(<RouteAirports route={route} onChange={onChange} />);
  fireEvent.change(screen.getByLabelText('Airport to fly into'), { target: { value: PID(2) } });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
    airports: expect.objectContaining({ arrive: { placeId: PID(2), code: null, name: null, hours: null, near: 'Hoi An', picked: true } }),
  }));
});

test('while checking, and when Google is unavailable: our own airport, unchecked', () => {
  const spy = jest.spyOn(api, 'useRouteAirports').mockReturnValue({ arrive: null, depart: null, loading: true });
  const { rerender } = render(<RouteAirports route={route} onChange={() => {}} />);
  expect(screen.getAllByText(/checking airports near/)).toHaveLength(2);
  spy.mockReturnValue({ arrive: null, depart: null, loading: false });
  rerender(<RouteAirports route={{ ...route, airports: { arrive: { placeId: null, code: 'DAD', name: 'Da Nang International Airport', hours: 0.75, near: 'Hoi An' } } }} onChange={() => {}} />);
  expect(screen.getByText('Da Nang International Airport (DAD)')).toBeInTheDocument();
  expect(screen.getAllByText(/Couldn’t check it on Google Maps/).length).toBeGreaterThan(0);
});
