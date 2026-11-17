/* The island's one mount point, in the shell rather than on a page.
 *
 * This is the whole reason the status survives a page change: the shell is
 * mounted once for a signed-in account and every page is drawn inside it, so
 * the polls that follow a push and a batch of reports, and the pill that
 * shows them, all carry on while the page under them is replaced. Nothing
 * about a push is held by the business object's screen any more, and nothing
 * about a reference load is held by the pod's - those screens and this one
 * agree because they read the same queries.
 *
 * It draws nothing of its own: dynaura owns the pill (`island.ts`). */

import { useEffect } from 'react';
import { useNavigate } from 'react-router';

import { useTrackedLoads, type Load } from '../api/reports';
import { useTrackedUploads, type Upload } from '../api/uploads';
import { endWork, useLiveWork, type Work } from '../lib/liveWork';
import { setIslandRoute, syncIsland, type Watched } from './island';

export function LiveIsland() {
  const navigate = useNavigate();
  const work = useLiveWork();
  const pushes = work.flatMap((w) => (w.follow?.kind === 'upload' ? [w.follow.id] : []));
  const batches = work.flatMap((w) => (w.follow?.kind === 'load' ? [{ podId: w.follow.podId, id: w.follow.id }] : []));
  const pushPolls = useTrackedUploads(pushes);
  const batchPolls = useTrackedLoads(batches);

  useEffect(() => {
    setIslandRoute((where) => void navigate(where));
  }, [navigate]);

  const uploads = new Map<number, Upload>();
  const loads = new Map<number, Load>();
  // 403 or 404: work belonging to another account - a localStorage record
  // outliving a sign-out - or work whose workspace or pod has since been
  // deleted. Nothing can be said about it, so it stops being followed.
  const unreadable = new Set<string>();
  pushPolls.forEach((poll, i) => {
    if (poll.data) uploads.set(poll.data.id, poll.data);
    else if (poll.isError) unreadable.add(`upload:${pushes[i]!}`);
  });
  batchPolls.forEach((poll, i) => {
    if (poll.data) loads.set(poll.data.id, poll.data);
    else if (poll.isError) unreadable.add(`load:${batches[i]!.id}`);
  });
  const lost = (w: Work): boolean => w.follow !== null && unreadable.has(`${w.follow.kind}:${w.follow.id}`);

  const watched: Watched[] = work
    .filter((w) => !lost(w))
    .map((w) => ({
      ...w,
      upload: w.follow?.kind === 'upload' ? uploads.get(w.follow.id) : undefined,
      load: w.follow?.kind === 'load' ? loads.get(w.follow.id) : undefined,
    }));

  // Every render, which is every poll tick and every change to what is being
  // watched. `syncIsland` compares what it is told with what the island is
  // already showing, so saying it again costs nothing.
  useEffect(() => {
    work.forEach((w) => {
      if (lost(w)) endWork(w.key);
    });
    syncIsland(watched);
  });

  return null;
}
