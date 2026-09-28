/* The Mythics wordmark at the top of the sidebar and the sign-in card. The dark
 * file is the same artwork with the navy lettering turned white; CSS shows the
 * one that suits the theme (§B1: dark mode only swaps colours). */

const base = import.meta.env.BASE_URL;

export function BrandLogo() {
  return (
    <span className="brand-logo">
      <img className="brand-logo-light" src={`${base}mythics_logo_primary_RGB.svg`} alt="Mythics" />
      <img className="brand-logo-dark" src={`${base}mythics_logo_primary_RGB-dark.svg`} alt="Mythics" />
    </span>
  );
}
