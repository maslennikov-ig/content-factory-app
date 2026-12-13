'use client';

import { useState } from 'react';
import { ResultsDashboardView } from '../../platform-analytics/results.dashboard.view';
import type {
  EvaluatedResultsPost,
  EvaluatedResultsRelease,
  ResultsInsightsModel,
  ResultsOverviewResponse,
} from '../../platform-analytics/results.model';

export function ProductionAnalyticsReviewClient({
  state,
  locale,
  overview,
  posts,
  releases,
  insights,
}: {
  state:
    | 'loading'
    | 'empty'
    | 'default'
    | 'selected'
    | 'error'
    | 'long-content';
  locale: string;
  overview: ResultsOverviewResponse;
  posts: readonly EvaluatedResultsPost[];
  releases: readonly EvaluatedResultsRelease[];
  insights: ResultsInsightsModel;
}) {
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const failedPosts = (overview.health.failedPosts ?? []).filter(
    (item) => !dismissedIds.includes(item.id)
  );
  const nextOverview: ResultsOverviewResponse = {
    ...overview,
    health: {
      ...overview.health,
      failedPostsCount: failedPosts.length,
      failedPosts,
      requiresAttention:
        failedPosts.length > 0 ||
        overview.health.reconnectChannels.length > 0 ||
        overview.health.disabledChannels.length > 0,
    },
  };

  return (
    <ResultsDashboardView
      state={state}
      locale={locale}
      days={30}
      overview={nextOverview}
      posts={posts}
      releases={releases}
      insights={insights}
      onDismissFailedPost={(post) =>
        setDismissedIds((prev) => [...prev, post.id])
      }
      onDismissAllFailedPosts={() =>
        setDismissedIds((prev) => [
          ...prev,
          ...failedPosts.map((item) => item.id),
        ])
      }
      onRetry={() => undefined}
    />
  );
}
