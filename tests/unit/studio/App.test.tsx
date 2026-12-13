import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../../src/studio/App';

describe('hub root', () => {
  it('renders the hub heading and a document-relative link to the stage page', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sprite Studio');
    expect(screen.getByTestId('link-cinema-stage')).toHaveAttribute('href', 'stage.html');
  });
});
