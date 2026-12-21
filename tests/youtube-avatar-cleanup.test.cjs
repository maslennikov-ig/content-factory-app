const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const { createHash } = require('node:crypto');

const removeConfinedMediaFile = jest.fn(async () => {});
const bytes = Buffer.from('fake image');
const openConfinedMediaFile = jest.fn(async () => ({ stat: async () => ({ size: bytes.length }),
  readFile: async () => bytes, close: async () => {} }));
const { removeProvenYoutubeAvatar } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/upload/youtube-avatar-cleanup.ts',
  { '@contentfactory/helpers/utils/media.source': { openConfinedMediaFile, removeConfinedMediaFile },
    'node:fs/promises': { lstat: async () => ({ isDirectory: () => true }) } }
);

const key = '2026/12/21/0123456789abcdef0123456789abcdef.jpg';
const frontend = 'https://factory.example';
const candidate = {
  integrationId: 'yt-1', organizationId: 'org-1', providerIdentifier: 'youtube',
  picture: `${frontend}/uploads/${key}`,
};
const storage = { storageProvider: 'local', frontend, directory: '/safe/uploads' };
const proof = { provenanceVerified: true, writersStopped: true, isReferenced: jest.fn(async () => false),
  expectedSha256: createHash('sha256').update(bytes).digest('hex') };

test('requires a verified owner, isolated storage and an unshared proven mirror', async () => {
  for (const [c, s, p] of [
    [{ ...candidate, providerIdentifier: 'facebook' }, storage, proof],
    [{ ...candidate, picture: `${frontend}/uploads/../${key}` }, storage, proof],
    [candidate, { ...storage, storageProvider: 'cloudflare' }, proof],
    [candidate, { ...storage, directory: '' }, proof],
    [candidate, storage, { ...proof, provenanceVerified: false }],
    [candidate, storage, { ...proof, writersStopped: false }],
    [candidate, storage, { ...proof, expectedSha256: '' }],
  ]) await expect(removeProvenYoutubeAvatar(c, s, p)).resolves.toBe('retained-unverified');
  expect(proof.isReferenced).not.toHaveBeenCalled();
  expect(removeConfinedMediaFile).not.toHaveBeenCalled();
});

test('retains shared files and propagates unverifiable reference checks', async () => {
  const isReferenced = jest.fn(async () => true);
  await expect(removeProvenYoutubeAvatar(candidate, storage, { ...proof, isReferenced })).resolves.toBe('retained-shared');
  expect(isReferenced).toHaveBeenCalledWith(key);
  expect(removeConfinedMediaFile).not.toHaveBeenCalled();
  await expect(removeProvenYoutubeAvatar(candidate, storage, { ...proof, isReferenced: async () => { throw Error('unavailable'); } })).rejects.toThrow('unavailable');
  expect(removeConfinedMediaFile).not.toHaveBeenCalled();
});

test('uses the existing descriptor-confined deletion, handles absence but rejects unsafe objects', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
  try {
    await expect(removeProvenYoutubeAvatar(candidate, storage, { ...proof, expectedSha256: 'a'.repeat(64) })).resolves.toBe('retained-unverified');
    expect(removeConfinedMediaFile).not.toHaveBeenCalled();
    await expect(removeProvenYoutubeAvatar(candidate, storage, proof)).resolves.toBe('removed');
    expect(openConfinedMediaFile).toHaveBeenCalledWith(`/uploads/${key}`, storage.directory);
    expect(removeConfinedMediaFile).toHaveBeenCalledWith(`/uploads/${key}`, storage.directory);
    removeConfinedMediaFile.mockRejectedValueOnce(Object.assign(Error('missing'), { code: 'ENOENT' }));
    await expect(removeProvenYoutubeAvatar(candidate, storage, proof)).resolves.toBe('already-absent');
    removeConfinedMediaFile.mockRejectedValueOnce(Object.assign(Error('unsafe'), { code: 'ELOOP' }));
    await expect(removeProvenYoutubeAvatar(candidate, storage, proof)).rejects.toThrow('unsafe');
  } finally { Object.defineProperty(process, 'platform', platform); }
});
