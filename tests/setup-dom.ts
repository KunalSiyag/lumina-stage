import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// Testing Library registers its own cleanup only when `afterEach` is a global, and Vitest globals are off.
afterEach(() => {
  cleanup();
});
