/* Whether a rule can be described to Claude instead of written.
 *
 * Off for now. The flow itself is intact - the editor's "NLP" tab, the
 * `/api/ai/rule` round trips and the trail of attempts it shows - and so is
 * the AI assistant page an administrator keeps the models on. This switch is
 * the only thing between them and the author: with it off, the editor asks
 * for SQL and says nothing about Claude, and nothing new is recorded as
 * having been written by one.
 *
 * Flip it to `true` to bring the tab back. Typed as `boolean` on purpose:
 * `false` on its own would narrow every test of it to `never`, and the code
 * behind the switch has to keep type-checking while it is off.
 */
export const NLP_ENABLED: boolean = false;
