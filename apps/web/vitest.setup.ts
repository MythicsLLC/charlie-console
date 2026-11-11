import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// jsdom lays nothing out, so it implements no scrolling. A component that
// keeps the highlighted row in view calls this on a real browser. Guarded
// because the node-environment tests have no DOM at all.
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ??= vi.fn();

/* React Flow measures the DOM to place a canvas, and jsdom measures nothing:
 * without these it renders no nodes at all and every test of the HDL Library
 * passes by finding an empty canvas. These are the shims React Flow's own
 * testing guide asks for - a ResizeObserver that never fires, a transform
 * matrix that reads the scale out of the style string, and element boxes that
 * answer with something rather than zero. */
if (typeof Element !== 'undefined') {
  class TestResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  class TestDOMMatrixReadOnly {
    m22: number;
    constructor(transform?: string) {
      const scale = transform?.match(/scale\(([0-9.]+)\)/)?.[1];
      this.m22 = scale === undefined ? 1 : +scale;
    }
  }
  const scope = globalThis as unknown as Record<string, unknown>;
  scope.ResizeObserver ??= TestResizeObserver;
  scope.DOMMatrixReadOnly ??= TestDOMMatrixReadOnly;
  if (!Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')?.get) {
    Object.defineProperties(HTMLElement.prototype, {
      offsetHeight: {
        get(this: HTMLElement) {
          return parseFloat(this.style.height) || 1;
        },
      },
      offsetWidth: {
        get(this: HTMLElement) {
          return parseFloat(this.style.width) || 1;
        },
      },
    });
  }
  (SVGElement.prototype as unknown as { getBBox: () => DOMRect }).getBBox ??= () =>
    ({ x: 0, y: 0, width: 0, height: 0 }) as DOMRect;
}

afterEach(cleanup);
