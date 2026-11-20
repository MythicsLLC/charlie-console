/* Handing the browser a file from somewhere that cannot be a link.
 *
 * Every download in the console is an `<a href>` where it can be: the
 * browser fetches it with the session cookie, shows its own progress, and
 * the page is not involved. A menu item is the one place that will not fit -
 * the entries of a context menu are data, not markup - so this does what the
 * link would have done.
 *
 * The anchor is created, clicked and taken away again rather than kept: a
 * hidden anchor that outlives the click is a thing a later click can find.
 */

export function download(href: string): void {
  const link = document.createElement('a');
  link.href = href;
  // Nothing of this page is handed to whatever answers: the response is an
  // attachment, but a target that could reach `window.opener` has no reason
  // to exist here.
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
}
