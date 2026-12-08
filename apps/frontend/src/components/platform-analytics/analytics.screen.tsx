'use client';

import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { useInterfaceLanguage } from '@contentfactory/react/translation/use-interface-language';
import {
  ResultsDashboardView,
  resolveResultsSurfaceState,
} from './results.dashboard.view';
import { resolveResultsLocale } from './results.copy';
import type { EvergreenWindowMode } from './results.insights';
import type { ResultsInspectorSelection } from './results.inspector';
import type {
  EvaluatedResultsPost,
  EvaluatedResultsRelease,
  ReleaseMergeSuggestion,
  ResultsFormat,
  ResultsInsightsModel,
  ResultsOverviewResponse,
} from './results.model';
import type {
  ResultsTableFiltersState,
  ResultsTableMode,
} from './results.table';

const INITIAL_FILTERS: ResultsTableFiltersState = {
  platform: '',
  format: '',
  verdict: '',
  tag: '',
  integrationId: '',
  search: '',
};

interface PostsApiResponse {
  posts: EvaluatedResultsPost[];
  facets: {
    platforms: string[];
    formats: ResultsFormat[];
    tags: string[];
    channels: Array<{ id: string; name: string; platform: string }>;
  };
}

interface ReleasesApiResponse {
  releases: EvaluatedResultsRelease[];
  suggestions: ReleaseMergeSuggestion[];
}

export const AnalyticsScreen = () => {
  const fetch = useFetch();
  const router = useRouter();
  const language = useInterfaceLanguage();
  const locale = resolveResultsLocale(language);

  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [mode, setMode] = useState<ResultsTableMode>('posts');
  const [filters, setFilters] =
    useState<ResultsTableFiltersState>(INITIAL_FILTERS);
  const [evergreenWindow, setEvergreenWindow] =
    useState<EvergreenWindowMode>('60_90');
  const [selection, setSelection] =
    useState<ResultsInspectorSelection | null>(null);

  const [syncingChannelId, setSyncingChannelId] = useState<string | null>(null);
  const [creatingPieceId, setCreatingPieceId] = useState<string | null>(null);
  const [mergingRelease, setMergingRelease] = useState(false);
  const [unlinkingPost, setUnlinkingPost] = useState(false);

  const postsQueryString = useMemo(() => {
    const params = new URLSearchParams();
    params.set('days', String(days));
    if (filters.integrationId) params.set('integrationId', filters.integrationId);
    if (filters.platform) params.set('platform', filters.platform);
    if (filters.format) params.set('format', filters.format);
    if (filters.tag) params.set('tag', filters.tag);
    if (filters.verdict) params.set('verdict', filters.verdict);
    if (filters.search.trim()) params.set('search', filters.search.trim());
    return params.toString();
  }, [days, filters]);

  const insightsQueryString = useMemo(() => {
    const params = new URLSearchParams();
    params.set('days', String(days));
    params.set('minAgeDays', '60');
    if (evergreenWindow === '60_90') {
      params.set('maxAgeDays', '90');
    }
    return params.toString();
  }, [days, evergreenWindow]);

  const fetchJson = useCallback(
    async <T,>(url: string): Promise<T> => {
      const response = await fetch(url);
      if (!response.ok) {
        const err = new Error(`HTTP_${response.status}`) as Error & {
          status?: number;
        };
        err.status = response.status;
        throw err;
      }
      return response.json() as Promise<T>;
    },
    [fetch]
  );

  const overviewSwr = useSWR<ResultsOverviewResponse>(
    `/analytics/overview?days=${days}`,
    fetchJson
  );

  const postsSwr = useSWR<PostsApiResponse>(
    `/analytics/posts?${postsQueryString}`,
    fetchJson
  );

  const releasesSwr = useSWR<ReleasesApiResponse>(
    `/analytics/releases?${postsQueryString}`,
    fetchJson
  );

  const insightsSwr = useSWR<ResultsInsightsModel>(
    `/analytics/insights?${insightsQueryString}`,
    fetchJson
  );

  const revalidateAll = useCallback(async () => {
    await Promise.all([
      overviewSwr.mutate(),
      postsSwr.mutate(),
      releasesSwr.mutate(),
      insightsSwr.mutate(),
    ]);
  }, [overviewSwr, postsSwr, releasesSwr, insightsSwr]);

  const handleSyncChannel = useCallback(
    async (channelId: string) => {
      setSyncingChannelId(channelId);
      try {
        await fetch(`/analytics/channels/${encodeURIComponent(channelId)}/sync`, {
          method: 'POST',
        });
        await revalidateAll();
      } finally {
        setSyncingChannelId(null);
      }
    },
    [fetch, revalidateAll]
  );

  const handleCreatePiece = useCallback(
    async (target: { trackedPostId?: string; releaseGroupId?: string }) => {
      const busyKey = target.trackedPostId || target.releaseGroupId || 'busy';
      setCreatingPieceId(busyKey);
      try {
        const response = await fetch('/analytics/republish-piece', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...target,
            language: locale,
          }),
        });
        if (response.ok) {
          const created = (await response.json()) as {
            pieceId?: string;
            path?: string;
          };
          await revalidateAll();
          if (created.path) {
            router.push(created.path);
          }
        }
      } finally {
        setCreatingPieceId(null);
      }
    },
    [fetch, locale, revalidateAll, router]
  );

  const handleMergePosts = useCallback(
    async (input: {
      trackedPostIds: string[];
      releaseGroupId?: string | null;
      title?: string | null;
    }) => {
      setMergingRelease(true);
      try {
        await fetch('/analytics/releases/merge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
        await revalidateAll();
      } finally {
        setMergingRelease(false);
      }
    },
    [fetch, revalidateAll]
  );

  const handleUnlinkPost = useCallback(
    async (trackedPostId: string) => {
      setUnlinkingPost(true);
      try {
        await fetch('/analytics/releases/unlink', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trackedPostId }),
        });
        setSelection(null);
        await revalidateAll();
      } finally {
        setUnlinkingPost(false);
      }
    },
    [fetch, revalidateAll]
  );

  const isRestricted =
    (overviewSwr.error as { status?: number } | undefined)?.status === 401 ||
    (overviewSwr.error as { status?: number } | undefined)?.status === 403;

  const surfaceState = resolveResultsSurfaceState({
    isLoading: overviewSwr.isLoading && !overviewSwr.data,
    error: overviewSwr.error,
    restricted: isRestricted,
    overview: overviewSwr.data ?? null,
    selectedId: selection
      ? selection.kind === 'release'
        ? selection.release.id
        : selection.post.id
      : null,
  });

  return (
    <ResultsDashboardView
      state={surfaceState}
      locale={language}
      days={days}
      onDaysChange={setDays}
      overview={overviewSwr.data ?? null}
      posts={postsSwr.data?.posts ?? []}
      releases={releasesSwr.data?.releases ?? []}
      mergeSuggestions={releasesSwr.data?.suggestions ?? []}
      insights={insightsSwr.data ?? null}
      mode={mode}
      onModeChange={setMode}
      filters={filters}
      onFiltersChange={(patch) =>
        setFilters((prev) => ({ ...prev, ...patch }))
      }
      onResetFilters={() => setFilters(INITIAL_FILTERS)}
      availablePlatforms={postsSwr.data?.facets.platforms}
      availableFormats={postsSwr.data?.facets.formats}
      availableTags={postsSwr.data?.facets.tags}
      evergreenWindow={evergreenWindow}
      onEvergreenWindowChange={setEvergreenWindow}
      selection={selection}
      onSelectionChange={setSelection}
      syncingChannelId={syncingChannelId}
      onSyncChannel={handleSyncChannel}
      creatingPieceId={creatingPieceId}
      onCreatePiece={handleCreatePiece}
      mergingRelease={mergingRelease}
      onMergePosts={handleMergePosts}
      unlinkingPost={unlinkingPost}
      onUnlinkPost={handleUnlinkPost}
      onRetry={() => {
        void revalidateAll();
      }}
    />
  );
};
