/* The feature bundle `LazyMotion` fetches, in a module of its own.
 *
 * This file exists to be a chunk. `domAnimation` is about 15kB of the
 * `motion` package, and importing it beside the components that use it
 * would put it in the main bundle - which is the whole thing LazyMotion
 * is for avoiding. Imported through a dynamic `import()` of its own
 * module, the bundler can hold it back and fetch it once the console is
 * already on screen.
 *
 * `domAnimation` and not `domMax`: the larger bundle adds layout
 * animation and drag, and the console needs neither. Layout is GSAP's
 * (`features/rules/motion.ts`), and nothing here is dragged.
 */

export { domAnimation as default } from 'motion/react';
