/* The island's one mount point, in the shell rather than on a page.
 *
 * This is the whole reason the status survives a page change: the shell is
 * mounted once for a signed-in account and every page is drawn inside it, so
 * the poll that follows a push and the pill that shows it both carry on while
 * the page under them is replaced. Nothing about a push is held by the
 * business object's screen any more - that screen and this agree because
 * they read the same query.
 *
 * It draws nothing of its own: dynaura owns the pill (`island.ts`). */

import { useEffect } from 'react';
import { useNavigate } from 'react-router';

import { useTrackedUploads, type Upload } from '../api/uploads';
import { endWork, useLiveWork } from '../lib/liveWork';
import { setIslandRoute, syncIsland, type Watched } from './island';

export function LiveIsland() {
  const navigate = useNavigate();
  const work = useLiveWork();
  const ids = work.flatMap((w) => (w.uploadId === null ? [] : [w.uploadId]));
  const polls = useTrackedUploads(ids);

  useEffect(() => {
    setIslandRoute((where) => void navigate(where));
  }, [navigate]);

  const said = new Map<number, Upload>();
  const unreadable = new Set<number>();
  polls.forEach((poll, i) => {
    if (poll.data) said.set(poll.data.id, poll.data);
    // 403 or 404: a push belonging to another account - a localStorage record
    // outliving a sign-out - or one whose workspace has since been deleted.
    else if (poll.isError) unreadable.add(ids[i]!);
  });

  const watched: Watched[] = work
    .filter((w) => w.uploadId === null || !unreadable.has(w.uploadId))
    .map((w) => ({ ...w, upload: w.uploadId === null ? undefined : said.get(w.uploadId) }));

  // Every render, which is every poll tick and every change to what is being
  // watched. `syncIsland` compares what it is told with what the island is
  // already showing, so saying it again costs nothing.
  useEffect(() => {
    work.forEach((w) => {
      if (w.uploadId !== null && unreadable.has(w.uploadId)) endWork(w.key);
    });
    syncIsland(watched);
  });

  return null;
}
