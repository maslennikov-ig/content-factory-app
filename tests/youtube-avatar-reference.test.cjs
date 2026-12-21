const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const { youtubeAvatarReference, localYoutubeAvatarKey } = loadTypeScriptModule(
  'libraries/nestjs-libraries/src/upload/youtube-avatar-reference.ts'
);

test.each([
  'https://yt3.ggpht.com/channels/abc=s88-c',
  'https://yt3.googleusercontent.com/abc',
  'https://lh3.googleusercontent.com/abc',
])('keeps the provider avatar as an HTTPS reference %s', picture => {
  expect(youtubeAvatarReference(picture)).toBe(picture);
});

test.each([undefined, null, '', '/uploads/a.jpg', 'https://factory.example/uploads/a.jpg',
  'http://yt3.ggpht.com/avatar', 'https://yt3.ggpht.com.bad.example/avatar',
  'https://bad.example@yt3.ggpht.com/avatar', 'https://yt3.ggpht.com:444/avatar',
  'https://yt3.ggpht.com/avatar#x', 'data:image/png;base64,abc',
])('rejects pictures which should not be persisted %s', picture => {
  expect(youtubeAvatarReference(picture)).toBeNull();
});

const key = '2026/12/21/0123456789abcdef0123456789abcdef.jpg';
const origin = 'https://factory.example';

test('only recognizes the historical dated local-upload filename shape', () => {
  expect(localYoutubeAvatarKey(`${origin}/uploads/${key}`, origin)).toBe(key);
  expect(localYoutubeAvatarKey(`${origin}/uploads/${key.replace('.jpg', '10.jpg')}`, origin))
    .toContain('10.jpg');
});

test.each([`/uploads/${key}`, `https://remote.example/uploads/${key}`,
  `${origin}/uploads/../uploads/${key}`, `${origin}/uploads/%2e%2e/uploads/${key}`,
  `${origin}/uploads/${key}?token=x`, `${origin}/uploads/${key}#x`,
  `${origin}/uploads/${key.replace('/12/', '/13/')}`, `${origin}/uploads/private.jpg`,
  `${origin}/uploads/${key.replace('.jpg', '.pdf')}`,
])('rejects unrecognized or unsafe local candidates %s', picture => {
  expect(localYoutubeAvatarKey(picture, origin)).toBeNull();
});
