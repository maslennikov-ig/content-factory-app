'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { useUser } from '@contentfactory/frontend/components/layout/user.context';
import { isOrganizationEditor } from '@contentfactory/nestjs-libraries/user/organization.roles';
import { useToaster } from '@contentfactory/react/toaster/toaster';
import { useInterfaceLanguage } from '@contentfactory/react/translation/use-interface-language';
import {
  ResultsDashboardView,
  resolveResultsSurfaceState,
} from './results.dashboard.view';
import { resolveResultsLocale, resultsCopyFor } from './results.copy';
import type { EvergreenWindowMode } from './results.insights';
import type { ResultsInspectorSelection } from './results.inspector';
import {
  hasStaleConnectedChannel,
  type EvaluatedResultsPost,
  type EvaluatedResultsRelease,
  type ReleaseMergeSuggestion,
  type ResultsFailedPostItem,
  type ResultsFormat,
  type ResultsInsightsModel,
  type ResultsOverviewResponse,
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
  const user = useUser();
  const toaster = useToaster();
  const canEdit = isOrganizationEditor(user?.role);
  const language = useInterfaceLanguage();
  const locale = resolveResultsLocale(language);
  const copy = useMemo(() => resultsCopyFor(locale), [locale]);

  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [mode, setMode] = useState<ResultsTableMode>('posts');
  const [filters, setFilters] =
    useState<ResultsTableFiltersState>(INITIAL_FILTERS);
  const [evergreenWindow, setEvergreenWindow] =
    useState<EvergreenWindowMode>('60_90');
  const [rawSelection, setRawSelection] =
    useState<ResultsInspectorSelection | null>(null);

  const [syncingChannelId, setSyncingChannelId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [autoSyncing, setAutoSyncing] = useState(false);
  const autoSyncAttemptedRef = useRef(false);
  const [creatingPieceId, setCreatingPieceId] = useState<string | null>(null);
  const [mergingRelease, setMergingRelease] = useState(false);
  const [unlinkingPost, setUnlinkingPost] = useState(false);
  const [dismissingFailedPostId, setDismissingFailedPostId] = useState<
    string | null
  >(null);
  const [dismissingAllFailed, setDismissingAllFailed] = useState(false);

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

  const hasTableFilter = Boolean(
    filters.integrationId ||
      filters.platform ||
      filters.format ||
      filters.tag ||
      filters.verdict ||
      filters.search.trim()
  );

  const unfilteredPostsSwr = useSWR<PostsApiResponse>(
    hasTableFilter ? `/analytics/posts?days=${days}&limit=100` : null,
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

  const allWindowPosts =
    unfilteredPostsSwr.data?.posts ?? postsSwr.data?.posts ?? [];

  const selection = useMemo<ResultsInspectorSelection | null>(() => {
    if (!rawSelection) return null;
    if (rawSelection.kind === 'post') {
      const fresh =
        postsSwr.data?.posts.find((p) => p.id === rawSelection.post.id) ??
        allWindowPosts.find((p) => p.id === rawSelection.post.id) ??
        rawSelection.post;
      return { kind: 'post', post: fresh };
    }
    const freshRelease =
      releasesSwr.data?.releases.find(
        (r) => r.id === rawSelection.release.id
      ) ?? rawSelection.release;
    return { kind: 'release', release: freshRelease };
  }, [
    allWindowPosts,
    postsSwr.data?.posts,
    rawSelection,
    releasesSwr.data?.releases,
  ]);

  const revalidateAll = useCallback(async () => {
    await Promise.all([
      overviewSwr.mutate(),
      postsSwr.mutate(),
      unfilteredPostsSwr.mutate(),
      releasesSwr.mutate(),
      insightsSwr.mutate(),
    ]);
  }, [
    insightsSwr,
    overviewSwr,
    postsSwr,
    releasesSwr,
    unfilteredPostsSwr,
  ]);

  const handleSyncChannel = useCallback(
    async (channelId: string) => {
      setSyncingChannelId(channelId);
      try {
        const response = await fetch(
          `/analytics/channels/${encodeURIComponent(channelId)}/sync`,
          {
            method: 'POST',
          }
        );
        if (!response.ok) {
          toaster.show(copy.states.errorTitle, 'warning');
          return;
        }
        await revalidateAll();
      } catch {
        toaster.show(copy.states.errorTitle, 'warning');
      } finally {
        setSyncingChannelId(null);
      }
    },
    [copy.states.errorTitle, fetch, revalidateAll, toaster]
  );

  const handleSyncAll = useCallback(async () => {
    setSyncingAll(true);
    try {
      const response = await fetch('/analytics/channels/sync-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ onlyStale: false }),
      });
      if (!response.ok) {
        toaster.show(copy.states.errorTitle, 'warning');
        return;
      }
      const data = (await response.json().catch(() => null)) as {
        rateLimitedChannels?: number;
      } | null;
      if ((data?.rateLimitedChannels ?? 0) > 0) {
        toaster.show(copy.channels.syncAllRateLimitedToast, 'warning');
      }
      await revalidateAll();
    } catch {
      toaster.show(copy.states.errorTitle, 'warning');
    } finally {
      setSyncingAll(false);
    }
  }, [
    copy.channels.syncAllRateLimitedToast,
    copy.states.errorTitle,
    fetch,
    revalidateAll,
    toaster,
  ]);

  useEffect(() => {
    if (!canEdit || !overviewSwr.data || autoSyncAttemptedRef.current) {
      return;
    }
    const refMs = Date.parse(overviewSwr.data.period.to) || Date.now();
    if (!hasStaleConnectedChannel(overviewSwr.data.channels, refMs)) {
      return;
    }
    autoSyncAttemptedRef.current = true;
    let cancelled = false;
    setAutoSyncing(true);
    void (async () => {
      try {
        const response = await fetch('/analytics/channels/sync-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ onlyStale: true }),
        });
        if (!response.ok || cancelled) return;
        const data = (await response.json().catch(() => null)) as {
          syncedChannels?: number;
        } | null;
        if (!cancelled && (data?.syncedChannels ?? 0) > 0) {
          await revalidateAll();
        }
      } catch {
        // Silent background refresh on visit; keep existing snapshot data without warning toast
      } finally {
        if (!cancelled) {
          setAutoSyncing(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canEdit, fetch, overviewSwr.data, revalidateAll]);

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
        if (!response.ok) {
          toaster.show(copy.states.errorTitle, 'warning');
          return;
        }
        const created = (await response.json()) as {
          pieceId?: string;
          path?: string;
        };
        await revalidateAll();
        if (created.path) {
          router.push(created.path);
        }
      } catch {
        toaster.show(copy.states.errorTitle, 'warning');
      } finally {
        setCreatingPieceId(null);
      }
    },
    [copy.states.errorTitle, fetch, locale, revalidateAll, router, toaster]
  );

  const handleMergePosts = useCallback(
    async (input: {
      trackedPostIds: string[];
      releaseGroupId?: string | null;
      title?: string | null;
    }) => {
      setMergingRelease(true);
      try {
        const response = await fetch('/analytics/releases/merge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
        if (!response.ok) {
          toaster.show(copy.states.errorTitle, 'warning');
          return;
        }
        await revalidateAll();
      } catch {
        toaster.show(copy.states.errorTitle, 'warning');
      } finally {
        setMergingRelease(false);
      }
    },
    [copy.states.errorTitle, fetch, revalidateAll, toaster]
  );

  const handleUnlinkPost = useCallback(
    async (trackedPostId: string) => {
      setUnlinkingPost(true);
      try {
        const response = await fetch('/analytics/releases/unlink', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trackedPostId }),
        });
        if (!response.ok) {
          toaster.show(copy.states.errorTitle, 'warning');
          return;
        }
        await revalidateAll();
        if (
          rawSelection?.kind === 'release' &&
          rawSelection.release.adaptations.length <= 1
        ) {
          setRawSelection(null);
        }
      } catch {
        toaster.show(copy.states.errorTitle, 'warning');
      } finally {
        setUnlinkingPost(false);
      }
    },
    [copy.states.errorTitle, fetch, rawSelection, revalidateAll, toaster]
  );

  const handleDismissFailedPost = useCallback(
    async (post: ResultsFailedPostItem) => {
      if (!canEdit) return;
      setDismissingFailedPostId(post.id);
      try {
        const response = await fetch(
          `/posts/${encodeURIComponent(post.group)}`,
          { method: 'DELETE' }
        );
        if (!response.ok) {
          toaster.show(copy.health.dismissFailedErrorToast, 'warning');
          return;
        }
        await revalidateAll();
        toaster.show(copy.health.dismissPostSuccessToast, 'success');
      } catch {
        toaster.show(copy.health.dismissFailedErrorToast, 'warning');
      } finally {
        setDismissingFailedPostId(null);
      }
    },
    [
      canEdit,
      copy.health.dismissFailedErrorToast,
      copy.health.dismissPostSuccessToast,
      fetch,
      revalidateAll,
      toaster,
    ]
  );

  const handleDismissAllFailedPosts = useCallback(async () => {
    if (!canEdit) return;
    const failed = overviewSwr.data?.health.failedPosts ?? [];
    const groups = [...new Set(failed.map((item) => item.group).filter(Boolean))];
    if (groups.length === 0) return;

    setDismissingAllFailed(true);
    let succeeded = 0;
    let failedCount = 0;
    try {
      const chunkSize = 5;
      for (let i = 0; i < groups.length; i += chunkSize) {
        const slice = groups.slice(i, i + chunkSize);
        const results = await Promise.allSettled(
          slice.map(async (group) => {
            const response = await fetch(`/posts/${encodeURIComponent(group)}`, {
              method: 'DELETE',
            });
            if (!response.ok) {
              throw new Error(`HTTP_${response.status}`);
            }
          })
        );
        for (const r of results) {
          if (r.status === 'fulfilled') succeeded += 1;
          else failedCount += 1;
        }
      }
      await revalidateAll();
      if (failedCount > 0) {
        toaster.show(copy.health.dismissFailedErrorToast, 'warning');
      } else {
        toaster.show(copy.health.dismissAllSuccessToast(succeeded), 'success');
      }
    } catch {
      toaster.show(copy.health.dismissFailedErrorToast, 'warning');
    } finally {
      setDismissingAllFailed(false);
    }
  }, [
    canEdit,
    copy.health.dismissAllSuccessToast,
    copy.health.dismissFailedErrorToast,
    fetch,
    overviewSwr.data?.health.failedPosts,
    revalidateAll,
    toaster,
  ]);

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
      unfilteredPosts={allWindowPosts}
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
      onSelectionChange={setRawSelection}
      syncingChannelId={syncingChannelId}
      onSyncChannel={canEdit ? handleSyncChannel : undefined}
      syncingAll={syncingAll}
      autoSyncing={autoSyncing}
      onSyncAll={canEdit ? handleSyncAll : undefined}
      creatingPieceId={creatingPieceId}
      onCreatePiece={canEdit ? handleCreatePiece : undefined}
      mergingRelease={mergingRelease}
      onMergePosts={canEdit ? handleMergePosts : undefined}
      unlinkingPost={unlinkingPost}
      onUnlinkPost={canEdit ? handleUnlinkPost : undefined}
      dismissingFailedPostId={dismissingFailedPostId}
      dismissingAllFailed={dismissingAllFailed}
      onDismissFailedPost={canEdit ? handleDismissFailedPost : undefined}
      onDismissAllFailedPosts={canEdit ? handleDismissAllFailedPosts : undefined}
      onRetry={() => {
        void revalidateAll();
      }}
    />
  );
};
