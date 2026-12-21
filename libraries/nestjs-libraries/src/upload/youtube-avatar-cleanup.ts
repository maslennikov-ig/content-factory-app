import { openConfinedMediaFile, removeConfinedMediaFile } from '@contentfactory/helpers/utils/media.source';
import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { MAX_IMAGE_UPLOAD_SIZE } from './upload.limits';
import { localYoutubeAvatarKey } from './youtube-avatar-reference';

type AvatarCandidate = {
  integrationId: string;
  organizationId: string;
  providerIdentifier: string;
  picture: string;
};

type LocalStorageLocation = { storageProvider: string; frontend: string; directory: string };

type OfflineProof = {
  /** Independent provenance from the pre-purge row and historical copy evidence. */
  provenanceVerified: boolean;
  /** Digest independently tied to the provider response and this mirror. */
  expectedSha256: string;
  /** The operator has stopped all app/storage writers throughout the check and removal. */
  writersStopped: boolean;
  /** Check every surviving reference (including serialized paths) by storage key. */
  isReferenced: (key: string) => Promise<boolean>;
};

/** Use within an owner-authorized recovery job, after the row has been scrubbed.
 * Historical uploads lack a durable source/ownership binding. Unknowns keep bytes.
 */
export async function removeProvenYoutubeAvatar(candidate: AvatarCandidate, storage: LocalStorageLocation, proof: OfflineProof) {
  if (!candidate.integrationId || !candidate.organizationId || candidate.providerIdentifier !== 'youtube' ||
      storage.storageProvider !== 'local' || !isAbsolute(storage.directory) ||
      proof.provenanceVerified !== true || proof.writersStopped !== true ||
      !/^[0-9a-f]{64}$/.test(proof.expectedSha256)) return 'retained-unverified';
  const key = localYoutubeAvatarKey(candidate.picture, storage.frontend);
  if (!key) return 'retained-unverified';
  if (await proof.isReferenced(key) !== false) return 'retained-shared';
  // The shared storage remover uses open directory descriptors and O_NOFOLLOW
  // on Linux. Avoid falling back to an unrestricted path-based deletion.
  if (process.platform !== 'linux') return 'retained-unverified';
  // An absent or symbolic-link storage root is a configuration problem, not
  // proof that the avatar was already removed from its storage volume.
  if (!(await lstat(storage.directory)).isDirectory()) return 'retained-unverified';
  try {
    const file = await openConfinedMediaFile(`/uploads/${key}`, storage.directory);
    try {
      const { size } = await file.stat();
      if (size < 1 || size > MAX_IMAGE_UPLOAD_SIZE ||
          createHash('sha256').update(await file.readFile()).digest('hex') !== proof.expectedSha256) {
        return 'retained-unverified';
      }
    } finally { await file.close(); }
    await removeConfinedMediaFile(`/uploads/${key}`, storage.directory);
    return 'removed';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'already-absent';
    throw error;
  }
}
