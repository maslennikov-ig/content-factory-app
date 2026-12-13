'use client';

import { useState } from 'react';
import { Button } from '@contentfactory/react/form/button';
import { ButtonLink } from '@contentfactory/react/form/button-link';
import { Hint, PageHeader, Panel } from '@contentfactory/react/layout';
import { PlatformBadge } from '@contentfactory/react/platform/platform.badge';
import {
  AssistantContextAction,
  useAssistantWorkspace,
} from '@contentfactory/frontend/components/agents/assistant.workspace-context';
import { ConfirmButton } from '@contentfactory/frontend/components/ui/confirm-button';
import { Disclosure } from '@contentfactory/frontend/components/ui/disclosure';
import { Metric } from '@contentfactory/frontend/components/ui/metric';
import { Segmented } from '@contentfactory/frontend/components/ui/segmented';
import {
  EmptyState,
  ErrorState,
  RestrictedState,
  SkeletonRows,
  Status,
} from '@contentfactory/frontend/components/ui/surface';
import {
  ResultsDailyTrendChart,
  type ResultsChartMetricKey,
} from './results.charts';
import { resultsCopyFor, resolveResultsLocale } from './results.copy';
import {
  ResultsInsightsSection,
  type EvergreenWindowMode,
} from './results.insights';
import {
  ResultsInspectorPanel,
  type ResultsInspectorSelection,
} from './results.inspector';
import {
  buildCalendarWeekHref,
  formatFailedPostDateTime,
  formatMetricNumber,
  formatPercentValue,
  formatPlatformDisplayName,
  formatRelativeSyncTime,
  formatSignedDelta,
  getLatestChannelSyncAt,
  resolveResultsSurfaceState,
  type EvaluatedResultsPost,
  type EvaluatedResultsRelease,
  type ReleaseMergeSuggestion,
  type ResultsChannelStripItem,
  type ResultsFailedPostItem,
  type ResultsFormat,
  type ResultsInsightsModel,
  type ResultsOverviewResponse,
  type ResultsSurfaceState,
} from './results.model';
import {
  ResultsPerformanceTable,
  type ResultsTableFiltersState,
  type ResultsTableMode,
} from './results.table';

export { resolveResultsSurfaceState };

const DEFAULT_FILTERS: ResultsTableFiltersState = {
  platform: '',
  format: '',
  verdict: '',
  tag: '',
  integrationId: '',
  search: '',
};

function ChannelStatusBadge({
  status,
  label,
}: {
  status: ResultsChannelStripItem['status'];
  label: string;
}) {
  const tone =
    status === 'connected'
      ? 'accent'
      : status === 'needs_reconnect'
        ? 'danger'
        : status === 'disabled'
          ? 'warning'
          : 'info';
  return (
    <Status tone={tone} density="dense" data-channel-status={status}>
      {label}
    </Status>
  );
}

export interface ResultsDashboardViewProps {
  state: ResultsSurfaceState;
  locale?: string | null;
  days: 7 | 30 | 90;
  onDaysChange?: (days: 7 | 30 | 90) => void;
  overview: ResultsOverviewResponse | null;
  posts: readonly EvaluatedResultsPost[];
  unfilteredPosts?: readonly EvaluatedResultsPost[];
  releases: readonly EvaluatedResultsRelease[];
  mergeSuggestions?: readonly ReleaseMergeSuggestion[];
  insights: ResultsInsightsModel | null;
  mode?: ResultsTableMode;
  onModeChange?: (mode: ResultsTableMode) => void;
  filters?: ResultsTableFiltersState;
  onFiltersChange?: (patch: Partial<ResultsTableFiltersState>) => void;
  onResetFilters?: () => void;
  availablePlatforms?: readonly string[];
  availableFormats?: readonly ResultsFormat[];
  availableTags?: readonly string[];
  evergreenWindow?: EvergreenWindowMode;
  onEvergreenWindowChange?: (mode: EvergreenWindowMode) => void;
  selection?: ResultsInspectorSelection | null;
  onSelectionChange?: (next: ResultsInspectorSelection | null) => void;
  syncingChannelId?: string | null;
  onSyncChannel?: (channelId: string) => void;
  syncingAll?: boolean;
  autoSyncing?: boolean;
  onSyncAll?: () => void;
  creatingPieceId?: string | null;
  onCreatePiece?: (target: {
    trackedPostId?: string;
    releaseGroupId?: string;
  }) => void;
  mergingRelease?: boolean;
  onMergePosts?: (input: {
    trackedPostIds: string[];
    releaseGroupId?: string | null;
    title?: string | null;
  }) => void;
  unlinkingPost?: boolean;
  onUnlinkPost?: (trackedPostId: string) => void;
  dismissingFailedPostId?: string | null;
  dismissingAllFailed?: boolean;
  onDismissFailedPost?: (post: ResultsFailedPostItem) => void;
  onDismissAllFailedPosts?: () => void;
  onRetry?: () => void;
}

export function ResultsDashboardView({
  state,
  locale: rawLocale,
  days,
  onDaysChange,
  overview,
  posts,
  unfilteredPosts,
  releases,
  mergeSuggestions = [],
  insights,
  mode: controlledMode,
  onModeChange,
  filters: controlledFilters,
  onFiltersChange,
  onResetFilters,
  availablePlatforms,
  availableFormats,
  availableTags,
  evergreenWindow: controlledEvergreenWindow,
  onEvergreenWindowChange,
  selection: controlledSelection,
  onSelectionChange,
  syncingChannelId,
  onSyncChannel,
  syncingAll,
  autoSyncing,
  onSyncAll,
  creatingPieceId,
  onCreatePiece,
  mergingRelease,
  onMergePosts,
  unlinkingPost,
  onUnlinkPost,
  dismissingFailedPostId,
  dismissingAllFailed,
  onDismissFailedPost,
  onDismissAllFailedPosts,
  onRetry,
}: ResultsDashboardViewProps) {
  const locale = resolveResultsLocale(rawLocale);
  const t = resultsCopyFor(locale);
  const assistantWorkspace = useAssistantWorkspace();

  const [localMode, setLocalMode] = useState<ResultsTableMode>('posts');
  const [localFilters, setLocalFilters] =
    useState<ResultsTableFiltersState>(DEFAULT_FILTERS);
  const [localEvergreenWindow, setLocalEvergreenWindow] =
    useState<EvergreenWindowMode>('60_90');
  const [localSelection, setLocalSelection] =
    useState<ResultsInspectorSelection | null>(null);
  const [chartMetric, setChartMetric] =
    useState<ResultsChartMetricKey>('views');

  const mode = controlledMode ?? localMode;
  const handleModeChange = (next: ResultsTableMode) => {
    setLocalMode(next);
    onModeChange?.(next);
  };

  const filters = controlledFilters ?? localFilters;
  const handleFiltersChange = (patch: Partial<ResultsTableFiltersState>) => {
    setLocalFilters((prev) => ({ ...prev, ...patch }));
    onFiltersChange?.(patch);
  };
  const handleResetFilters = () => {
    setLocalFilters(DEFAULT_FILTERS);
    onResetFilters?.();
  };

  const evergreenWindow = controlledEvergreenWindow ?? localEvergreenWindow;
  const handleEvergreenWindowChange = (next: EvergreenWindowMode) => {
    setLocalEvergreenWindow(next);
    onEvergreenWindowChange?.(next);
  };

  const activeSelection =
    controlledSelection !== undefined
      ? controlledSelection
      : state === 'selected' && !localSelection && posts[0]
        ? { kind: 'post' as const, post: posts[0] }
        : localSelection;

  const handleSelect = (next: ResultsInspectorSelection | null) => {
    setLocalSelection(next);
    onSelectionChange?.(next);
  };

  if (state === 'loading') {
    return (
      <section
        aria-label={t.title}
        aria-busy="true"
        data-analytics-view="results"
        data-results-state="loading"
        className="flex min-h-0 flex-1 flex-col gap-[24px] bg-cf-canvas cf-page-pad text-cf-ink"
      >
        <SkeletonRows rows={6} label={t.states.loadingLabel} />
      </section>
    );
  }

  if (state === 'restricted') {
    return (
      <section
        aria-label={t.title}
        data-analytics-view="results"
        data-results-state="restricted"
        className="flex min-h-0 flex-1 flex-col gap-[24px] bg-cf-canvas cf-page-pad text-cf-ink"
      >
        <RestrictedState
          title={t.states.restrictedTitle}
          reason={t.states.restrictedDescription}
        />
      </section>
    );
  }

  if (state === 'error' || !overview) {
    return (
      <section
        aria-label={t.title}
        data-analytics-view="results"
        data-results-state="error"
        className="flex min-h-0 flex-1 flex-col gap-[24px] bg-cf-canvas cf-page-pad text-cf-ink"
      >
        <ErrorState
          title={t.states.errorTitle}
          description={t.states.errorDescription}
          action={
            onRetry ? (
              <Button variant="secondary" density="dense" onClick={onRetry}>
                {t.states.retryCta}
              </Button>
            ) : undefined
          }
        />
      </section>
    );
  }

  if (state === 'empty' || overview.channels.length === 0) {
    return (
      <section
        aria-label={t.title}
        data-analytics-view="results"
        data-results-state="empty"
        className="flex min-h-0 flex-1 flex-col gap-[24px] bg-cf-canvas cf-page-pad text-cf-ink"
      >
        <EmptyState
          title={t.states.emptyNoChannelsTitle}
          description={t.states.emptyNoChannelsDescription}
          action={
            <ButtonLink href="/channels" variant="primary" density="dense">
              {t.states.emptyConnectChannelCta}
            </ButtonLink>
          }
        />
      </section>
    );
  }

  if (state === 'disabled') {
    return (
      <section
        aria-label={t.title}
        data-analytics-view="results"
        data-results-state="disabled"
        className="flex min-h-0 flex-1 flex-col gap-[24px] bg-cf-canvas cf-page-pad text-cf-ink"
      >
        <EmptyState
          title={t.states.disabledTitle}
          description={t.states.disabledDescription}
          action={
            <ButtonLink href="/channels" variant="secondary" density="dense">
              {t.channels.reconnectCta}
            </ButtonLink>
          }
        />
      </section>
    );
  }

  const platformsList =
    availablePlatforms ??
    [...new Set(overview.channels.map((c) => c.platform))];
  const formatsList =
    availableFormats ??
    ([
      'short_video',
      'long_video',
      'post',
      'carousel',
      'thread',
      'story',
    ] as const);
  const tagsList =
    availableTags ?? [...new Set(posts.flatMap((p) => p.tags))];

  const failedPosts = overview.health.failedPosts ?? [];
  const problemChannelsCount =
    overview.health.reconnectChannels.length +
    overview.health.disabledChannels.length;

  const comparableCount =
    overview.totals.comparablePosts ??
    posts.filter(
      (p) =>
        p.verdict === 'viral' ||
        p.verdict === 'above_norm' ||
        p.verdict === 'norm' ||
        p.verdict === 'below_norm'
    ).length;

  const audienceNote =
    overview.totals.followersTotal !== null
      ? t.kpis.audienceDeltaFormat(
          formatMetricNumber(overview.totals.followersTotal, locale),
          formatSignedDelta(overview.totals.followersDelta, locale)
        )
      : t.kpis.attentionNote(overview.totals.publishedPosts);

  const chartSeriesLabel =
    chartMetric === 'views'
      ? t.chart.viewsSeries
      : chartMetric === 'interactions'
        ? t.chart.interactionsSeries
        : t.chart.clicksSeries;

  const latestSyncedAt = getLatestChannelSyncAt(overview.channels);
  const relativeSyncText = formatRelativeSyncTime(
    latestSyncedAt,
    locale,
    overview.period.to
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-cf-canvas text-cf-ink lg:flex-row">
      <section
        aria-label={t.title}
        data-analytics-view="results"
        data-results-state={state}
        className="flex min-w-0 flex-1 flex-col gap-[24px] cf-page-pad"
      >
        <PageHeader
          actions={
            <div className="flex flex-wrap items-center gap-[12px]">
              {autoSyncing || relativeSyncText ? (
                <span
                  className="cf-caption text-cf-ink-muted tabular-nums"
                  data-results-sync-freshness=""
                >
                  {autoSyncing
                    ? t.channels.autoSyncingLabel
                    : t.channels.lastUpdatedFormat(relativeSyncText!)}
                </span>
              ) : null}
              {onSyncAll ? (
                <Button
                  variant="secondary"
                  density="dense"
                  loading={Boolean(syncingAll)}
                  loadingLabel={t.channels.syncingAllLabel}
                  disabled={Boolean(syncingChannelId)}
                  onClick={onSyncAll}
                >
                  {t.channels.syncAllCta}
                </Button>
              ) : null}
              <Segmented
                label={t.periodLabel}
                value={String(days) as '7' | '30' | '90'}
                onChange={(val) =>
                  onDaysChange?.(Number(val) as 7 | 30 | 90)
                }
                options={[
                  { value: '7', label: t.periods[7] },
                  { value: '30', label: t.periods[30] },
                  { value: '90', label: t.periods[90] },
                ]}
              />
              <Hint label={t.hintFor(t.title)} className="shrink-0">
                {t.description}
              </Hint>
              {assistantWorkspace ? (
                <AssistantContextAction
                  context={{
                    version: 'assistant-work-context/v1',
                    kind: 'workspace',
                    from: overview.period.from,
                    to: overview.period.to,
                  }}
                />
              ) : null}
            </div>
          }
        />

        {/* Conditional operational health banner — rendered ONLY when real action is needed */}
        {overview.health.requiresAttention ? (
          <Panel
            as="aside"
            contentPadding="snug"
            data-results-health="attention-required"
            className="border-cf-warning"
          >
            <Disclosure
              summary={
                <span className="flex min-w-0 flex-wrap items-center gap-[8px]">
                  <Status tone="warning" density="dense">
                    {t.health.summary(
                      overview.health.failedPostsCount,
                      problemChannelsCount
                    )}
                  </Status>
                  <span className="cf-body-sm text-cf-ink-muted">
                    {t.health.summaryActionNote(
                      overview.health.failedPostsCount,
                      problemChannelsCount
                    )}
                  </span>
                </span>
              }
            >
              <div className="mt-[12px] flex flex-col gap-[12px] cf-body-sm">
                {failedPosts.length > 0 ||
                overview.health.failureReasons.length > 0 ? (
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-[8px]">
                      <div className="flex min-w-0 items-center gap-[4px]">
                        <p className="cf-label-md text-cf-ink">
                          {t.health.failedPostsTitle}
                        </p>
                        <Hint
                          label={t.hintFor(t.health.failedPostsTitle)}
                          className="shrink-0"
                        >
                          {t.health.failedPostsHint}
                        </Hint>
                      </div>
                      {onDismissAllFailedPosts && failedPosts.length > 0 ? (
                        <ConfirmButton
                          label={t.health.dismissAllCta}
                          armedLabel={t.health.dismissAllConfirm(
                            failedPosts.length
                          )}
                          variant="secondary"
                          density="dense"
                          loading={Boolean(dismissingAllFailed)}
                          loadingLabel={t.health.dismissingAllLabel}
                          disabled={Boolean(dismissingFailedPostId)}
                          onConfirm={onDismissAllFailedPosts}
                          data-results-dismiss-all="true"
                        />
                      ) : null}
                    </div>
                    {failedPosts.length > 0 ? (
                      <ul
                        className="mt-[8px] flex max-h-[460px] flex-col gap-[8px] overflow-y-auto sm:max-h-[360px]"
                        data-results-failed-posts="list"
                      >
                        {failedPosts.map((item) => (
                          <li
                            key={item.id}
                            data-failed-post-id={item.id}
                            className="flex flex-col gap-[8px] rounded-[8px] border border-cf-border bg-cf-surface-subtle p-[12px] sm:flex-row sm:items-start sm:justify-between"
                          >
                            <div className="flex min-w-0 flex-1 flex-col gap-[4px]">
                              <div className="flex flex-wrap items-center gap-[8px]">
                                {item.platform ? (
                                  <PlatformBadge
                                    identifier={item.platform}
                                    size={24}
                                  />
                                ) : null}
                                <span className="truncate cf-label-md text-cf-ink">
                                  {item.channelName ||
                                    (item.platform
                                      ? formatPlatformDisplayName(
                                          item.platform,
                                          locale
                                        )
                                      : t.health.unknownChannel)}
                                </span>
                                <time
                                  dateTime={item.publishDate}
                                  className="cf-caption text-cf-ink-muted tabular-nums"
                                >
                                  {formatFailedPostDateTime(
                                    item.publishDate,
                                    locale
                                  )}
                                </time>
                              </div>
                              <p className="line-clamp-2 break-words cf-body-sm text-cf-ink">
                                {item.excerpt || t.health.untitledPost}
                              </p>
                              <p className="break-words cf-caption text-cf-danger [text-wrap:pretty]">
                                {t.health.failureReasonLabels[item.reason] ??
                                  item.reason}
                              </p>
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center gap-[8px]">
                              <ButtonLink
                                href={buildCalendarWeekHref(item.publishDate)}
                                variant="quiet"
                                density="dense"
                                data-failed-post-calendar={item.id}
                              >
                                {t.health.openPostInCalendarCta}
                              </ButtonLink>
                              {onDismissFailedPost ? (
                                <ConfirmButton
                                  label={t.health.dismissPostCta}
                                  armedLabel={t.health.dismissPostConfirm}
                                  variant="quiet"
                                  density="dense"
                                  loading={dismissingFailedPostId === item.id}
                                  loadingLabel={t.health.dismissingPostLabel}
                                  disabled={
                                    Boolean(dismissingAllFailed) ||
                                    (Boolean(dismissingFailedPostId) &&
                                      dismissingFailedPostId !== item.id)
                                  }
                                  onConfirm={() => onDismissFailedPost(item)}
                                  data-failed-post-dismiss={item.id}
                                />
                              ) : null}
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <ul className="mt-[8px] flex flex-col gap-[8px]">
                        {overview.health.failureReasons.map((item) => (
                          <li
                            key={item.reason}
                            className="flex items-start justify-between gap-[12px] rounded-[8px] border border-cf-border bg-cf-surface-subtle px-[12px] py-[8px]"
                          >
                            <span className="min-w-0 flex-1 break-words cf-body-sm text-cf-ink [text-wrap:pretty]">
                              {t.health.failureReasonLabels[item.reason] ??
                                item.reason}
                            </span>
                            <Status
                              tone="danger"
                              density="dense"
                              className="shrink-0"
                            >
                              {item.count}
                            </Status>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}

                {overview.health.reconnectChannels.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-[8px]">
                    <span className="cf-label-md text-cf-ink">
                      {t.health.reconnectChannelsTitle}:
                    </span>
                    {overview.health.reconnectChannels.map((ch) => (
                      <Status key={ch.id} tone="danger" density="dense">
                        {ch.name}
                      </Status>
                    ))}
                  </div>
                ) : null}

                {overview.health.disabledChannels.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-[8px]">
                    <span className="cf-label-md text-cf-ink">
                      {t.health.disabledChannelsTitle}:
                    </span>
                    {overview.health.disabledChannels.map((ch) => (
                      <Status key={ch.id} tone="warning" density="dense">
                        {ch.name}
                      </Status>
                    ))}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-[8px]">
                  {overview.health.failedPostsCount > 0 ? (
                    <ButtonLink
                      href="/launches"
                      variant="secondary"
                      density="dense"
                    >
                      {t.health.openCalendarCta}
                    </ButtonLink>
                  ) : null}
                  {problemChannelsCount > 0 ||
                  overview.health.failedPostsCount === 0 ? (
                    <ButtonLink
                      href="/channels"
                      variant="secondary"
                      density="dense"
                    >
                      {t.health.openChannelsCta}
                    </ButtonLink>
                  ) : null}
                </div>
              </div>
            </Disclosure>
          </Panel>
        ) : null}

        {/* Top KPI Metric strip */}
        <div
          className="grid grid-cols-1 gap-[16px] sm:grid-cols-2 xl:grid-cols-4"
          data-results-section="kpis"
        >
          <Metric
            label={t.kpis.attentionLabel}
            value={formatMetricNumber(overview.totals.viewsOrReach, locale)}
            hint={t.kpis.attentionHint}
            hintLabel={t.hintFor(t.kpis.attentionLabel)}
            note={audienceNote}
            data-results-kpi="attention"
          />
          <Metric
            label={t.kpis.engagementsLabel}
            value={formatMetricNumber(overview.totals.engagements, locale)}
            hint={t.kpis.engagementsHint}
            hintLabel={t.hintFor(t.kpis.engagementsLabel)}
            data-results-kpi="engagements"
          />
          <Metric
            label={t.kpis.clicksLabel}
            value={formatMetricNumber(overview.totals.linkClicks, locale)}
            hint={t.kpis.clicksHint}
            hintLabel={t.hintFor(t.kpis.clicksLabel)}
            data-results-kpi="clicks"
          />
          <Metric
            label={t.kpis.hitShareLabel}
            value={formatPercentValue(overview.totals.aboveNormShare)}
            hint={t.kpis.hitShareHint}
            hintLabel={t.hintFor(t.kpis.hitShareLabel)}
            note={
              comparableCount > 0
                ? t.kpis.hitShareNote(
                    overview.totals.aboveNormPosts,
                    comparableCount
                  )
                : undefined
            }
            data-results-kpi="hit-share"
          />
        </div>

        {/* Daily momentum Recharts v3 chart + connected channels strip */}
        <div className="grid grid-cols-1 gap-[24px] xl:grid-cols-12">
          <Panel
            as="section"
            title={t.chart.title}
            hint={t.chart.description}
            hintLabel={t.hintFor(t.chart.title)}
            actions={
              <Segmented
                label={t.chart.metricModeLabel}
                value={chartMetric}
                onChange={setChartMetric}
                options={[
                  { value: 'views', label: t.chart.viewsSeries },
                  { value: 'interactions', label: t.chart.interactionsSeries },
                  { value: 'clicks', label: t.chart.clicksSeries },
                ]}
              />
            }
            className="min-w-0 xl:col-span-7"
          >
            <ResultsDailyTrendChart
              data={overview.daily}
              metricKey={chartMetric}
              seriesLabel={chartSeriesLabel}
              emptyLabel={t.chart.emptySeries}
              locale={locale}
            />
          </Panel>

          <Panel
            as="section"
            title={t.channels.title}
            hint={t.channels.hint}
            hintLabel={t.hintFor(t.channels.title)}
            actions={
              <ButtonLink href="/channels" variant="secondary" density="dense">
                {t.channels.connectCta}
              </ButtonLink>
            }
            className="min-w-0 xl:col-span-5"
            contentClassName="flex flex-col gap-[12px]"
            data-results-section="channels"
          >
            <ul className="flex flex-col gap-[8px]">
              {overview.channels.map((ch) => {
                const isSyncing = syncingChannelId === ch.id;
                const followersDelta = formatSignedDelta(
                  ch.followersDelta,
                  locale
                );
                return (
                  <li
                    key={ch.id}
                    className="flex flex-wrap items-center justify-between gap-[12px] rounded-[8px] bg-cf-surface-subtle p-[12px]"
                    data-results-channel={ch.id}
                  >
                    <div className="flex min-w-0 items-center gap-[12px]">
                      <PlatformBadge identifier={ch.platform} size={24} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-[8px]">
                          <span className="truncate cf-label-md text-cf-ink">
                            {ch.name}
                          </span>
                          <ChannelStatusBadge
                            status={ch.status}
                            label={t.channels.statusLabels[ch.status]}
                          />
                          {ch.baselineStatus !== 'ready' ? (
                            <Hint
                              label={t.hintFor(ch.name)}
                              className="shrink-0"
                            >
                              {t.channels.baselineHints[ch.baselineStatus]}
                            </Hint>
                          ) : null}
                        </div>
                        <p className="mt-[4px] cf-caption text-cf-ink-muted tabular-nums">
                          {ch.followers !== null
                            ? `${t.channels.followersLabel}: ${formatMetricNumber(
                                ch.followers,
                                locale
                              )}${followersDelta ? ` (${followersDelta})` : ''} · `
                            : ch.periodViewsOrReach !== null
                              ? `${t.channels.attentionLabel}: ${formatMetricNumber(
                                  ch.periodViewsOrReach,
                                  locale
                                )} · `
                              : ch.periodInteractions !== null
                                ? `${t.channels.interactionsLabel}: ${formatMetricNumber(
                                    ch.periodInteractions,
                                    locale
                                  )} · `
                                : ''}
                          {t.channels.postsCount(ch.publishedCount)}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-[8px]">
                      {ch.status === 'needs_reconnect' ||
                      ch.status === 'disabled' ? (
                        <ButtonLink
                          href={`/channels/${encodeURIComponent(ch.id)}`}
                          variant="secondary"
                          density="dense"
                        >
                          {t.channels.reconnectCta}
                        </ButtonLink>
                      ) : onSyncChannel ? (
                        <Button
                          variant="quiet"
                          density="dense"
                          loading={isSyncing}
                          loadingLabel={t.channels.syncingLabel}
                          disabled={Boolean(syncingAll)}
                          onClick={() => onSyncChannel(ch.id)}
                        >
                          {t.channels.syncCta}
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>
        </div>

        {/* Ranked Publications / Cross-platform Releases @tanstack/react-table v8 */}
        <ResultsPerformanceTable
          mode={mode}
          onModeChange={handleModeChange}
          posts={posts}
          releases={releases}
          filters={filters}
          onFiltersChange={handleFiltersChange}
          onResetFilters={handleResetFilters}
          availablePlatforms={platformsList}
          availableFormats={formatsList}
          availableTags={tagsList}
          availableChannels={overview.channels.map((c) => ({
            id: c.id,
            name: c.name,
            platform: c.platform,
          }))}
          selectedId={
            activeSelection
              ? activeSelection.kind === 'release'
                ? activeSelection.release.id
                : activeSelection.post.id
              : null
          }
          onSelectPost={(post) => handleSelect({ kind: 'post', post })}
          onSelectRelease={(release) =>
            handleSelect({ kind: 'release', release })
          }
          copy={t}
          locale={locale}
        />

        {/* T4 Formats, Organization Tags, and Evergreen 60–90+ days Queue */}
        {insights ? (
          <ResultsInsightsSection
            insights={insights}
            evergreenWindow={evergreenWindow}
            onEvergreenWindowChange={handleEvergreenWindowChange}
            onFilterByFormat={(fmt) => handleFiltersChange({ format: fmt })}
            onFilterByTag={(tag) => handleFiltersChange({ tag })}
            creatingPieceForId={creatingPieceId}
            onCreatePiece={
              onCreatePiece
                ? (post) => onCreatePiece({ trackedPostId: post.id })
                : undefined
            }
            onSelectPost={(post) => handleSelect({ kind: 'post', post })}
            copy={t}
            locale={locale}
          />
        ) : null}
      </section>

      {activeSelection ? (
        <ResultsInspectorPanel
          selection={activeSelection}
          allPosts={unfilteredPosts ?? posts}
          allReleases={releases}
          mergeSuggestions={mergeSuggestions}
          onClose={() => handleSelect(null)}
          onSelectPost={(post) => handleSelect({ kind: 'post', post })}
          onCreatePiece={onCreatePiece}
          creatingPiece={
            Boolean(creatingPieceId) &&
            creatingPieceId ===
              (activeSelection.kind === 'release'
                ? activeSelection.release.id
                : activeSelection.post.id)
          }
          onMergePosts={onMergePosts}
          mergingRelease={mergingRelease}
          onUnlinkPost={onUnlinkPost}
          unlinkingPost={unlinkingPost}
          copy={t}
          locale={locale}
        />
      ) : null}
    </div>
  );
}
