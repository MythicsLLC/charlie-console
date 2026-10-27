/* The screen the console shows before it knows who you are: the whole viewport
 * for as long as `me` is in flight. It is the first thing anyone sees, and for
 * a few hundred milliseconds it is the only thing, so it carries the brand
 * rather than the word "Loading".
 *
 * The mark is the artwork from `public/favicon.svg`, with the white disc it
 * sits on dropped: on the splash the plate behind it is `--surface`, so the
 * glyph works in both themes. Its gradient reads the two brand stops from
 * `.splash` in splash.css (§B2 allows a gradient's end colours as fixed
 * values; the fallbacks are there in case `var()` in a stop is refused).
 */

function BrandGlyph() {
  return (
    <svg className="splash-glyph" viewBox="0 0 163.3 163.3" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient
          id="splash-brand"
          x1="95.9"
          y1="163.4"
          x2="67.7"
          y2="3.8"
          gradientTransform="translate(0 164.6) scale(1 -1)"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="var(--splash-brand-a, #0eb164)" />
          <stop offset="1" stopColor="var(--splash-brand-b, #15806b)" />
        </linearGradient>
      </defs>
      <path
        fill="url(#splash-brand)"
        d="M163.2,81.7c0,9.4-1.6,18.6-4.7,27.3-3,8.5-7.4,16.3-13,23.4-5.6,7-12.2,13-19.7,17.8-7.6,4.9-16,8.5-24.8,10.7,0,0-1.3.3-2.7.6l2.1-1.8c11.8-10.5,19.6-20.9,23.2-30.9,2.8-7.8,3.1-15.4.9-23.4-.4-1.6-1.8-4-3-6.2-.9-1.6-1.7-3-2.1-3.9-1.3-3.4-1.6-6.3-.9-8.4.5-1.5,1.6-2.7,3.2-3.4,1.8-.8,3.7-.7,5.6-.6,1.6.1,4,.5,5.4,0s1.4-3.8,1.7-6.6l.9-.7c.2-.2.3-.4.2-.7l-.9-2.5,2.4-1.2c.3-.1.4-.5.3-.8l-3.8-8.4,1.2-1.7c0-.1.1-.3.1-.5-.3-1.4-.9-2.8-1.4-4.3-11.2-28-61.1-8.8-34.1,27.6l.3.6-.5.4c-3.6,2.6-8.8,3-14.5,1-5.6-1.9-11-5.6-15.4-10.6-5.6-6.4-8.7-14.2-8.8-22,0-4.5.9-9,2.7-13.4.1-.3.2-.6.4-.8,3.3-7.2-1.5-15.6-9.4-16.1s-3.4-.2-5.1-.2c-7.8,0-16.1,1.1-24.6,3.4l-2.5.7,1.8-1.9c7.5-7.6,16.3-13.6,26-17.7C59.8,2.2,70.6,0,81.7,0s21.7,2.2,31.8,6.4c9.7,4.1,18.4,10,25.9,17.5s13.4,16.2,17.5,25.9c4.3,10.1,6.4,20.7,6.4,31.8h-.1ZM59.5,104.7l.7-.2s2.2-6.5,17.9-10.9c-5.9-2.3-24.7-2.6-54.8,29.4,5.9-12.2,16.4-30.2,32.1-42.9,3.5,1.6,6.1,2.2,6.2,2.2l5.2,1.1-4.7-2.5s-5.6-3-9.8-9.3c-2.5-3.7-4.1-7.8-4.7-12.3-.7-4.7-.3-9.8,1.2-15.1s0-.2,0-.4c.3-1.8-1.1-3.3-2.9-3.3s0,0-.1,0c-2.5.3-6.3.8-11,2-7.7,1.8-19.1,5.6-30.3,12.9h-.2v.4c-1.4,4.1-2.4,8.3-3.1,12.5l-.3,1.9,1.5-1.2c9.1-7.6,18.6-11.7,24.9-13.8,5.2-1.7,9.2-2.5,10.9-2.7-.2,4.1.4,7.9,1.6,11.3-5,2.4-12.2,6.3-19.8,11.7-7.9,5.7-14.3,11.6-18.8,17.6l-.2.2v.3c.6,3.6,1.4,7.2,2.4,10.7l.4,1.4.8-1.1c1.1-1.5,2.3-3,3.4-4.3,1.6-1.9,3.3-3.9,5.2-5.8,7.6-7.9,16.2-14.9,25.7-20.8,1.8-1.1,3.3-2,4.8-2.8,2,2.6,4.3,4.6,6.6,6.1-6.9,5.2-25.1,20.5-38.7,46.3,2.1,3.6,4.5,7,7.2,10.2h0c.2.3.5.6.7.9l.5.6.5-.5c3.1-2.8,6.2-6,9.1-9,8.6-8.9,17.6-18.1,29.9-20.8h0ZM91.5,113l2.2-2-2.8.8s-7.4,2-18.9,6.6c-10.6,4.2-27,11.6-45,22.5l-.8.5.7.6c7.9,7.2,16.9,12.6,26.9,16.2l.5.2.3-.5c6-9.7,9.1-17.7,10.7-22.7,1.3-4.4,1.8-7.2,1.9-8.3,1.5-.7,7.8-3.6,15.4-6.2l10.5,13.2-1.4-3.9c-1.3-3.7-2.6-9.1-1.7-13.5.5-2.6,1.6-3.7,1.6-3.7v.2Z"
      />
    </svg>
  );
}

/** The full-screen wait. `label` says what is being waited for. */
export function BootSplash({ label = 'Loading console…' }: { label?: string }) {
  return (
    <div className="splash" role="status" aria-live="polite">
      <div className="splash-stage">
        <span className="splash-mark" aria-hidden="true">
          <span className="splash-track" />
          <span className="splash-arc" />
          <span className="splash-plate">
            <BrandGlyph />
          </span>
        </span>
        <h1 className="splash-title">Mythics HDL Console</h1>
        <p className="splash-line">{label}</p>
        <span className="splash-bar" aria-hidden="true">
          <i />
        </span>
      </div>
    </div>
  );
}
