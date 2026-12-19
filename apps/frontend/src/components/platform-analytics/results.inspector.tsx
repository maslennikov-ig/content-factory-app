'use client';

import { useEffect, useState } from 'react';
import { Button } from '@contentfactory/react/form/button';
import { ButtonLink } from '@contentfactory/react/form/button-link';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { Select } from '@contentfactory/react/form/select';
import { Hint } from '@contentfactory/react/layout';
import { PlatformBadge } from '@contentfactory/react/platform/platform.badge';
import {
  AssistantContextAction,
  useAssistantWorkspace,
} from '@contentfactory/frontend/components/agents/assistant.workspace-context';
import { SectionLabel } from '@contentfactory/frontend/components/ui/section-label';
import { SidePanel } from '@contentfactory/frontend/components/ui/side-panel';
import { ResultsInspectorCurveChart } from './results.charts';
import type { ResultsCopy } from './results.copy';
import {
  formatMetricNumber,
  formatPercentValue,
  formatRatePer1k,
  formatShortDate,
  type EvaluatedResultsPost,
  type EvaluatedResultsRelease,
  type ReleaseMergeSuggestion,
} from './results.model';
import { ResultsVerdictBadge } from './results.verdict-badge';

export type ResultsInspectorSelection =
  | { kind: 'post'; post: EvaluatedResultsPost }
  | { kind: 'release'; release: EvaluatedResultsRelease };

export function ResultsInspectorPanel({
  selection,
  allPosts,
  allReleases,
  mergeSuggestions,
  onClose,
  onSelectPost,
  onCreatePiece,
  creatingPiece,
  onMergePosts,
  mergingRelease,
  onUnlinkPost,
  unlinkingPost,
  copy,
  locale,
}: {
  selection: ResultsInspectorSelection;
  allPosts: readonly EvaluatedResultsPost[];
  allReleases: readonly EvaluatedResultsRelease[];
  mergeSuggestions: readonly ReleaseMergeSuggestion[];
  onClose: () => void;
  onSelectPost?: (post: EvaluatedResultsPost) => void;
  onCreatePiece?: (target: {
    trackedPostId?: string;
    releaseGroupId?: string;
  }) => void;
  creatingPiece?: boolean;
  onMergePosts?: (input: {
    trackedPostIds: string[];
    releaseGroupId?: string | null;
    title?: string | null;
  }) => void;
  mergingRelease?: boolean;
  onUnlinkPost?: (trackedPostId: string) => void;
  unlinkingPost?: boolean;
  copy: ResultsCopy;
  locale: 'ru' | 'en';
}) {
  const t = useT(undefined, { useSuspense: false });
  const [mergeTargetPostId, setMergeTargetPostId] = useState('');
  const assistantWorkspace = useAssistantWorkspace();
  const selectionIdentity =
    selection.kind === 'release'
      ? `release:${selection.release.id}`
      : `post:${selection.post.id}`;

  useEffect(() => {
    setMergeTargetPostId('');
  }, [selectionIdentity]);

  const primaryPost =
    selection.kind === 'post'
      ? selection.post
      : [...selection.release.adaptations].sort(
          (a, b) => (b.primaryMetricValue ?? -1) - (a.primaryMetricValue ?? -1)
        )[0] ?? null;

  const parentRelease =
    selection.kind === 'release'
      ? selection.release
      : selection.post.releaseGroupId
        ? allReleases.find((r) => r.id === selection.post.releaseGroupId) ??
          null
        : null;

  const matchingSuggestion =
    selection.kind === 'post' && !selection.post.releaseGroupId
      ? mergeSuggestions.find(
          (s) =>
            s.anchorPostId === selection.post.id ||
            s.candidatePostId === selection.post.id
        ) ?? null
      : null;

  const mergeableCandidates =
    selection.kind === 'post'
      ? allPosts.filter(
          (p) =>
            p.id !== selection.post.id &&
            p.integrationId !== selection.post.integrationId
        )
      : [];

  const title =
    selection.kind === 'release'
      ? selection.release.title
      : selection.post.title ||
        selection.post.excerpt ||
        selection.post.externalPostId;

  const pieceId =
    selection.kind === 'release'
      ? selection.release.contentPieceId
      : selection.post.contentPieceId;

  return (
    <SidePanel
      id="cf-results-inspector"
      side="end"
      label={copy.inspector.label}
      copy={{
        resize: copy.inspector.resize,
        hide: copy.inspector.hide,
        show: copy.inspector.show,
      }}
      defaultWidth={400}
      minWidth={320}
      maxWidth={520}
      breakpoint="lg"
      collapsed={false}
      onCollapsedChange={(hidden) => {
        if (hidden) onClose();
      }}
      showHideButton={false}
      className="w-full border-t border-cf-border bg-cf-surface lg:w-auto lg:border-s lg:border-t-0"
      bodyClassName="flex flex-col gap-[20px] p-[20px]"
    >
      <div
        className="flex items-start justify-between gap-[12px]"
        data-results-inspector={selection.kind}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-[8px]">
            {selection.kind === 'post' ? (
              <>
                <PlatformBadge
                  identifier={selection.post.platform}
                  size={24}
                />
                <span className="cf-label-md text-cf-ink">
                  {selection.post.channelName}
                </span>
                <span className="cf-caption text-cf-ink-muted">
                  {copy.formats[selection.post.format]}
                </span>
              </>
            ) : (
              <div className="flex items-center gap-[4px]">
                {selection.release.platforms.map((platform) => (
                  <PlatformBadge
                    key={platform}
                    identifier={platform}
                    size={24}
                  />
                ))}
              </div>
            )}
          </div>
          <h3 className="mt-[8px] break-words cf-heading-md text-cf-ink">
            {title}
          </h3>
        </div>
        <Button variant="quiet" density="dense" onClick={onClose}>
          {copy.inspector.closeAction}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-[8px]">
        {selection.kind === 'post' ? (
          <ResultsVerdictBadge
            verdict={selection.post.verdict}
            ratioToMedian={selection.post.ratioToMedian}
            sampleSize={selection.post.baselineSampleSize}
            copy={copy}
          />
        ) : (
          <ResultsVerdictBadge
            verdict={selection.release.bestVerdict}
            ratioToMedian={selection.release.bestRatioToMedian}
            copy={copy}
          />
        )}

        {selection.kind === 'post' && selection.post.externalUrl ? (
          <a
            href={selection.post.externalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="cf-label-sm text-cf-accent underline"
          >
            {copy.table.openExternalAction}
          </a>
        ) : null}
        {selection.kind === 'post' && (
          <ButtonLink
            href={`/comments?integrationId=${encodeURIComponent(selection.post.integrationId)}&externalPostId=${encodeURIComponent(selection.post.externalPostId)}`}
            variant="quiet"
            density="dense"
          >
            {t('audience_comments_title', 'Comments')}
          </ButtonLink>
        )}
      </div>

      {primaryPost ? (
        <div className="border-t border-cf-border pt-[16px]">
          <div className="flex min-w-0 items-center gap-[4px]">
            <SectionLabel as="h4">{copy.inspector.trajectoryTitle}</SectionLabel>
            <Hint
              label={copy.hintFor(copy.inspector.trajectoryTitle)}
              className="shrink-0"
            >
              {copy.inspector.trajectoryHint}
            </Hint>
          </div>
          <div className="mt-[12px]">
            <ResultsInspectorCurveChart
              trajectory={primaryPost.trajectory}
              labels={copy.inspector.trajectoryBuckets}
              seriesLabel={copy.inspector.trajectoryTitle}
              locale={locale}
            />
          </div>
          <dl className="mt-[12px] grid grid-cols-5 gap-[8px] rounded-[8px] bg-cf-surface-subtle p-[12px]">
            {(
              [
                ['h24', primaryPost.trajectory.h24],
                ['h72', primaryPost.trajectory.h72],
                ['d7', primaryPost.trajectory.d7],
                ['d30', primaryPost.trajectory.d30],
                ['latest', primaryPost.trajectory.latest],
              ] as const
            ).map(([key, val]) => (
              <div key={key} className="min-w-0">
                <dt className="cf-caption text-cf-ink-muted">
                  {copy.inspector.trajectoryBuckets[key]}
                </dt>
                <dd className="mt-[4px] cf-label-sm tabular-nums text-cf-ink">
                  {formatMetricNumber(val, locale)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      {selection.kind === 'post' ? (
        <div className="border-t border-cf-border pt-[16px]">
          <SectionLabel as="h4">{copy.inspector.metricsTitle}</SectionLabel>
          <dl className="mt-[12px] grid grid-cols-2 gap-[12px]">
            {[
              [copy.inspector.views, formatMetricNumber(selection.post.metrics.views, locale)],
              [copy.inspector.reach, formatMetricNumber(selection.post.metrics.reach, locale)],
              [copy.inspector.likes, formatMetricNumber(selection.post.metrics.likes, locale)],
              [copy.inspector.comments, formatMetricNumber(selection.post.metrics.comments, locale)],
              [copy.inspector.shares, formatMetricNumber(selection.post.metrics.shares, locale)],
              [copy.inspector.saves, formatMetricNumber(selection.post.metrics.saves, locale)],
              [copy.inspector.reactions, formatMetricNumber(selection.post.metrics.reactions, locale)],
              [copy.inspector.clicks, formatMetricNumber(selection.post.linkClicks, locale)],
              [copy.inspector.saveRate, formatRatePer1k(selection.post.saveRatePer1k)],
              [copy.inspector.shareRate, formatRatePer1k(selection.post.shareRatePer1k)],
              [copy.inspector.er, formatPercentValue(selection.post.engagementRate)],
              ...(selection.post.metrics.avgViewDurationSeconds !== null
                ? [
                    [
                      copy.inspector.avgWatchDuration,
                      formatMetricNumber(
                        selection.post.metrics.avgViewDurationSeconds,
                        locale
                      ),
                    ],
                  ]
                : []),
              ...(selection.post.metrics.avgViewPercentage !== null
                ? [
                    [
                      copy.inspector.avgWatchPercent,
                      `${selection.post.metrics.avgViewPercentage.toFixed(1)}%`,
                    ],
                  ]
                : []),
            ].map(([label, val]) => (
              <div
                key={label}
                className="rounded-[8px] bg-cf-surface-subtle px-[12px] py-[8px]"
              >
                <dt className="cf-caption text-cf-ink-muted">{label}</dt>
                <dd className="mt-[4px] cf-label-sm tabular-nums text-cf-ink">
                  {val}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      {parentRelease && parentRelease.adaptations.length > 0 ? (
        <div className="border-t border-cf-border pt-[16px]">
          <SectionLabel as="h4">
            {copy.inspector.releaseComparisonTitle}
          </SectionLabel>
          <ul className="mt-[12px] flex flex-col gap-[8px]">
            {parentRelease.adaptations.map((ad) => (
              <li
                key={ad.id}
                className="flex flex-wrap items-center justify-between gap-[8px] rounded-[8px] bg-cf-surface-subtle px-[12px] py-[8px]"
              >
                <div className="flex min-w-0 items-center gap-[8px]">
                  <PlatformBadge identifier={ad.platform} size={16} />
                  {onSelectPost ? (
                    <Button
                      variant="quiet"
                      density="dense"
                      className="min-w-0 truncate"
                      onClick={() => onSelectPost(ad)}
                    >
                      {ad.channelName}
                    </Button>
                  ) : (
                    <span className="truncate cf-body-sm text-cf-ink">
                      {ad.channelName}
                    </span>
                  )}
                  <span className="cf-caption text-cf-ink-muted tabular-nums">
                    {formatShortDate(ad.publishedAt, locale)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-[8px]">
                  <span className="cf-label-sm tabular-nums text-cf-ink">
                    {formatMetricNumber(ad.primaryMetricValue, locale)}
                  </span>
                  <ResultsVerdictBadge
                    verdict={ad.verdict}
                    ratioToMedian={ad.ratioToMedian}
                    sampleSize={ad.baselineSampleSize}
                    copy={copy}
                  />
                  {selection.kind === 'release' &&
                  onUnlinkPost &&
                  parentRelease.adaptations.length > 1 ? (
                    <Button
                      variant="quiet"
                      density="dense"
                      loading={unlinkingPost}
                      loadingLabel={copy.inspector.unlinkingLabel}
                      onClick={() => onUnlinkPost(ad.id)}
                    >
                      {copy.inspector.unlinkFromReleaseCta}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {selection.kind === 'post' && (onMergePosts || onUnlinkPost) ? (
        <div className="border-t border-cf-border pt-[16px]">
          <div className="flex min-w-0 items-center gap-[4px]">
            <SectionLabel as="h4">{copy.inspector.releaseLinkTitle}</SectionLabel>
            <Hint
              label={copy.hintFor(copy.inspector.releaseLinkTitle)}
              className="shrink-0"
            >
              {copy.inspector.releaseLinkHint}
            </Hint>
          </div>
          {selection.post.releaseGroupId && onUnlinkPost ? (
            <div className="mt-[12px]">
              <Button
                variant="secondary"
                density="dense"
                loading={unlinkingPost}
                loadingLabel={copy.inspector.unlinkingLabel}
                onClick={() => onUnlinkPost(selection.post.id)}
              >
                {copy.inspector.unlinkFromReleaseCta}
              </Button>
            </div>
          ) : null}

          {!selection.post.releaseGroupId && onMergePosts ? (
            <div className="mt-[12px] flex flex-col gap-[12px]">
              {matchingSuggestion ? (
                <Button
                  variant="secondary"
                  density="dense"
                  loading={mergingRelease}
                  loadingLabel={copy.inspector.mergingLabel}
                  onClick={() => {
                    const otherId =
                      matchingSuggestion.anchorPostId === selection.post.id
                        ? matchingSuggestion.candidatePostId
                        : matchingSuggestion.anchorPostId;
                    onMergePosts({
                      trackedPostIds: [selection.post.id, otherId],
                      releaseGroupId: matchingSuggestion.candidateReleaseGroupId,
                      title: matchingSuggestion.suggestedTitle,
                    });
                  }}
                >
                  {copy.inspector.mergeWithSuggestionCta(
                    matchingSuggestion.suggestedTitle
                  )}
                </Button>
              ) : null}

              {mergeableCandidates.length > 0 ? (
                <div className="flex flex-col gap-[8px]">
                  <Select
                    standalone
                    density="dense"
                    aria-label={copy.inspector.mergeTargetLabel}
                    value={mergeTargetPostId}
                    onChange={(e) => setMergeTargetPostId(e.currentTarget.value)}
                  >
                    <option value="">
                      {copy.inspector.mergeTargetPlaceholder}
                    </option>
                    {mergeableCandidates.slice(0, 30).map((cand) => (
                      <option key={cand.id} value={cand.id}>
                        {cand.channelName} ·{' '}
                        {(cand.title || cand.excerpt || cand.externalPostId).slice(
                          0,
                          48
                        )}
                      </option>
                    ))}
                  </Select>
                  {mergeTargetPostId ? (
                    <Button
                      variant="secondary"
                      density="dense"
                      loading={mergingRelease}
                      loadingLabel={copy.inspector.mergingLabel}
                      onClick={() => {
                        const target = mergeableCandidates.find(
                          (c) => c.id === mergeTargetPostId
                        );
                        onMergePosts({
                          trackedPostIds: [selection.post.id, mergeTargetPostId],
                          releaseGroupId: target?.releaseGroupId ?? null,
                        });
                        setMergeTargetPostId('');
                      }}
                    >
                      {copy.inspector.mergeConfirmCta}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="mt-auto flex flex-wrap items-center gap-[8px] border-t border-cf-border pt-[16px]">
        {onCreatePiece ? (
          <Button
            variant="primary"
            density="dense"
            loading={creatingPiece}
            loadingLabel={copy.inspector.creatingPieceLabel}
            onClick={() =>
              selection.kind === 'release'
                ? onCreatePiece({ releaseGroupId: selection.release.id })
                : onCreatePiece({ trackedPostId: selection.post.id })
            }
          >
            {copy.inspector.createPieceCta}
          </Button>
        ) : null}

        {pieceId ? (
          <ButtonLink
            href={`/content/pieces/${encodeURIComponent(pieceId)}`}
            variant="secondary"
            density="dense"
          >
            {copy.inspector.openPieceCta}
          </ButtonLink>
        ) : null}

        {assistantWorkspace ? (
          <AssistantContextAction
            context={
              pieceId
                ? {
                    version: 'assistant-work-context/v1',
                    kind: 'piece',
                    id: pieceId,
                    pieceId,
                  }
                : primaryPost
                  ? {
                      version: 'assistant-work-context/v1',
                      kind: 'channel',
                      id: primaryPost.integrationId,
                      channelId: primaryPost.integrationId,
                    }
                  : {
                      version: 'assistant-work-context/v1',
                      kind: 'workspace',
                    }
            }
          />
        ) : null}
      </div>
    </SidePanel>
  );
}
