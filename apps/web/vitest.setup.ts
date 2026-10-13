import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// jsdom lays nothing out, so it implements no scrolling. A component that
// keeps the highlighted row in view calls this on a real browser. Guarded
// because the node-environment tests have no DOM at all.
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ??= vi.fn();

afterEach(cleanup);
