# Restore from a backup

1. `./deploy.sh backups` — pick a stamp (UTC, `YYYYMMDDTHHMMSSZ`).
2. `./deploy.sh restore <stamp>` — checks the checksums, stops the app,
   restores the app database, the identity database (users) and the files,
   and starts the app again. Type the stamp to confirm.
3. Pod passwords come back only if `POD_SECRET_KEYS` in `.env` is the key
   they were saved with ([credential rotation](pod-credential-rotation.md)).
4. On a new server: install per infra/prod/README.md, copy `.env` from the
   password manager, copy the backup folder in, then step 2.
