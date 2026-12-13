import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => setCount((c) => c + 1)}>
      clicks: {count}
    </button>
  );
}

describe('dom project', () => {
  it('renders React 19 in jsdom with jest-dom matchers and user-event', async () => {
    render(<Counter />);
    const button = screen.getByRole('button');
    expect(button).toHaveTextContent('clicks: 0');
    await userEvent.click(button);
    expect(button).toHaveTextContent('clicks: 1');
  });

  it('cleans up between tests', () => {
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
