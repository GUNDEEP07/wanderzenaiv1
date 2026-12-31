import { render, screen } from '@testing-library/react';
import FoodTips from './FoodTips';
import StopRow from './StopRow';

test('Food tips card: rules, the local phrase to show, watch-outs and easy finds', () => {
  render(<FoodTips itinerary={{ diet: ['no_pork', 'no_beef'], foodTips: {
    phrase: 'Không thịt bò, không thịt heo', pronunciation: 'kohng tit baw, kohng tit hay-oh', meaning: 'No beef, no pork',
    watchFor: ['Pho broth is often beef bones'], easyFinds: ['Chicken pho (phở gà)'],
  } }} />);
  expect(screen.getByText('No pork · No beef — every meal in this plan fits.')).toBeInTheDocument();
  expect(screen.getByText('Không thịt bò, không thịt heo')).toBeInTheDocument();
  expect(screen.getByText('Say: kohng tit baw, kohng tit hay-oh')).toBeInTheDocument();
  expect(screen.getByText('Pho broth is often beef bones')).toBeInTheDocument();
  expect(screen.getByText('Chicken pho (phở gà)')).toBeInTheDocument();
  expect(screen.getByText(/we can’t guarantee a dish is safe/)).toBeInTheDocument();
});

test('no food rules → no card', () => {
  const { container } = render(<FoodTips itinerary={{ days: [] }} />);
  expect(container).toBeEmptyDOMElement();
});

test('a food stop the Google check could not match to the rules says so', () => {
  const stop = { id: 'localEats', kind: 'eat', period: 'Eat', timeLabel: 'Eat', title: 'Quán Heo Quay', place: 'Quán Heo Quay', eats: { name: 'Quán Heo Quay', foodRuleWarning: true } };
  render(<ul><StopRow stop={stop} base="Hoi An" destination="Vietnam" currency="AUD" isNext done={false} onToggleDone={() => {}} /></ul>);
  expect(screen.getByRole('note')).toHaveTextContent('This may not fit your food rules');
});
