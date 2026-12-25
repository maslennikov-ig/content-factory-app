'use strict';

require('reflect-metadata');
const { Readable } = require('node:stream');
const { validate } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');

const BASE = 'libraries/nestjs-libraries/src/integrations/social/';
const { InstagramDto } = loadTypeScriptModule('libraries/nestjs-libraries/src/dtos/posts/providers-settings/instagram.dto.ts');
const { YoutubeSettingsDto } = loadTypeScriptModule('libraries/nestjs-libraries/src/dtos/posts/providers-settings/youtube.settings.dto.ts');
const { isVideoMediaPath } = loadTypeScriptModule('libraries/helpers/src/utils/media-kind.ts');
const pullUrlModule = loadTypeScriptModule('libraries/nestjs-libraries/src/chat/media/media-pull-url.v1.ts', {
  '@contentfactory/nestjs-libraries/database/prisma/media/media.service': { MediaService: class {} },
  '@contentfactory/nestjs-libraries/database/prisma/oauth/mcp-urls': {
    mcpUrls: () => (process.env.NEXT_PUBLIC_BACKEND_URL ? { issuer: process.env.NEXT_PUBLIC_BACKEND_URL } : null),
  },
});

class Failure extends Error {
  constructor(id, json, body, message) {
    super(message);
    this.details = { id, json, body };
  }
}

function loadInstagram(timerSpy = async () => {}) {
  const sharedMocks = {
    '@contentfactory/nestjs-libraries/integrations/social.abstract': {
      SocialAbstract: class {
        assetBoolean(v) { return v === true || v === 'true'; }
        async runInConcurrent(fn) { return fn(); }
      },
      BadBody: Failure,
      RefreshToken: Failure,
    },
    '@contentfactory/helpers/utils/media-kind': { isVideoMediaPath },
    '@contentfactory/helpers/utils/timer': { timer: timerSpy },
    '@contentfactory/nestjs-libraries/chat/rules.description.decorator': { Rules: () => (t) => t },
    '@contentfactory/nestjs-libraries/integrations/tool.decorator': { Tool: () => () => {} },
    '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/instagram.dto': { InstagramDto },
    '@contentfactory/nestjs-libraries/chat/media/media-pull-url.v1': pullUrlModule,
  };
  const { InstagramProvider } = loadWithMocks(`${BASE}instagram.provider.ts`, sharedMocks);
  const { InstagramStandaloneProvider } = loadWithMocks(`${BASE}instagram.standalone.provider.ts`, {
    ...sharedMocks,
    '@contentfactory/nestjs-libraries/integrations/social/instagram.provider': { InstagramProvider },
  });
  return { InstagramProvider, instagram: new InstagramProvider(), standalone: new InstagramStandaloneProvider() };
}

describe('Instagram, YouTube, TikTok provider improvements', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    process.env.JWT_SECRET = 'test-provider-jwt-secret-1234567890';
    process.env.NEXT_PUBLIC_BACKEND_URL = 'https://factory.example/api';
    delete process.env.MEDIA_PULL_URL_SECRET;
  });

  afterAll(() => {
    process.env = prevEnv;
  });

  test('isVideoMediaPath recognizes .mp4, .mov, .webm, .m4v and ignores query strings', () => {
    expect(isVideoMediaPath('https://cdn.example/reel.mp4')).toBe(true);
    expect(isVideoMediaPath('https://cdn.example/reel.MOV?token=123')).toBe(true);
    expect(isVideoMediaPath('https://cdn.example/reel.webm#frag')).toBe(true);
    expect(isVideoMediaPath('https://cdn.example/photo.jpg')).toBe(false);
    expect(isVideoMediaPath('https://cdn.example/mp4-folder/photo.png')).toBe(false);
  });

  test('Instagram & Standalone support share_to_feed, encodeURIComponent, cover_url precedence, and signed Pull-URLs', async () => {
    const timerCalls = [];
    const { InstagramProvider, instagram, standalone } = loadInstagram(async (ms) => timerCalls.push(ms));
    const json = (b) => ({ json: async () => b });
    const mockFetch = jest.fn(async (url) => {
      if (url.includes('/media?')) return json({ id: 'container-1' });
      if (url.includes('media_publish')) return json({ id: 'ig-media-1' });
      if (url.includes('status_code')) return json({ status_code: 'FINISHED' });
      return json({ permalink: 'https://instagram.com/p/test' });
    });
    InstagramProvider.prototype.fetch = mockFetch;

    // Reels with share_to_feed=true and owned media/cover -> clean signed Pull-URL + encodeURIComponent + no thumb_offset
    await instagram.post(
      'ig-1',
      'token___user',
      [{
        id: 'post-1',
        message: 'Caption & 100%',
        settings: { post_type: 'post', share_to_feed: true },
        media: [{
          id: 'media-vid-1',
          path: 'https://factory.example/uploads/reel master.mp4',
          thumbnail: 'https://factory.example/uploads/cover.png',
          thumbnailId: 'media-cov-1',
          thumbnailTimestamp: 5000,
        }],
      }],
      { organizationId: 'org-1' }
    );
    const createUrl = new URL(mockFetch.mock.calls[0][0]);
    expect(createUrl.searchParams.get('media_type')).toBe('REELS');
    expect(createUrl.searchParams.get('share_to_feed')).toBe('true');
    expect(createUrl.searchParams.get('video_url')).toMatch(/^https:\/\/factory\.example\/api\/mcp-media\/pull\/.+\/reel_master\.mp4$/);
    expect(createUrl.searchParams.get('cover_url')).toMatch(/^https:\/\/factory\.example\/api\/mcp-media\/pull\/.+\/cover\.png$/);
    expect(createUrl.searchParams.has('thumb_offset')).toBe(false);
    // Immediate exit on FINISHED -> zero sleep calls!
    expect(timerCalls).toEqual([]);

    // Standalone Story with .mov & special characters in external URL -> encoded properly, share_to_feed omitted for story
    mockFetch.mockClear();
    await standalone.post(
      'ig-2',
      'token',
      [{
        id: 'post-2',
        message: 'Story',
        settings: { post_type: 'story', share_to_feed: false },
        media: [{ path: 'https://media.invalid/clip.mov?a=1&b=2' }],
      }],
      {}
    );
    const storyUrl = new URL(mockFetch.mock.calls[0][0]);
    expect(storyUrl.searchParams.get('media_type')).toBe('STORIES');
    expect(storyUrl.searchParams.get('video_url')).toBe('https://media.invalid/clip.mov?a=1&b=2');
    expect(storyUrl.searchParams.has('share_to_feed')).toBe(false);
    expect(await standalone.checkValidity([[{ path: 'clip.mov' }]], { is_trial_reel: true })).toBe(true);
  });

  test('Instagram container polling uses backoff 5s->10s->15s->30s and fails immediately on ERROR or EXPIRED', async () => {
    const timerCalls = [];
    const { instagram } = loadInstagram(async (ms) => timerCalls.push(ms));
    const json = (b) => ({ json: async () => b });

    let polls = 0;
    instagram.fetch = jest.fn(async (url) => {
      if (url.includes('/media?')) return json({ id: 'c1' });
      if (url.includes('status_code')) {
        polls++;
        return json({ status_code: polls < 6 ? 'IN_PROGRESS' : 'FINISHED' });
      }
      if (url.includes('media_publish')) return json({ id: 'p1' });
      return json({ permalink: 'https://instagram.com/p/ok' });
    });

    await instagram.post('ig-1', 'token', [{ id: 'p1', message: 'Hi', settings: { post_type: 'post' }, media: [{ path: 'https://m.invalid/a.mp4' }] }], {});
    expect(timerCalls).toEqual([5000, 10000, 15000, 30000, 30000]);
    for (const [url, options] of instagram.fetch.mock.calls) {
      expect(url).not.toContain('access_token=');
      expect(options.headers.Authorization).toBe('Bearer token');
    }

    for (const badStatus of ['ERROR', 'EXPIRED']) {
      timerCalls.length = 0;
      instagram.fetch = jest.fn(async (url) => {
        if (url.includes('/media?')) return json({ id: 'c1' });
        if (url.includes('status_code')) return json({ status_code: badStatus });
        return json({});
      });
      await expect(
        instagram.post('ig-1', 'token', [{ id: 'p1', message: 'Hi', settings: { post_type: 'post' }, media: [{ path: 'https://m.invalid/a.mp4' }] }], {})
      ).rejects.toThrow(badStatus);
      expect(timerCalls).toEqual([]);
    }
  });

  test('InstagramDto accepts boolean share_to_feed', async () => {
    const valid = plainToInstance(InstagramDto, { post_type: 'post', share_to_feed: false });
    expect(await validate(valid)).toHaveLength(0);
    const invalid = plainToInstance(InstagramDto, { post_type: 'post', share_to_feed: 'yes' });
    expect((await validate(invalid)).length).toBeGreaterThan(0);
  });

  test('YouTube supports categoryId, .mov checkValidity, commentThreads.insert, and UI DTO parity', async () => {
    const insert = jest.fn(async () => ({ data: { id: 'yt-vid-1' } }));
    const commentInsert = jest.fn(async () => ({ data: { id: 'yt-cmt-1' } }));
    const credentials = jest.fn();
    const { YoutubeProvider } = loadWithMocks(`${BASE}youtube.provider.ts`, {
      '@contentfactory/nestjs-libraries/integrations/social/google.sdk': {
        loadGoogleApis: async () => ({
          google: {
            auth: { OAuth2: class { setCredentials = credentials; } },
            youtube: () => ({ videos: { insert }, commentThreads: { insert: commentInsert } }),
          },
        }),
      },
      '@contentfactory/nestjs-libraries/integrations/social.abstract': {
        SocialAbstract: class { async runInConcurrent(fn) { return fn(); } },
        BadBody: Failure,
      },
      '@contentfactory/nestjs-libraries/chat/rules.description.decorator': { Rules: () => (t) => t },
      '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/youtube.settings.dto': { YoutubeSettingsDto },
      '@contentfactory/helpers/utils/media.source': { readMediaSource: async () => ({ stream: Readable.from(['vid']), close: () => {} }) },
    });

    const yt = new YoutubeProvider();
    expect(await yt.checkValidity([[{ path: 'https://media.invalid/short.mov' }]])).toBe(true);
    expect(await yt.checkValidity([[{ path: 'https://media.invalid/photo.png' }]])).toBe('Item must be a video');

    await yt.post('ch-1', 'yt-token', [{
      id: 'p1',
      message: 'Description',
      media: [{ path: 'https://media.invalid/short.mov' }],
      settings: {
        title: 'Short title',
        type: 'unlisted',
        selfDeclaredMadeForKids: 'no',
        tags: [{ value: 'ai', label: 'ai' }],
      },
    }]);
    expect(insert.mock.calls[0][0].requestBody.snippet.categoryId).toBe('22');
    expect(insert.mock.calls[0][0].requestBody.status).toEqual({ privacyStatus: 'unlisted', selfDeclaredMadeForKids: false });

    await yt.post('ch-1', 'yt-token', [{
      id: 'p2',
      message: 'Tech talk',
      media: [{ path: 'https://media.invalid/long.mp4' }],
      settings: { title: 'Tech video', type: 'public', selfDeclaredMadeForKids: 'yes', categoryId: '28' },
    }]);
    expect(insert.mock.calls[1][0].requestBody.snippet.categoryId).toBe('28');

    const commentRes = await yt.comment('ch-1', 'yt-vid-1', undefined, 'yt-token', [{ id: 'c1', message: 'First comment!', settings: {} }]);
    expect(commentInsert).toHaveBeenCalledWith({
      part: ['snippet'],
      requestBody: {
        snippet: {
          videoId: 'yt-vid-1',
          topLevelComment: { snippet: { textOriginal: 'First comment!' } },
        },
      },
    });
    expect(commentRes).toEqual([{
      id: 'c1',
      postId: 'yt-cmt-1',
      releaseURL: 'https://www.youtube.com/watch?v=yt-vid-1&lc=yt-cmt-1',
      status: 'success',
    }]);

    const dtoOk = plainToInstance(YoutubeSettingsDto, {
      title: 'My Video',
      type: 'public',
      selfDeclaredMadeForKids: 'no',
      categoryId: '28',
      tags: [{ value: 'news', label: 'news' }],
      thumbnail: { id: 'm1', path: 'https://cdn.example/thumb.jpg' },
    });
    expect(await validate(dtoOk)).toHaveLength(0);
  });

  test('TikTok enforces .mp4-only video, JPEG/WebP-only photos, and signs photo Pull-URLs', async () => {
    const { TikTokDto, validTikTokDisclosure } = loadTypeScriptModule('libraries/nestjs-libraries/src/dtos/posts/providers-settings/tiktok.dto.ts');
    const { TiktokProvider } = loadWithMocks(`${BASE}tiktok.provider.ts`, {
      '@contentfactory/nestjs-libraries/integrations/social.abstract': {
        SocialAbstract: class { assetBoolean(v) { return v === true || v === 'true'; } },
        BadBody: Failure,
        RefreshToken: Failure,
      },
      '@contentfactory/nestjs-libraries/chat/rules.description.decorator': { Rules: () => (t) => t },
      '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/tiktok.dto': {
        TikTokDto,
        validTikTokDisclosure,
        TIKTOK_DISCLOSURE_MESSAGE: 'Invalid disclosure',
      },
      '@contentfactory/nestjs-libraries/chat/media/media-pull-url.v1': pullUrlModule,
      '@contentfactory/helpers/utils/media.source': { spoolMediaSource: async (p) => ({ path: p, size: 100, dispose: async () => {} }) },
    });

    const tt = new TiktokProvider();
    expect(await tt.checkValidity([[{ path: 'https://cdn.example/clip.mov' }]])).toBe('TikTok video posts require MP4 format');
    expect(await tt.checkValidity([[{ path: 'https://cdn.example/img.png' }]])).toBe('TikTok photo posts only support JPEG or WebP images');
    expect(await tt.checkValidity([[{ path: 'https://cdn.example/a.jpg' }, { path: 'https://cdn.example/b.webp' }]])).toBe(true);

    tt.creatorInfo = jest.fn(async () => ({
      creatorNickname: 'Creator',
      privacyLevelOptions: ['SELF_ONLY'],
      commentDisabled: false,
      duetDisabled: false,
      stitchDisabled: false,
      maxVideoDurationSeconds: 300,
    }));
    tt.fetch = jest.fn(async () => ({ json: async () => ({ data: { publish_id: 'tt-pub-1' } }) }));
    tt.uploadedVideoSuccess = jest.fn(async () => ({ url: 'https://www.tiktok.com/@c/video/1', id: '1' }));

    // PNG photo rejected before calling TikTok API
    await expect(
      tt.post('tt-1', 'token', [{
        id: 'p1',
        message: 'Photos',
        media: [{ id: 'm1', path: 'https://factory.example/uploads/a.png' }],
        settings: { content_posting_method: 'DIRECT_POST', privacy_level: 'SELF_ONLY', title: 'Hi' },
      }], { organizationId: 'org-1', profile: 'c' })
    ).rejects.toThrow(/JPEG or WebP/);
    expect(tt.fetch).not.toHaveBeenCalled();

    // JPEG/WebP photos receive clean signed Pull-URLs
    await tt.post('tt-1', 'token', [{
      id: 'p2',
      message: 'Photos',
      media: [
        { id: 'm1', path: 'https://factory.example/uploads/a.jpg' },
        { id: 'm2', path: 'https://factory.example/uploads/b.webp' },
      ],
      settings: { content_posting_method: 'DIRECT_POST', privacy_level: 'SELF_ONLY', title: 'Hi' },
    }], { organizationId: 'org-1', profile: 'c' });

    const body = JSON.parse(tt.fetch.mock.calls[0][1].body);
    expect(body.source_info.source).toBe('PULL_FROM_URL');
    expect(body.source_info.photo_images[0]).toMatch(/^https:\/\/factory\.example\/api\/mcp-media\/pull\/.+\/a\.jpg$/);
    expect(body.source_info.photo_images[1]).toMatch(/^https:\/\/factory\.example\/api\/mcp-media\/pull\/.+\/b\.webp$/);
  });
});
