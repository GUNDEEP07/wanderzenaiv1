import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Settings from './Settings';

jest.mock('../context/AuthContext', () => ({
  useAuth: () => ({ currentUser: { uid: 'u1', email: 'me@example.com', metadata: {} }, getIdToken: async () => 'tok', logout: jest.fn() }),
}));
jest.mock('react-router-dom', () => ({ useNavigate: () => jest.fn() }));
jest.mock('../firebase', () => ({ auth: {}, FIREBASE_CONFIGURED: false }));
jest.mock('firebase/auth', () => ({}));
jest.mock('../hooks/usePricing', () => ({ usePricing: () => ({ plans: [], loading: false }), passTerm: () => '' }));

beforeEach(() => {
  localStorage.clear();
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ profile: { plan: 'free', name: 'G' }, pastTrips: [{}, {}, {}] }) }));
});

const openTab = (name) => fireEvent.click(screen.getByRole('button', { name }));

test('usage shows the real trip count, not a dash (walkthrough Dec 27)', async () => {
  render(<Settings />);
  openTab('Subscription');
  await waitFor(() => expect(screen.getByText('Total itineraries generated').nextSibling).toHaveTextContent('3'));
  expect(screen.getByText(/1 free trip a month: your route, Day 1 in full/)).toBeInTheDocument();
});

test('no dead notification switches; the currency choice is kept for the planner', async () => {
  render(<Settings />);
  openTab('Preferences');
  expect(screen.queryByText('Weekly inspiration')).toBeNull();
  expect(screen.getByText(/No newsletters/)).toBeInTheDocument();
  fireEvent.change(screen.getByDisplayValue('USD ($)'), { target: { value: 'AUD (A$)' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
  await waitFor(() => expect(localStorage.getItem('wz_currency')).toBe('AUD'));
});
