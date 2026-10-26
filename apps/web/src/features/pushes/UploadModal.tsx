/* One upload's live status in a dialog (Logs, Audit, the customer dashboard). */

import { Button, EmptyNote, Modal } from '@charlie/ui';

import { useUpload } from '../../api/uploads';
import { StatusPanel } from '../journey/CloudUpload';

export function UploadModal({ id, onClose, logLink = false }: { id: number; onClose: () => void; logLink?: boolean }) {
  const upload = useUpload(id);
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Upload #${id}`}
      size="large"
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {upload.data ? (
        <StatusPanel upload={upload.data} logLink={logLink} />
      ) : (
        <EmptyNote>{upload.error ? upload.error.message : 'Asking the server for the latest status…'}</EmptyNote>
      )}
    </Modal>
  );
}
