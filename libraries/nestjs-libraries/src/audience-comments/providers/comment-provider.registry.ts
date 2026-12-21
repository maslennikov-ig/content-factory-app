import { Injectable } from '@nestjs/common';
import { COMMENT_PROVIDER_MATRIX, getCommentCapabilityMatrixEntry, YOUTUBE_COMMENT_RESTRICTION_REASON } from './comment-provider.matrix';
import { isYouTubeDataRestricted } from '../../integrations/youtube-data-policy';
import type {
  CommentCapabilityBlockerCode,
  CommentCapabilityMatrixEntry,
  ResolvedChannelCommentCapabilities,
} from '../audience-comments.types';
import type { CommentProviderAdapter, FetchLike } from './comment-provider.types';
import { YoutubeCommentAdapter } from './adapters/youtube.comment.adapter';
import { InstagramCommentAdapter } from './adapters/instagram.comment.adapter';
import { FacebookCommentAdapter } from './adapters/facebook.comment.adapter';
import { ThreadsCommentAdapter } from './adapters/threads.comment.adapter';
import { TelegramCommentAdapter } from './adapters/telegram.comment.adapter';
import { VkCommentAdapter } from './adapters/vk.comment.adapter';
import { LinkedinCommentAdapter } from './adapters/linkedin.comment.adapter';
import { XCommentAdapter } from './adapters/x.comment.adapter';
import { RedditCommentAdapter } from './adapters/reddit.comment.adapter';
import { BlueskyCommentAdapter } from './adapters/bluesky.comment.adapter';
import { MastodonCommentAdapter } from './adapters/mastodon.comment.adapter';
import { WordpressCommentAdapter } from './adapters/wordpress.comment.adapter';
import {
  DevToCommentAdapter,
  DiscordCommentAdapter,
  FarcasterCommentAdapter,
  GmbCommentAdapter,
  HashnodeCommentAdapter,
  LemmyCommentAdapter,
  ManualAssistCommentAdapter,
  MoltbookCommentAdapter,
  SlackCommentAdapter,
  WhopCommentAdapter,
} from './adapters/extended-providers.comment.adapters';

export function buildCommentProviderAdapters(
  fetchImpl: FetchLike = fetch
): Map<string, CommentProviderAdapter> {
  const adapters: CommentProviderAdapter[] = [
    new YoutubeCommentAdapter(fetchImpl),
    new InstagramCommentAdapter('instagram', fetchImpl),
    new InstagramCommentAdapter('instagram-standalone', fetchImpl),
    new FacebookCommentAdapter(fetchImpl),
    new ThreadsCommentAdapter(fetchImpl),
    new TelegramCommentAdapter(fetchImpl),
    new VkCommentAdapter(fetchImpl),
    new LinkedinCommentAdapter('linkedin-page', fetchImpl),
    new LinkedinCommentAdapter('linkedin', fetchImpl),
    new XCommentAdapter(fetchImpl),
    new RedditCommentAdapter(fetchImpl),
    new BlueskyCommentAdapter(fetchImpl),
    new MastodonCommentAdapter(fetchImpl),
    new WordpressCommentAdapter(fetchImpl),
    new DiscordCommentAdapter(fetchImpl),
    new SlackCommentAdapter(fetchImpl),
    new LemmyCommentAdapter(fetchImpl),
    new GmbCommentAdapter(fetchImpl),
    new DevToCommentAdapter(fetchImpl),
    new HashnodeCommentAdapter(fetchImpl),
    new FarcasterCommentAdapter(fetchImpl),
    new WhopCommentAdapter(fetchImpl),
    new MoltbookCommentAdapter(fetchImpl),
    new ManualAssistCommentAdapter('tiktok'),
    new ManualAssistCommentAdapter('pinterest'),
    new ManualAssistCommentAdapter('dribbble'),
    new ManualAssistCommentAdapter('medium'),
    new ManualAssistCommentAdapter('tumblr'),
    new ManualAssistCommentAdapter('skool'),
    new ManualAssistCommentAdapter('mewe'),
    new ManualAssistCommentAdapter('nostr'),
    new ManualAssistCommentAdapter('listmonk'),
    new ManualAssistCommentAdapter('twitch'),
    new ManualAssistCommentAdapter('kick'),
  ];

  return new Map(adapters.map((a) => [a.identifier, a]));
}

@Injectable()
export class CommentProviderRegistry {
  private readonly adapters: Map<string, CommentProviderAdapter>;

  constructor() {
    this.adapters = buildCommentProviderAdapters(fetch);
  }

  getAdapter(provider: string): CommentProviderAdapter {
    return (
      this.adapters.get(provider) ?? new ManualAssistCommentAdapter(provider)
    );
  }

  getMatrix(): CommentCapabilityMatrixEntry[] {
    return Object.keys(COMMENT_PROVIDER_MATRIX).map(getCommentCapabilityMatrixEntry);
  }

  resolveChannelCapabilities(integration: {
    id: string;
    providerIdentifier: string;
    name: string;
    disabled?: boolean | null;
    refreshNeeded?: boolean | null;
    token?: string | null;
    additionalSettings?: unknown;
  }, consent?: { ai: boolean; telegram: boolean; agents: boolean; aiGrantedAt?: Date | null }): ResolvedChannelCommentCapabilities {
    const dataRestricted = isYouTubeDataRestricted(integration.providerIdentifier);
    const aiAllowed = !dataRestricted || !!consent?.ai;
    const baseMatrix = getCommentCapabilityMatrixEntry(integration.providerIdentifier);
    const matrix = dataRestricted && aiAllowed
      ? { ...baseMatrix, supportsSemiAutoMode: true, statusLabelRu: 'Черновики с ручным согласованием (API)' }
      : baseMatrix;
    const missingPermissions: string[] = [];
    let readiness: CommentCapabilityBlockerCode = matrix.defaultBlocker;
    let readinessReasonRu = matrix.statusLabelRu;

    if (!matrix.applicable) {
      readiness = 'not_applicable_channel_type';
      readinessReasonRu = matrix.statusLabelRu;
    } else if (integration.disabled || !integration.token) {
      readiness = 'disconnected';
      readinessReasonRu = 'Канал отключён или отсутствует токен доступа.';
    } else if (integration.refreshNeeded) {
      readiness = 'token_expired';
      readinessReasonRu = 'Требуется переподключение канала (срок токена истёк).';
    } else if (matrix.defaultBlocker === 'unsupported_by_provider_api') {
      readiness = 'unsupported_by_provider_api';
      readinessReasonRu = matrix.limitations[0] ?? 'Официальный API платформы не поддерживает комментарии.';
    } else if (matrix.defaultBlocker === 'pending_provider_approval') {
      readiness = 'pending_provider_approval';
      readinessReasonRu = matrix.autoModePolicyNote ?? matrix.reviewRequirement;
    }

    const connected = Boolean(!integration.disabled && integration.token && !integration.refreshNeeded);

    return {
      integrationId: integration.id,
      provider: integration.providerIdentifier,
      dataRestricted,
      aiAllowed,
      telegramAllowed: !dataRestricted || !!consent?.telegram,
      agentsAllowed: !dataRestricted || !!consent?.agents,
      aiGrantedAt: consent?.aiGrantedAt ?? null,
      displayName: matrix.displayName,
      channelName: integration.name,
      connected,
      readiness,
      readinessReasonRu,
      availableModes: {
        MANUAL: {
          available: matrix.applicable && matrix.supportsManualMode,
          reasonRu: !matrix.applicable
            ? 'Неприменимо к данному типу канала.'
            : !matrix.supportsManualMode
            ? 'Недоступно для этой площадки.'
            : !matrix.supportsRead
            ? 'Доступна ручная подготовка черновика и переход на площадку.'
            : undefined,
        },
        SEMI_AUTOMATIC: {
          available: matrix.applicable && matrix.supportsSemiAutoMode && connected,
          reasonRu: !matrix.applicable
            ? 'Неприменимо к данному типу канала.'
            : !matrix.supportsSemiAutoMode
            ? dataRestricted ? YOUTUBE_COMMENT_RESTRICTION_REASON : matrix.autoModePolicyNote ?? 'Платформа не позволяет автоматически читать и/или отправлять ответы.'
            : !connected
            ? readinessReasonRu
            : undefined,
        },
        AUTOMATIC: {
          available: matrix.applicable && matrix.supportsAutoMode && connected,
          reasonRu: !matrix.applicable
            ? 'Неприменимо к данному типу канала.'
            : !matrix.supportsAutoMode
            ? matrix.autoModePolicyNote ?? 'Автоматический режим ограничен правилами или API площадки.'
            : !connected
            ? readinessReasonRu
            : undefined,
        },
      },
      matrix,
      missingPermissions,
    };
  }
}
