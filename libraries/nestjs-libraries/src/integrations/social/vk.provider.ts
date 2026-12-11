import { providerErrorDiagnostic } from './provider-error-diagnostic';
import {
  AnalyticsData,
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@contentfactory/nestjs-libraries/integrations/social/social.integrations.interface';
import { normalizeAnalytics } from '@contentfactory/nestjs-libraries/integrations/social/analytics.data';
import { makeId } from '@contentfactory/nestjs-libraries/services/make.is';
import dayjs from 'dayjs';
import { BadBody, RefreshToken, SocialAbstract } from '@contentfactory/nestjs-libraries/integrations/social.abstract';
import { createHash, randomBytes } from 'crypto';
import { openMediaUploadBlobs } from './media-upload-sources';
import { Integration } from '@prisma/client';
import { hasExtension } from '@contentfactory/helpers/utils/has.extension';
import { VkDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/vk.dto';

export class VkProvider extends SocialAbstract implements SocialProvider {
  override maxConcurrentJob = 2; // VK has moderate API limits
  identifier = 'vk';
  name = 'VK';
  isBetweenSteps = false;
  dto = VkDto;
  scopes = [
    'vkid.personal_info',
    'email',
    'wall',
    'groups',
    'status',
    'docs',
    'photos',
    'video',
  ];

  editor = 'normal' as const;
  maxLength() {
    return 2048;
  }

  async refreshToken(refresh: string): Promise<AuthTokenDetails> {
    const [oldRefreshToken, device_id] = refresh.split('&&&&');
    const formData = new FormData();
    formData.append('grant_type', 'refresh_token');
    formData.append('refresh_token', oldRefreshToken);
    formData.append('client_id', process.env.VK_ID!);
    formData.append('device_id', device_id);
    formData.append('state', makeId(32));
    formData.append('scope', this.scopes.join(' '));

    const { access_token, refresh_token, expires_in } = await (
      await this.fetch('https://id.vk.ru/oauth2/auth', {
        method: 'POST',
        body: formData,
      })
    ).json();

    const newFormData = new FormData();
    newFormData.append('client_id', process.env.VK_ID!);
    newFormData.append('access_token', access_token);

    const {
      user: { user_id, first_name, last_name, avatar },
    } = await (
      await this.fetch('https://id.vk.ru/oauth2/user_info', {
        method: 'POST',
        body: newFormData,
      })
    ).json();

    return {
      id: user_id,
      name: first_name + ' ' + last_name,
      accessToken: access_token,
      refreshToken: refresh_token + '&&&&' + device_id,
      expiresIn: dayjs().add(expires_in, 'seconds').unix() - dayjs().unix(),
      picture: avatar || '',
      username: first_name.toLowerCase(),
    };
  }

  async generateAuthUrl() {
    const state = makeId(32);
    const codeVerifier = randomBytes(64).toString('base64url');
    const challenge = Buffer.from(
      createHash('sha256').update(codeVerifier).digest()
    )
      .toString('base64')
      .replace(/=*$/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');

    return {
      url:
        'https://id.vk.ru/authorize' +
        `?response_type=code` +
        `&client_id=${process.env.VK_ID}` +
        `&code_challenge_method=S256` +
        `&code_challenge=${challenge}` +
        `&redirect_uri=${encodeURIComponent(
          `${process?.env.FRONTEND_URL}/integrations/social/vk`
        )}` +
        `&state=${state}` +
        `&scope=${encodeURIComponent(this.scopes.join(' '))}`,
      codeVerifier,
      state,
    };
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const [code, device_id] = params.code.split('&&&&');

    const formData = new FormData();
    formData.append('client_id', process.env.VK_ID!);
    formData.append('grant_type', 'authorization_code');
    formData.append('code_verifier', params.codeVerifier);
    formData.append('device_id', device_id);
    formData.append('code', code);
    formData.append(
      'redirect_uri',
      `${process?.env.FRONTEND_URL}/integrations/social/vk`
    );

    const { access_token, scope, refresh_token, expires_in } = await (
      await this.fetch('https://id.vk.ru/oauth2/auth', {
        method: 'POST',
        body: formData,
      })
    ).json();

    const newFormData = new FormData();
    newFormData.append('client_id', process.env.VK_ID!);
    newFormData.append('access_token', access_token);

    const {
      user: { user_id, first_name, last_name, avatar },
    } = await (
      await this.fetch('https://id.vk.ru/oauth2/user_info', {
        method: 'POST',
        body: newFormData,
      })
    ).json();

    return {
      id: user_id,
      name: first_name + ' ' + last_name,
      accessToken: access_token,
      refreshToken: refresh_token + '&&&&' + device_id,
      expiresIn: dayjs().add(expires_in, 'seconds').unix() - dayjs().unix(),
      picture: avatar || '',
      username: first_name.toLowerCase(),
    };
  }

  override handleErrors(body: string, status = 0) {
    return providerErrorDiagnostic('vk', body, status);
  }

  private checkApiError(all: any) {
    if (!all?.error) return;
    const diagnostic = providerErrorDiagnostic('vk', all);
    // Retain only a numeric code; VK request_params can contain the access token.
    const safe = JSON.stringify({ error: { error_code: Number(all.error.error_code) || 0 } });
    if (diagnostic.type === 'refresh-token') throw new RefreshToken(this.identifier, safe, '{}', diagnostic.value);
    if (diagnostic.type === 'retry') throw new Error(diagnostic.value);
    throw new BadBody(this.identifier, safe, '{}', diagnostic.value);
  }

  private requireReceipt(value: unknown) {
    if (!/^[1-9]\d*$/.test(String(value ?? ''))) {
      throw new BadBody(this.identifier, '{}', '{}', providerErrorDiagnostic('vk', {}).value);
    }
    return String(value);
  }

  private resolveTarget(userId: string, settings?: VkDto) {
    const rawGroup = settings?.group_id;
    if (typeof rawGroup === 'number' && Number.isInteger(rawGroup) && rawGroup > 0) {
      const groupId = String(rawGroup);
      return {
        groupId,
        ownerId: `-${groupId}`,
        isCommunity: true,
      };
    }
    const normalizedUser = String(userId ?? '').trim();
    if (normalizedUser.startsWith('-') && /^-[1-9]\d*$/.test(normalizedUser)) {
      return {
        groupId: normalizedUser.slice(1),
        ownerId: normalizedUser,
        isCommunity: true,
      };
    }
    return {
      groupId: undefined as string | undefined,
      ownerId: normalizedUser,
      isCommunity: false,
    };
  }

  private async uploadMedia(
    ownerId: string,
    accessToken: string,
    post: PostDetails,
    groupId?: string
  ): Promise<{ id: string; ownerId: string; type: string }[]> {
    return await Promise.all((post.media || []).map(async media => {
      const video = hasExtension(media.path, 'mp4');
      const all = await (await this.fetch(video
        ? `https://api.vk.ru/method/video.save?${groupId ? `group_id=${encodeURIComponent(groupId)}&` : ''}access_token=${accessToken}&v=5.251`
        : `https://api.vk.ru/method/photos.getWallUploadServer?${groupId ? `group_id=${encodeURIComponent(groupId)}` : `owner_id=${encodeURIComponent(ownerId)}`}&access_token=${accessToken}&v=5.251`)).json();
      this.checkApiError(all);
      if (!all.response?.upload_url) this.requireReceipt(undefined);
      const opened = await openMediaUploadBlobs([{path: media.path}]);
      const filename = media.path.split('/').at(-1);
      const form = new FormData();
      form.append(video ? 'video_file' : 'photo', opened.files[0].blob, filename);
      let value: any;
      try {
        value = await (await this.fetch(all.response.upload_url, { method: 'POST', body: form })).json();
      } catch {
        throw new BadBody(this.identifier, '{}', '{}', providerErrorDiagnostic('vk', {}).value);
      } finally {
        await opened.close();
      }
      this.checkApiError(value);
      if (video) {
        // Both reservation and upload must confirm the same video before wall.post.
        const id = this.requireReceipt(value?.video_id);
        if (String(all.response.video_id) !== id) this.requireReceipt(undefined);
        const resolvedOwnerId = String(value?.owner_id ?? all.response.owner_id ?? '');
        if (!/^-?[1-9]\d*$/.test(resolvedOwnerId)) this.requireReceipt(undefined);
        return { id, ownerId: resolvedOwnerId, type: 'video' };
      }
      if (!value?.photo || !value?.server || !value?.hash) this.requireReceipt(undefined);
      const formSend = new FormData();
      formSend.append('photo', value.photo);
      formSend.append('server', String(value.server));
      formSend.append('hash', value.hash);
      if (groupId) {
        formSend.append('group_id', groupId);
      }
      const saved = await (await this.fetch(`https://api.vk.ru/method/photos.saveWallPhoto?access_token=${accessToken}&v=5.251`, { method: 'POST', body: formSend })).json();
      this.checkApiError(saved);
      const photo = saved.response?.[0];
      const id = this.requireReceipt(photo?.id);
      const resolvedOwnerId = String(photo?.owner_id ?? ownerId);
      if (!/^-?[1-9]\d*$/.test(resolvedOwnerId)) this.requireReceipt(undefined);
      return { id, ownerId: resolvedOwnerId, type: 'photo' };
    }));
  }

  private async postClip(
    userId: string,
    accessToken: string,
    firstPost: PostDetails<VkDto>
  ): Promise<PostResponse[]> {
    const media = firstPost.media?.[0];
    if (!media || !hasExtension(media.path, 'mp4')) {
      throw new BadBody(
        this.identifier,
        '{}',
        '{}',
        'VK Clips requires a single .mp4 video attachment.'
      );
    }
    const target = this.resolveTarget(userId, firstPost.settings);
    const opened = await openMediaUploadBlobs([{ path: media.path }]);
    const filename = media.path.split('/').at(-1) || 'clip.mp4';
    let createRes: any;
    let uploadRes: any;
    try {
      const createBody = new URLSearchParams({
        v: '5.251',
        access_token: accessToken,
        file_size: String(opened.files[0].size),
        description: String(firstPost.settings?.description ?? firstPost.message ?? ''),
        wallpost: firstPost.settings?.wallpost === false ? '0' : '1',
        ...(target.groupId ? { group_id: target.groupId } : {}),
      });
      createRes = await (
        await this.fetch('https://api.vk.ru/method/shortVideo.create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: createBody,
        })
      ).json();
      this.checkApiError(createRes);
      if (!createRes?.response?.upload_url) {
        this.requireReceipt(undefined);
      }
      const form = new FormData();
      form.append('file', opened.files[0].blob, filename);
      try {
        uploadRes = await (
          await this.fetch(createRes.response.upload_url, {
            method: 'POST',
            body: form,
          })
        ).json();
      } catch {
        throw new BadBody(
          this.identifier,
          '{}',
          '{}',
          providerErrorDiagnostic('vk', {}).value
        );
      }
      this.checkApiError(uploadRes);
    } finally {
      await opened.close();
    }

    const videoId = this.requireReceipt(
      uploadRes?.video_id ?? createRes?.response?.video_id
    );
    const clipOwnerId = String(
      uploadRes?.owner_id ?? createRes?.response?.owner_id ?? target.ownerId
    );
    if (!/^-?[1-9]\d*$/.test(clipOwnerId)) {
      this.requireReceipt(undefined);
    }

    return [
      {
        id: firstPost.id,
        postId: `${clipOwnerId}_${videoId}`,
        releaseURL: `https://vk.com/clip${clipOwnerId}_${videoId}`,
        status: 'completed',
      },
    ];
  }

  async post(
    userId: string,
    accessToken: string,
    postDetails: PostDetails<VkDto>[]
  ): Promise<PostResponse[]> {
    const [firstPost] = postDetails;
    if (firstPost.settings?.post_type === 'clip') {
      return this.postClip(userId, accessToken, firstPost);
    }

    const target = this.resolveTarget(userId, firstPost.settings);

    // Upload media for the first post
    const mediaList = await this.uploadMedia(
      target.ownerId,
      accessToken,
      firstPost,
      target.groupId
    );

    const body = new FormData();
    body.append('message', firstPost.message);
    if (target.isCommunity) {
      body.append('owner_id', target.ownerId);
      body.append('from_group', firstPost.settings?.from_group === false ? '0' : '1');
    }

    if (mediaList.length) {
      body.append(
        'attachments',
        mediaList.map((p) => `${p.type}${p.ownerId}_${p.id}`).join(',')
      );
    }

    const all = await (
      await this.fetch(
        `https://api.vk.ru/method/wall.post?v=5.251&access_token=${accessToken}&client_id=${process.env.VK_ID}`,
        {
          method: 'POST',
          body,
        }
      )
    ).json();
    this.checkApiError(all);
    const { response } = all;
    this.requireReceipt(response?.post_id);

    return [
      {
        id: firstPost.id,
        postId: String(response?.post_id),
        releaseURL: target.isCommunity
          ? `https://vk.com/wall${target.ownerId}_${response?.post_id}`
          : `https://vk.com/feed?w=wall${userId}_${response?.post_id}`,
        status: 'completed',
      },
    ];
  }

  async comment(
    userId: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails<VkDto>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [commentPost] = postDetails;
    const target = this.resolveTarget(userId, commentPost.settings);

    // Upload media for the comment
    const mediaList = await this.uploadMedia(
      target.ownerId,
      accessToken,
      commentPost,
      target.groupId
    );

    const body = new FormData();
    body.append('message', commentPost.message);
    body.append('post_id', postId);
    if (target.isCommunity) {
      body.append('owner_id', target.ownerId);
    }

    if (mediaList.length) {
      body.append(
        'attachments',
        mediaList.map((p) => `${p.type}${p.ownerId}_${p.id}`).join(',')
      );
    }

    const all = await (
      await this.fetch(
        `https://api.vk.ru/method/wall.createComment?v=5.251&access_token=${accessToken}&client_id=${process.env.VK_ID}`,
        {
          method: 'POST',
          body,
        }
      )
    ).json();
    this.checkApiError(all);
    const { response } = all;
    this.requireReceipt(response?.comment_id);

    return [
      {
        id: commentPost.id,
        postId: String(response?.comment_id),
        releaseURL: target.isCommunity
          ? `https://vk.com/wall${target.ownerId}_${postId}`
          : `https://vk.com/feed?w=wall${userId}_${postId}`,
        status: 'completed',
      },
    ];
  }

  async analyticsSnapshot(id: string, accessToken: string) {
    const ownerId = String(id).trim();
    const isGroup = ownerId.startsWith('-');
    const url = isGroup
      ? `https://api.vk.ru/method/groups.getById?group_id=${encodeURIComponent(
          ownerId.slice(1)
        )}&fields=members_count&v=5.251&access_token=${encodeURIComponent(accessToken)}`
      : `https://api.vk.ru/method/users.get?user_ids=${encodeURIComponent(
          ownerId
        )}&fields=followers_count&v=5.251&access_token=${encodeURIComponent(accessToken)}`;
    const all = await (await fetch(url)).json();
    this.checkApiError(all);
    const count = isGroup
      ? Number(all?.response?.groups?.[0]?.members_count ?? all?.response?.[0]?.members_count)
      : Number(all?.response?.[0]?.followers_count);
    if (!Number.isFinite(count) || count < 0) return [];
    return [{ metric: 'Followers', value: Math.round(count) }];
  }

  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    const today = dayjs().format('YYYY-MM-DD');
    const sinceSec = dayjs().subtract(date, 'day').unix();
    try {
      const result: AnalyticsData[] = [];
      const snap = await this.analyticsSnapshot(id, accessToken);
      if (snap.length > 0) {
        result.push({
          label: 'Followers',
          percentageChange: null,
          data: [{ total: String(snap[0].value), date: today }],
        });
      }

      const wallRes = await (
        await fetch(
          `https://api.vk.ru/method/wall.get?owner_id=${encodeURIComponent(
            id
          )}&count=40&v=5.251&access_token=${encodeURIComponent(accessToken)}`,
          { signal: AbortSignal.timeout(10_000) }
        )
      ).json();
      this.checkApiError(wallRes);
      if (!wallRes?.error && Array.isArray(wallRes?.response?.items)) {
        const byDay = new Map<
          string,
          { views: number; hasViews: boolean; likes: number; comments: number; shares: number }
        >();
        for (const item of wallRes.response.items) {
          const ts = Number(item?.date);
          if (!Number.isFinite(ts) || ts < sinceSec) continue;
          const dayStr = dayjs.unix(ts).format('YYYY-MM-DD');
          const cur = byDay.get(dayStr) ?? {
            views: 0,
            hasViews: false,
            likes: 0,
            comments: 0,
            shares: 0,
          };
          const vCount = Number(item?.views?.count);
          if (Number.isFinite(vCount) && vCount >= 0) {
            cur.views += vCount;
            cur.hasViews = true;
          }
          cur.likes += Number(item?.likes?.count) || 0;
          cur.comments += Number(item?.comments?.count) || 0;
          cur.shares += Number(item?.reposts?.count) || 0;
          byDay.set(dayStr, cur);
        }

        const days = [...byDay.keys()].sort();
        if (days.some((d) => byDay.get(d)?.hasViews)) {
          result.push({
            label: 'Views',
            percentageChange: null,
            data: days
              .filter((d) => byDay.get(d)?.hasViews)
              .map((d) => ({ total: String(byDay.get(d)!.views), date: d })),
          });
        }
        if (days.length > 0) {
          result.push(
            {
              label: 'Likes',
              percentageChange: null,
              data: days.map((d) => ({ total: String(byDay.get(d)!.likes), date: d })),
            },
            {
              label: 'Comments',
              percentageChange: null,
              data: days.map((d) => ({ total: String(byDay.get(d)!.comments), date: d })),
            },
            {
              label: 'Shares',
              percentageChange: null,
              data: days.map((d) => ({ total: String(byDay.get(d)!.shares), date: d })),
            }
          );
        }
      }

      return normalizeAnalytics(result);
    } catch (err) {
      if (err instanceof RefreshToken) {
        throw err;
      }
      return [];
    }
  }

  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string,
    _fromDate: number
  ): Promise<AnalyticsData[]> {
    const today = dayjs().format('YYYY-MM-DD');
    try {
      const qualified = postId.includes('_') ? postId : `${integrationId}_${postId}`;
      const all = await (
        await fetch(
          `https://api.vk.ru/method/wall.getById?posts=${encodeURIComponent(
            qualified
          )}&v=5.251&access_token=${encodeURIComponent(accessToken)}`,
          { signal: AbortSignal.timeout(10_000) }
        )
      ).json();
      this.checkApiError(all);
      if (all?.error) return [];
      const item = Array.isArray(all?.response?.items)
        ? all.response.items[0]
        : Array.isArray(all?.response)
          ? all.response[0]
          : null;
      if (!item) return [];

      const result: AnalyticsData[] = [];
      const wallViews = item?.views?.count;
      const videoViews = item?.attachments?.find((a: any) => a?.type === 'video')?.video?.views;
      const bestViews =
        typeof wallViews === 'number' && typeof videoViews === 'number'
          ? Math.max(wallViews, videoViews)
          : typeof wallViews === 'number'
            ? wallViews
            : typeof videoViews === 'number'
              ? videoViews
              : undefined;

      if (bestViews !== undefined) {
        result.push({
          label: 'Views',
          percentageChange: null,
          data: [{ total: String(bestViews), date: today }],
        });
      }
      if (item?.likes?.count !== undefined) {
        result.push({
          label: 'Likes',
          percentageChange: null,
          data: [{ total: String(item.likes.count), date: today }],
        });
      }
      if (item?.comments?.count !== undefined) {
        result.push({
          label: 'Comments',
          percentageChange: null,
          data: [{ total: String(item.comments.count), date: today }],
        });
      }
      if (item?.reposts?.count !== undefined) {
        result.push({
          label: 'Shares',
          percentageChange: null,
          data: [{ total: String(item.reposts.count), date: today }],
        });
      }

      return normalizeAnalytics(result);
    } catch (err) {
      if (err instanceof RefreshToken) {
        throw err;
      }
      return [];
    }
  }
}
