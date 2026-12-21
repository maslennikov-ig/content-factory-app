# YouTube removal and recovery

This procedure supplements [PostgreSQL backup and recovery](postgres-backup.md).
Recovery from a snapshot can otherwise reanimate a removed connection, its old
credential and copies of YouTube data. A successful `pg_restore` proves that
the archive is readable. The deletion history must be applied before the
restored cluster can serve requests.

## Protect the deletion history

`YouTubeRemoval` records local organization and integration IDs, state, reason
and removal times. It must survive account/workspace removal. Export the
entire ledger, including incomplete requests, independently of rollback
snapshots. The export contains local IDs and timestamps; restrict access even
though there are no Google account/channel IDs, OAuth credentials or avatar
URLs in it.

With the candidate image containing the removal schema and tool, the owner can
take a read-only export from the current product DB using its existing app
environment. For example, on the host:

```bash
umask 077
docker exec -e 'TS_NODE_COMPILER_OPTIONS={"module":"commonjs"}' cf-next-app \
  node -r ts-node/register/transpile-only -r tsconfig-paths/register \
  /app/scripts/operations/youtube-restore-quarantine.ts --export \
  > /path/to/owner-controlled/removals.json
```

Check command success before publishing/replacing a prior export. Keep it in
owner-controlled independent recovery storage, and capture again after newer
deletion requests. Keep the most recent complete export, including pending
requests, through the lifetime of every snapshot containing earlier data. An
empty file, an older export without guaranteed coverage or an unavailable
ledger cannot establish that all subsequent deletions are represented.

The current 14-day PostgreSQL backup retention is a separate lifecycle; it
does not erase all traces of a specific deletion on request. Encrypted
archives with historical YouTube data remain restricted, offline and subject
to the deletion deadline. Review all backup classes, including off-host
copies, partial artifacts and copied upload volumes. Expire those containing
removed data within the applicable deletion period, or replace them with a
verified, sanitized backup, with owner authorization. Track successful
export, sanitation, backup replacement and expiry in the operational record.
The tool does not delete backup files or connect to live Google services.

## Sanitize a disposable restore

1. Stop all application writers and isolate the restore as in the main
   runbook. Keep the target's disposable label, isolated network namespace
   and lack of published ports. The target must remain disconnected from
   application workers through sanitation and inspection.
2. Restore the selected complete artifact. If it predates the removal
   schema, apply the current reviewed migration to the detached product
   database before running sanitation, using the existing schema-apply
   safeguards. Do not run `prisma db push` against the deployed database.
3. Use a private, mode-600 environment file with the two following fields,
   populated by the owner from the isolated container's restore credentials.
   The independent target string must name the same database and port. The
   sanitizer accepts only the disposable container's loopback and `public`
   schema; omit the real application's environment and provider credentials.

   ```dotenv
   DATABASE_URL=postgresql://restore-owner:RESTORE_PASSWORD@127.0.0.1:5432/product?schema=public
   CF_YOUTUBE_RESTORE_TARGET=127.0.0.1:5432/product
   ```

4. With all known deletions covered by the independent receipt export, run
   the wrapper against the already restored container and the local candidate
   image. The image must already exist locally. It starts only a one-shot
   Node process in the target container's network namespace. The normal
   application entrypoint does not run.

   ```bash
   bash scripts/operations/youtube-restore-quarantine.sh \
     cf-restore-check LOCAL_CF_IMAGE /path/to/private-restore.env \
     /path/to/owner-controlled/removals.json
   ```

   If the current deletion history is unavailable or its coverage cannot be
   demonstrated, explicitly quarantine **all** YouTube connections present in
   this recovery instead. This removes their restored credentials and their
   copied YouTube data, requiring fresh authorization where appropriate.

   ```bash
   bash scripts/operations/youtube-restore-quarantine.sh \
     cf-restore-check LOCAL_CF_IMAGE /path/to/private-restore.env --quarantine-all
   ```

The sanitizer merges the external and restored ledger, validates local
organization/channel identity, uses the application's same YouTube data
purge and permanently tombstones the targeted local integrations in a single
transaction. It also reapplies soft deletion of that channel's posts for
explicit removal, and prevents old authorization callbacks from reopening a
tombstoned connection. Unmatched receipts are retained and independently
attributable data is purged. The command returns aggregate receipt/quarantine/
absent counts on success. A pending removal becomes `QUARANTINED_RESTORE`
because a restored OAuth credential is not safe to use to check remote
revocation. The operator must resolve any outstanding Google-side removal
through the current Google account permission history and allow only fresh
authorization. A quarantine does not certify remote revocation.

On a nonzero result, leave the target detached. Before reopening, the owner
must also address other restore inputs that can contain or replay deleted
data. Use a fresh cache and no inherited authorization state. Check Temporal
history, pending workflows, Mastra memory, copied uploads, external delivery
copies and any unaffected-looking derived records for deleted YouTube source
data. Keep old workflows and stores isolated until their replay and available
data are safe, including when a restore has no reliable deletion history.
Run the targeted data/authorization checks on the detached recovery before
traffic or workers can return. The product database sanitizer is not a proof
that independent archives or external recipient copies have been sanitized.

## Legacy mirrored avatars

New YouTube channel pictures use validated HTTPS provider references. Historical
`uploadSimple` created dated random-name local files or unlabelled R2 objects,
without a durable provider or ownership field. Repeated refreshes could also
leave an earlier object with no current `Integration.picture` reference.
Retain a candidate privately from a pre-purge row when investigating legacy
copies. The picture column or filename alone does not establish a safe deletion
target. Do not put this URL into the removal ledger.

For a specifically proven local object, the offline
`removeProvenYoutubeAvatar` helper in `upload/youtube-avatar-cleanup.ts`
provides a constrained removal operation. Supply the pre-purge integration
identity, original picture, configured storage location, independently
verified provenance and the SHA-256 from the matching provider-response
evidence. The helper confirms the historical generated image key shape and
current file digest. With all storage and application writers stopped, supply
an exhaustive reference check by object key, covering remaining workspaces,
channel pictures, media rows, serialized URLs in post and other JSON/text
records, auxiliary stores and recovered copies. The helper uses the existing
Linux descriptor-confined reader/remover and refuses shared, unsafe or
unverified objects. It never follows a remote URL for deletion. A missing
file is handled idempotently; R2 and unattributed files are left for a
separate provenance review. Independent reference evidence and authorized
cleanup are required before claiming that a specific historical image has
been physically deleted. No live cleanup or backup replacement is performed
by the application database sanitation command.
