# Pod credentials: rotation and recovery

Pod service-account passwords are stored encrypted (ADR 0007). Two things can
be rotated: a pod's **password**, and the **key** that encrypts all of them.

## A pod's password changed in Oracle

1. Pods → the pod → **Edit** → type the new password → **Save pod**.
2. **Test**. *Connected* means Charlie can use it.

A *Rejected* result after an Oracle-side change usually means the password
expired or the account lost the HCM Data Loader role; the detail line says
which.

## Rotating the encryption key (yearly, or if `.env` may have leaked)

On the server, in `infra/prod`:

1. Make a key: `printf 'v2:%s\n' "$(openssl rand -base64 32)"`
   (use the next unused version number).
2. Put it **in front** in `.env`: `POD_SECRET_KEYS=v2:…,v1:…`
3. `./deploy.sh up` — the API now encrypts with v2 and still reads v1.
4. `./deploy.sh pod-secrets rotate` — re-encrypts every password under v2.
5. `./deploy.sh pod-secrets check` — must say every password opens.
6. Remove `v1:…` from `.env`, `./deploy.sh up`, and run `check` again.
7. Replace the copy in the password manager.

## After restoring a backup on a new server

Backups do not contain `POD_SECRET_KEYS`.

- With the key from the password manager: put it in `.env`, `./deploy.sh up`,
  then `./deploy.sh pod-secrets check`.
- Without it: every pod's Test reports "This server cannot decrypt the stored
  password … Enter the password again." Enter each password again on the
  Pods page.
