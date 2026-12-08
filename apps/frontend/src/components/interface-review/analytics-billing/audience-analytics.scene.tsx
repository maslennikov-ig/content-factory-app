import {
  defineInterfaceReviewScene,
  InterfaceReviewFrame,
  type InterfaceReviewContext,
} from '../fixture-contract';
import type {
  EvaluatedResultsPost,
  EvaluatedResultsRelease,
  ResultsInsightsModel,
  ResultsOverviewResponse,
} from '../../platform-analytics/results.model';
import { ResultsDashboardView } from '../../platform-analytics/results.dashboard.view';
import { scene as postsScene } from './production-analytics.scene';

export const scene = defineInterfaceReviewScene({
  id: 'analytics-billing/audience',
  states: [
    'loading',
    'empty',
    'default',
    'selected',
    'error',
    'disabled',
    'long-content',
  ],
  fixture: {
    channels: [
      {
        id: 'channel-synthetic-1',
        name: 'Synthetic newsroom',
        platform: 'linkedin-page',
        picture: null,
        status: 'connected' as const,
        followers: 6400,
        followersDelta: 120,
        periodViewsOrReach: 18500,
        periodInteractions: 920,
        publishedCount: 6,
        baselineStatus: 'ready' as const,
        lastSyncedAt: '2026-09-09T08:00:00.000Z',
      },
      {
        id: 'channel-synthetic-2',
        name: 'Synthetic archive',
        platform: 'telegram',
        picture: null,
        status: 'disabled' as const,
        followers: null,
        followersDelta: null,
        periodViewsOrReach: null,
        periodInteractions: null,
        publishedCount: 0,
        baselineStatus: 'collecting' as const,
        lastSyncedAt: null,
      },
    ],
    exclusions: {
      success: 'Results releases view is read-only and has no transient success state.',
      restricted:
        'Workspace authorization refusal is covered by resolveResultsSurfaceState.',
    },
  },
});

export function Scene({ context }: { context: InterfaceReviewContext }) {
  const isDisabled = context.state === 'disabled';
  const isEmpty = context.state === 'empty';

  const channels = isDisabled
    ? [scene.fixture.channels[1]]
    : isEmpty
      ? []
      : scene.fixture.channels;

  return (
    <InterfaceReviewFrame scene={scene} context={context}>
      <ResultsDashboardView
        state={
          context.state as
            | 'loading'
            | 'empty'
            | 'default'
            | 'selected'
            | 'error'
            | 'disabled'
            | 'long-content'
        }
        locale={context.locale}
        days={30}
        mode="releases"
        overview={
          {
            ...postsScene.fixture.overview,
            channels,
            totals: isDisabled
              ? {
                  viewsOrReach: null,
                  engagements: null,
                  linkClicks: 0,
                  followersTotal: null,
                  followersDelta: null,
                  publishedPosts: 0,
                  comparablePosts: 0,
                  aboveNormPosts: 0,
                  aboveNormShare: null,
                }
              : {
                  ...postsScene.fixture.overview.totals,
                  followersTotal: 6400,
                  followersDelta: 120,
                },
            health: {
              requiresAttention: isDisabled,
              failedPostsCount: 0,
              failureReasons: [],
              reconnectChannels: [],
              disabledChannels: isDisabled
                ? [
                    {
                      id: 'channel-synthetic-2',
                      name: 'Synthetic archive',
                      platform: 'telegram',
                    },
                  ]
                : [],
            },
          } as unknown as ResultsOverviewResponse
        }
        posts={
          (isDisabled || isEmpty
            ? []
            : postsScene.fixture.posts) as unknown as readonly EvaluatedResultsPost[]
        }
        releases={
          (isDisabled || isEmpty
            ? []
            : postsScene.fixture.releases) as unknown as readonly EvaluatedResultsRelease[]
        }
        insights={
          (isDisabled || isEmpty
            ? null
            : postsScene.fixture.insights) as unknown as ResultsInsightsModel | null
        }
        selection={
          context.state === 'selected'
            ? {
                kind: 'release',
                release: postsScene.fixture
                  .releases[0] as unknown as EvaluatedResultsRelease,
              }
            : undefined
        }
        onRetry={() => undefined}
      />
    </InterfaceReviewFrame>
  );
}
