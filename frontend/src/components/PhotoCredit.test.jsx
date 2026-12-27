import { render } from '@testing-library/react';
import { CreditedPhoto } from './PhotoCredit';

// Dec 27 walkthrough: "Old Tokaido road walk" showed the stock road-trip photo (a desert in the US)
// and "Mt Takao" the stock Tokyo photo (Shibuya at night). Cards naming one place show no stand-in.
test('stock={false}: a plain tile, never a stand-in photo, when the search finds nothing', () => {
  const { container } = render(<CreditedPhoto destination="Hakone" keyword="Old Tokaido Japan" stock={false} style={{ height: 110 }} />);
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('span[aria-hidden="true"]')).not.toBeNull();
});

test('default: the stock photo still fills the frame while (or if) the search finds nothing', () => {
  const { container } = render(<CreditedPhoto destination="Kyoto" keyword="Kyoto" />);
  expect(container.querySelector('img')?.getAttribute('src')).toMatch(/unsplash/);
});
