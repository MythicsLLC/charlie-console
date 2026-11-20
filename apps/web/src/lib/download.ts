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

export function download(href: string, name?: string): void {
  const link = document.createElement('a');
  link.href = href;
  // What the file is called, where the caller knows: a browser prefers this
  // to the header for a same-origin link, so a header dropped by something
  // in between cannot leave the file named after the URL.
  if (name) link.download = name;
  // Nothing of this page is handed to whatever answers: the response is an
  // attachment, but a target that could reach `window.opener` has no reason
  // to exist here.
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  // Taken away after the click rather than during it: a browser that is
  // still working out what to do with the response can stop when the
  // element it came from goes, and the download is then a failure nobody
  // caused. A tick is enough, and the anchor is hidden until then.
  setTimeout(() => link.remove(), 0);
}
