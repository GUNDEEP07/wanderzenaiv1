import { render, screen, fireEvent } from '@testing-library/react';
import DayWeather from './DayWeather';

const sunny = { dayNumber: 1, date: '2027-02-15', base: 'Hoi An', maxC: 29, minC: 22, rainPct: 10, condition: 'Sunny', type: 'CLEAR', rainy: false };
const wet = { ...sunny, rainPct: 80, condition: 'Heavy rain', type: 'HEAVY_RAIN', rainy: true };

test('a forecast day: condition, high/low, rain chance and the Google credit', () => {
  render(<DayWeather forecast={sunny} />);
  const line = screen.getByLabelText('Weather forecast');
  expect(line).toHaveTextContent('Sunny');
  expect(line).toHaveTextContent('29° / 22°');
  expect(line).toHaveTextContent('💧 10%');
  expect(line).toHaveTextContent('Google Weather');
  expect(screen.queryByRole('note')).toBeNull();
});

test('rain likely: nudges to Adjust this day when the owner can', () => {
  const onAdjust = jest.fn();
  render(<DayWeather forecast={wet} onAdjust={onAdjust} />);
  expect(screen.getByRole('note')).toHaveTextContent('Rain likely (80%)');
  fireEvent.click(screen.getByRole('button', { name: 'Adjust this day' }));
  expect(onAdjust).toHaveBeenCalled();
});

test('rain likely, no adjusting (locked or used up): a packing tip instead', () => {
  render(<DayWeather forecast={wet} />);
  expect(screen.getByRole('note')).toHaveTextContent('Pack a rain jacket');
  expect(screen.queryByRole('button')).toBeNull();
});

test('trip too far away: when the forecast starts; nothing known: nothing', () => {
  const { container, rerender } = render(<DayWeather forecast={null} opensOn="2027-02-06" />);
  expect(container).toHaveTextContent('Forecast from 6 Feb');
  rerender(<DayWeather forecast={null} />);
  expect(container).toBeEmptyDOMElement();
});
