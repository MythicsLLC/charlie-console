/* What the business object's screen knows about pushing it to the pod: what
 * the server allows, what is running, and the two writes. One hook, read by
 * the card's buttons and by the panel under them, so the button and the
 * status it drives can never disagree. */

import { useState } from 'react';

import {
  isLive,
  usePushGate,
  useUpload,
  useUploadActions,
  useUploads,
  type FileAction,
  type Upload,
} from '../../api/uploads';
import { beginWork, pushKey } from '../../lib/liveWork';
import { quietly, useRun } from '../../lib/useRun';

export interface PushState {
  /** Every push of this business object, newest first. */
  uploads: Upload[] | undefined;
  loadingList: boolean;
  /** The one being shown: the newest, or whichever was picked from history. */
  shown: Upload | undefined;
  shownId: number | null;
  pick: (id: number) => void;
  live: boolean;
  /** The server's sentence for why Start upload is refused, or undefined. */
  blocked: string | undefined;
  starting: boolean;
  cancelling: boolean;
  canCancel: boolean;
  /** Import the file and load it, or import it and stop. */
  start: (fileAction: FileAction) => void;
  cancel: () => void;
  /** The push being shown is an imported data set the pod will still load. */
  canLoad: boolean;
  loadingNow: boolean;
  /** Load that data set. The file is already in the pod, so nothing is sent
   *  again and the load goes on the same push. */
  loadNow: () => void;
}

export function usePushState(workspaceId: number, boId: number): PushState {
  const uploads = useUploads(workspaceId, boId);
  const [picked, setPicked] = useState<number | null>(null);
  // A push belongs to the business object that pushed it. Picking an older
  // one out of the history and then opening another business object used to
  // leave it on screen under the new one's heading: the id was still held
  // here, and the panel fetches whatever id it is holding.
  const [forBo, setForBo] = useState(boId);
  if (forBo !== boId) {
    setForBo(boId);
    setPicked(null);
  }
  const shownId = (forBo === boId ? picked : null) ?? uploads.data?.[0]?.id ?? null;
  const shown = useUpload(shownId);
  const gate = usePushGate(workspaceId, boId, true);
  const actions = useUploadActions(workspaceId, boId);
  const run = useRun();
  const live = isLive(shown.data);
  /* Hand the push to the island the moment the server accepts it. From here
     on it is followed from the shell, so leaving this screen - which is what
     anybody waiting several minutes for Oracle does - no longer loses the
     only sign that a load is running. */
  const follow = (upload: Upload) => {
    beginWork({
      key: pushKey(upload.id),
      title: `${upload.fileAction === 'IMPORT_ONLY' ? 'Importing' : 'Pushing'} ${upload.fileName}`,
      detail: `${upload.podName} · ${upload.phase}`,
      where: `/workspaces/${upload.workspaceId}?bo=${upload.businessObjectId}#upload-to-cloud`,
      follow: { kind: 'upload', id: upload.id },
      startedAt: new Date(upload.startedAt).getTime() || Date.now(),
    });
    return upload;
  };
  return {
    uploads: uploads.data,
    loadingList: uploads.isPending,
    shown: shown.data,
    shownId,
    pick: setPicked,
    live,
    // "A push is running" first: the gate says the same thing, but this page
    // knows it the moment the push starts, without waiting for a refetch.
    blocked: live ? 'A push is running' : (gate.data?.blockedReason ?? (gate.isPending ? 'Checking…' : undefined)),
    starting: actions.start.isPending,
    cancelling: actions.cancel.isPending,
    canCancel: !!shown.data?.canCancel,
    start: (fileAction: FileAction) =>
      quietly(
        run(
          () => actions.start.mutateAsync(fileAction),
          (u) =>
            fileAction === 'IMPORT_ONLY'
              ? `Importing ${u.fileName} into ${u.podName} without loading it`
              : `Pushing ${u.fileName} to ${u.podName}`,
        ).then((u) => setPicked(follow(u).id)),
      ),
    cancel: () => {
      const id = shown.data?.id;
      if (id !== undefined) quietly(run(() => actions.cancel.mutateAsync(id), 'Push cancelled'));
    },
    // The server's own answer, not a reading of the counts here: whether a
    // data set may still be loaded depends on what was asked of Oracle and
    // what it has already been told, and both of those are its to say.
    canLoad: !!shown.data?.canLoad,
    loadingNow: actions.load.isPending,
    loadNow: () => {
      const id = shown.data?.id;
      if (id !== undefined)
        quietly(
          run(
            () => actions.load.mutateAsync(id),
            (u) => `Loading ${u.fileName} in ${u.podName}`,
          ).then(follow),
        );
    },
  };
}
