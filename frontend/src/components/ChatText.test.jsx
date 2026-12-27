import React from 'react';
import { render, screen } from '@testing-library/react';
import ChatText, { blocksOf } from './ChatText';

// Live reply from the trip companion, Dec 27 2026: the stars were shown as-is.
const REPLY = `A few things to book ahead:

- **Red Bridge Cooking School (Day 2):** book a week before.
- **Private car Hoi An to Hue (Day 5):** ask your guesthouse.

Check opening hours close to your dates.`;

test('bold and list lines render as formatting, not stars', () => {
  const { container } = render(<ChatText text={REPLY} />);
  expect(container.textContent).not.toMatch(/\*\*/);
  expect(screen.getByText('Red Bridge Cooking School (Day 2):').tagName).toBe('STRONG');
  expect(container.querySelectorAll('ul li')).toHaveLength(2);
  expect(screen.getByText(/Check opening hours/)).toBeInTheDocument();
});

test('plain text stays plain and is never parsed as HTML', () => {
  const { container } = render(<ChatText text={'Use <b>this</b> & that\nsecond line'} />);
  expect(container.querySelector('b')).toBeNull();
  expect(container.textContent).toContain('<b>this</b> & that');
  expect(container.querySelectorAll('br')).toHaveLength(1);
});

test('numbered lists and headings', () => {
  const b = blocksOf('## Packing\n1. Rain jacket\n2. Sandals');
  expect(b[0]).toEqual({ type: 'heading', text: 'Packing' });
  expect(b[1]).toMatchObject({ type: 'list', ordered: true, items: ['Rain jacket', 'Sandals'] });
});
