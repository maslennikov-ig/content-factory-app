'use client';

import { Fragment, useMemo, useState } from 'react';
import {
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ExpandedState,
  type SortingState,
} from '@tanstack/react-table';
import { Button } from '@contentfactory/react/form/button';
import { Input } from '@contentfactory/react/form/input';
import { Select } from '@contentfactory/react/form/select';
import { Hint } from '@contentfactory/react/layout/hint';
import { Panel } from '@contentfactory/react/layout';
import { PlatformBadge } from '@contentfactory/react/platform/platform.badge';
import { FilterChips } from '@contentfactory/frontend/components/ui/filter-chips';
import { FiltersRow } from '@contentfactory/frontend/components/ui/filters-row';
import { Segmented } from '@contentfactory/frontend/components/ui/segmented';
import { EmptyState, Status } from '@contentfactory/frontend/components/ui/surface';
import {
  Table,
  Td,
  Th,
  Tr,
} from '@contentfactory/frontend/components/ui/table';
import { ResultsTrajectorySparkline } from './results.charts';
import type { ResultsCopy } from './results.copy';
import {
  formatMetricNumber,
  formatPercentValue,
  formatPlatformDisplayName,
  formatRatePer1k,
  formatShortDate,
  type EvaluatedResultsPost,
  type EvaluatedResultsRelease,
  type ResultsFormat,
  type ResultsVerdict,
} from './results.model';
import { ResultsVerdictBadge } from './results.verdict-badge';

export type ResultsTableMode = 'posts' | 'releases';

export interface ResultsTableFiltersState {
  platform: string;
  format: string;
  verdict: string;
  tag: string;
  integrationId: string;
  search: string;
}

type UnifiedRowItem =
  | {
      kind: 'post';
      id: string;
      post: EvaluatedResultsPost;
      subRows?: UnifiedRowItem[];
      isSubRow?: boolean;
    }
  | {
      kind: 'release';
      id: string;
      release: EvaluatedResultsRelease;
      subRows: UnifiedRowItem[];
    };

const VERDICT_SORT_SCORE: Record<ResultsVerdict, number | null> = {
  viral: 500,
  above_norm: 400,
  norm: 300,
  below_norm: 200,
  collecting: null,
  policy_restricted: null,
};

function compareNullableMetricSort(
  aVal: number | null | undefined,
  bVal: number | null | undefined
): number {
  const aNull = aVal === null || aVal === undefined || Number.isNaN(aVal);
  const bNull = bVal === null || bVal === undefined || Number.isNaN(bVal);
  if (aNull && bNull) return 0;
  if (aNull) return -1;
  if (bNull) return 1;
  return aVal - bVal;
}

export function ResultsPerformanceTable({
  mode,
  onModeChange,
  posts,
  releases,
  filters,
  onFiltersChange,
  onResetFilters,
  availablePlatforms,
  availableFormats,
  availableTags,
  availableChannels,
  selectedId,
  onSelectPost,
  onSelectRelease,
  copy,
  locale,
}: {
  mode: ResultsTableMode;
  onModeChange: (next: ResultsTableMode) => void;
  posts: readonly EvaluatedResultsPost[];
  releases: readonly EvaluatedResultsRelease[];
  filters: ResultsTableFiltersState;
  onFiltersChange: (patch: Partial<ResultsTableFiltersState>) => void;
  onResetFilters: () => void;
  availablePlatforms: readonly string[];
  availableFormats: readonly ResultsFormat[];
  availableTags: readonly string[];
  availableChannels: readonly { id: string; name: string; platform: string }[];
  selectedId: string | null;
  onSelectPost: (post: EvaluatedResultsPost) => void;
  onSelectRelease: (release: EvaluatedResultsRelease) => void;
  copy: ResultsCopy;
  locale: 'ru' | 'en';
}) {
  const [sorting, setSorting] = useState<SortingState>([
    { id: 'verdictScore', desc: true },
  ]);
  const [expanded, setExpanded] = useState<ExpandedState>({});

  const data: UnifiedRowItem[] = useMemo(() => {
    if (mode === 'releases') {
      return releases.map((rel) => ({
        kind: 'release' as const,
        id: rel.id,
        release: rel,
        subRows: rel.adaptations.map((adaptation) => ({
          kind: 'post' as const,
          id: adaptation.id,
          post: adaptation,
          isSubRow: true,
        })),
      }));
    }
    return posts.map((post) => ({
      kind: 'post' as const,
      id: post.id,
      post,
    }));
  }, [mode, posts, releases]);

  const columns = useMemo<ColumnDef<UnifiedRowItem>[]>(
    () => [
      {
        id: 'publication',
        header: () =>
          mode === 'releases'
            ? copy.table.columns.release
            : copy.table.columns.publication,
        accessorFn: (row) =>
          row.kind === 'release'
            ? Date.parse(row.release.publishedAt)
            : Date.parse(row.post.publishedAt),
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'release') {
            const rel = item.release;
            return (
              <div className="flex min-w-[240px] items-start gap-[12px] py-[4px]">
                <Button
                  variant="quiet"
                  density="dense"
                  iconOnly
                  aria-expanded={row.getIsExpanded()}
                  aria-label={
                    row.getIsExpanded()
                      ? copy.table.collapseRelease
                      : copy.table.expandRelease
                  }
                  data-row-action="expand"
                  onClick={() => row.toggleExpanded()}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 14 14"
                    fill="none"
                    aria-hidden="true"
                    className={
                      row.getIsExpanded()
                        ? 'rotate-90 transition-transform duration-state'
                        : 'transition-transform duration-state'
                    }
                  >
                    <path
                      d="M5 3.5L9 7L5 10.5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </Button>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-[8px]">
                    <div className="flex items-center gap-[4px]">
                      {rel.platforms.map((platform) => (
                        <PlatformBadge
                          key={platform}
                          identifier={platform}
                          size={16}
                        />
                      ))}
                    </div>
                    <span className="cf-caption text-cf-ink-muted tabular-nums">
                      {copy.table.adaptationsCount(rel.adaptationCount)} ·{' '}
                      {formatShortDate(rel.publishedAt, locale)}
                    </span>
                  </div>
                  <p className="mt-[4px] truncate cf-label-md text-cf-ink">
                    {rel.title}
                  </p>
                  {rel.tags.length > 0 ? (
                    <div className="mt-[4px] flex flex-wrap gap-[4px]">
                      {rel.tags.slice(0, 4).map((tag) => (
                        <Status key={tag} tone="neutral" density="dense">
                          {tag}
                        </Status>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          }

          const p = item.post;
          const displayTitle = p.title || p.excerpt || p.externalPostId;
          return (
            <div
              className={
                item.isSubRow
                  ? 'flex min-w-[220px] items-start gap-[12px] py-[4px] pl-[28px]'
                  : 'flex min-w-[240px] items-start gap-[12px] py-[4px]'
              }
            >
              <PlatformBadge identifier={p.platform} size={24} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-[8px]">
                  <span className="cf-caption text-cf-ink-muted">
                    {p.channelName}
                  </span>
                  <span className="cf-caption text-cf-ink-muted">
                    {copy.formats[p.format]}
                  </span>
                  <span className="cf-caption text-cf-ink-muted tabular-nums">
                    {formatShortDate(p.publishedAt, locale)}
                  </span>
                </div>
                <p className="mt-[4px] line-clamp-2 break-words cf-body-md text-cf-ink">
                  {displayTitle}
                </p>
                {p.tags.length > 0 ? (
                  <div className="mt-[4px] flex flex-wrap gap-[4px]">
                    {p.tags.slice(0, 4).map((tag) => (
                      <Status key={tag} tone="neutral" density="dense">
                        {tag}
                      </Status>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          );
        },
      },
      {
        id: 'verdictScore',
        header: () => copy.table.columns.verdict,
        sortUndefined: 'last',
        accessorFn: (row) => {
          const verdict =
            row.kind === 'release' ? row.release.bestVerdict : row.post.verdict;
          const base = VERDICT_SORT_SCORE[verdict];
          if (base === null) return undefined;
          const ratio =
            row.kind === 'release'
              ? row.release.bestRatioToMedian ?? 0
              : row.post.ratioToMedian ?? 0;
          return base + ratio;
        },
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'release') {
            return (
              <ResultsVerdictBadge
                verdict={item.release.bestVerdict}
                ratioToMedian={item.release.bestRatioToMedian}
                copy={copy}
              />
            );
          }
          return (
            <ResultsVerdictBadge
              verdict={item.post.verdict}
              ratioToMedian={item.post.ratioToMedian}
              sampleSize={item.post.baselineSampleSize}
              copy={copy}
            />
          );
        },
      },
      {
        id: 'attention',
        meta: { numeric: true },
        header: () => copy.table.columns.attention,
        sortUndefined: 'last',
        accessorFn: (row) =>
          (row.kind === 'release'
            ? row.release.totalViewsOrReach
            : row.post.metrics.views ?? row.post.metrics.reach) ?? undefined,
        sortingFn: (rowA, rowB, columnId) =>
          compareNullableMetricSort(
            rowA.getValue<number | undefined>(columnId),
            rowB.getValue<number | undefined>(columnId)
          ),
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'release') {
            return (
              <span className="cf-label-sm tabular-nums text-cf-ink">
                {formatMetricNumber(item.release.totalViewsOrReach, locale)}
              </span>
            );
          }
          const p = item.post;
          const viewsVal = p.metrics.views ?? p.metrics.reach;
          if (viewsVal === null && p.platform === 'telegram') {
            return (
              <span className="inline-flex items-center justify-end gap-[4px] cf-label-sm text-cf-ink-muted">
                <span>—</span>
                <Hint label={copy.table.columns.attention}>
                  {copy.table.privateTelegramViewsHint}
                </Hint>
              </span>
            );
          }
          return (
            <span className="cf-label-sm tabular-nums text-cf-ink">
              {formatMetricNumber(viewsVal, locale)}
            </span>
          );
        },
      },
      {
        id: 'trajectory',
        enableSorting: false,
        header: () => copy.table.columns.trajectory,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'release') {
            const lead = [...item.release.adaptations].sort(
              (a, b) =>
                (b.primaryMetricValue ?? -1) - (a.primaryMetricValue ?? -1)
            )[0];
            return lead ? (
              <ResultsTrajectorySparkline
                trajectory={lead.trajectory}
                labels={copy.inspector.trajectoryBuckets}
                locale={locale}
              />
            ) : (
              <span className="cf-caption text-cf-ink-muted">—</span>
            );
          }
          return (
            <ResultsTrajectorySparkline
              trajectory={item.post.trajectory}
              labels={copy.inspector.trajectoryBuckets}
              locale={locale}
            />
          );
        },
      },
      {
        id: 'engagement',
        meta: { numeric: true },
        header: () => copy.table.columns.engagement,
        sortUndefined: 'last',
        accessorFn: (row) =>
          (row.kind === 'release'
            ? row.release.totalEngagements
            : row.post.engagementCount) ?? undefined,
        sortingFn: (rowA, rowB, columnId) =>
          compareNullableMetricSort(
            rowA.getValue<number | undefined>(columnId),
            rowB.getValue<number | undefined>(columnId)
          ),
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'release') {
            return (
              <span className="cf-label-sm tabular-nums text-cf-ink">
                {formatMetricNumber(item.release.totalEngagements, locale)}
              </span>
            );
          }
          const p = item.post;
          return (
            <div className="flex flex-col items-end gap-[4px]">
              <span className="cf-label-sm tabular-nums text-cf-ink">
                {formatMetricNumber(p.engagementCount, locale)}
              </span>
              {p.saveRatePer1k !== null ||
              p.shareRatePer1k !== null ||
              p.engagementRate !== null ? (
                <span className="cf-caption tabular-nums text-cf-ink-muted">
                  {p.saveRatePer1k !== null
                    ? `S ${formatRatePer1k(p.saveRatePer1k)}`
                    : p.shareRatePer1k !== null
                      ? `R ${formatRatePer1k(p.shareRatePer1k)}`
                      : `ER ${formatPercentValue(p.engagementRate)}`}
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        id: 'clicks',
        meta: { numeric: true },
        header: () => copy.table.columns.clicks,
        accessorFn: (row) =>
          row.kind === 'release'
            ? row.release.totalLinkClicks
            : row.post.linkClicks,
        cell: ({ row }) => {
          const clicks =
            row.original.kind === 'release'
              ? row.original.release.totalLinkClicks
              : row.original.post.linkClicks;
          return (
            <span className="cf-label-sm tabular-nums text-cf-ink">
              {formatMetricNumber(clicks, locale)}
            </span>
          );
        },
      },
      {
        id: 'actions',
        enableSorting: false,
        header: () => copy.table.columns.actions,
        cell: ({ row }) => {
          const item = row.original;
          return (
            <Button
              variant="secondary"
              density="dense"
              data-row-action="inspect"
              onClick={() =>
                item.kind === 'release'
                  ? onSelectRelease(item.release)
                  : onSelectPost(item.post)
              }
            >
              {copy.table.inspectAction}
            </Button>
          );
        },
      },
    ],
    [copy, locale, mode, onSelectPost, onSelectRelease]
  );

  const table = useReactTable({
    data,
    columns,
    getRowId: (row) => `${row.kind}:${row.id}`,
    state: {
      sorting,
      expanded,
    },
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    getSubRows: (row) => row.subRows,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
  });

  const verdictChipOptions = useMemo(
    () => [
      { value: '', label: copy.table.allVerdicts },
      { value: 'viral', label: copy.verdicts.viral },
      { value: 'above_norm', label: copy.verdicts.above_norm },
      { value: 'norm', label: copy.verdicts.norm },
      { value: 'below_norm', label: copy.verdicts.below_norm },
    ],
    [copy]
  );

  const hasActiveFilters = Boolean(
    filters.platform ||
      filters.format ||
      filters.verdict ||
      filters.tag ||
      filters.integrationId ||
      filters.search.trim()
  );

  return (
    <Panel
      as="section"
      title={copy.table.sectionTitle}
      actions={
        <Segmented
          label={copy.table.modeLabel}
          value={mode}
          onChange={onModeChange}
          options={[
            { value: 'posts', label: copy.table.modePosts },
            { value: 'releases', label: copy.table.modeReleases },
          ]}
          data-results-mode-switch="true"
        />
      }
      contentClassName="flex flex-col gap-[16px]"
      data-results-section="table"
    >
      <FiltersRow
        trailing={
          hasActiveFilters ? (
            <Button variant="quiet" density="dense" onClick={onResetFilters}>
              {copy.table.resetFilters}
            </Button>
          ) : undefined
        }
      >
        <Select
          standalone
          density="dense"
          aria-label={copy.table.channelFilterLabel}
          value={filters.integrationId}
          onChange={(e) =>
            onFiltersChange({ integrationId: e.currentTarget.value })
          }
        >
          <option value="">{copy.table.allChannels}</option>
          {availableChannels.map((ch) => (
            <option key={ch.id} value={ch.id}>
              {ch.name}
            </option>
          ))}
        </Select>

        <Select
          standalone
          density="dense"
          aria-label={copy.table.platformFilterLabel}
          value={filters.platform}
          onChange={(e) => onFiltersChange({ platform: e.currentTarget.value })}
        >
          <option value="">{copy.table.allPlatforms}</option>
          {availablePlatforms.map((platform) => (
            <option key={platform} value={platform}>
              {formatPlatformDisplayName(platform, locale)}
            </option>
          ))}
        </Select>

        <Select
          standalone
          density="dense"
          aria-label={copy.table.formatFilterLabel}
          value={filters.format}
          onChange={(e) => onFiltersChange({ format: e.currentTarget.value })}
        >
          <option value="">{copy.table.allFormats}</option>
          {availableFormats.map((fmt) => (
            <option key={fmt} value={fmt}>
              {copy.formats[fmt]}
            </option>
          ))}
        </Select>

        {availableTags.length > 0 ? (
          <Select
            standalone
            density="dense"
            aria-label={copy.table.tagFilterLabel}
            value={filters.tag}
            onChange={(e) => onFiltersChange({ tag: e.currentTarget.value })}
          >
            <option value="">{copy.table.allTags}</option>
            {availableTags.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </Select>
        ) : null}

        <Input
          standalone
          disableForm
          removeError
          density="dense"
          aria-label={copy.table.searchLabel}
          placeholder={copy.table.searchPlaceholder}
          fieldClassName="min-w-[200px] flex-1"
          value={filters.search}
          onChange={(e) => onFiltersChange({ search: e.currentTarget.value })}
        />
      </FiltersRow>

      <FilterChips
        name="results-verdict-filter"
        label={copy.table.verdictFilterLabel}
        value={filters.verdict}
        options={verdictChipOptions}
        onChange={(value) => onFiltersChange({ verdict: value })}
        dataPrefix="results-verdict"
      />

      {table.getRowModel().rows.length === 0 ? (
        <EmptyState
          title={
            hasActiveFilters
              ? copy.table.emptyFilteredTitle
              : copy.states.emptyNoPostsTitle
          }
          description={
            hasActiveFilters
              ? copy.table.emptyFilteredDescription
              : copy.states.emptyNoPostsDescription
          }
          action={
            hasActiveFilters ? (
              <Button variant="secondary" density="dense" onClick={onResetFilters}>
                {copy.table.resetFilters}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Table caption={copy.table.caption}>
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const numeric = Boolean(
                    (header.column.columnDef.meta as { numeric?: boolean } | undefined)
                      ?.numeric
                  );
                  const canSort = header.column.getCanSort();
                  const sorted = header.column.getIsSorted();
                  return (
                    <Th
                      key={header.id}
                      banded
                      numeric={numeric}
                      sort={
                        canSort
                          ? {
                              direction:
                                sorted === 'asc'
                                  ? 'asc'
                                  : sorted === 'desc'
                                    ? 'desc'
                                    : null,
                              onToggle: () => header.column.toggleSorting(),
                            }
                          : undefined
                      }
                    >
                      {header.isPlaceholder
                        ? null
                        : flexRender(
                            header.column.columnDef.header,
                            header.getContext()
                          )}
                    </Th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => {
              const item = row.original;
              const isSelected = item.id === selectedId;
              return (
                <Fragment key={row.id}>
                  <Tr
                    selected={isSelected}
                    data-results-row={item.kind}
                    data-results-row-id={item.id}
                    onClick={() =>
                      item.kind === 'release'
                        ? onSelectRelease(item.release)
                        : onSelectPost(item.post)
                    }
                  >
                    {row.getVisibleCells().map((cell) => {
                      const numeric = Boolean(
                        (
                          cell.column.columnDef.meta as
                            | { numeric?: boolean }
                            | undefined
                        )?.numeric
                      );
                      return (
                        <Td key={cell.id} numeric={numeric}>
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext()
                          )}
                        </Td>
                      );
                    })}
                  </Tr>
                </Fragment>
              );
            })}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}
