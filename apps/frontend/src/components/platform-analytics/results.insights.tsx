'use client';

import { Button } from '@contentfactory/react/form/button';
import { Hint, Panel } from '@contentfactory/react/layout';
import { PlatformBadge } from '@contentfactory/react/platform/platform.badge';
import {
  AssistantContextAction,
  useAssistantWorkspace,
} from '@contentfactory/frontend/components/agents/assistant.workspace-context';
import { SectionLabel } from '@contentfactory/frontend/components/ui/section-label';
import { Segmented } from '@contentfactory/frontend/components/ui/segmented';
import { Status } from '@contentfactory/frontend/components/ui/surface';
import type { ResultsCopy } from './results.copy';
import {
  formatMetricNumber,
  formatPercentValue,
  type EvaluatedResultsPost,
  type EvergreenRepublishCandidate,
  type ResultsFormat,
  type ResultsInsightsModel,
} from './results.model';
import { ResultsVerdictBadge } from './results.verdict-badge';

export type EvergreenWindowMode = '60_90' | '60_plus';

function EvergreenCandidateRow({
  candidate,
  copy,
  locale,
  creatingPieceForId,
  onCreatePiece,
  onSelectPost,
}: {
  candidate: EvergreenRepublishCandidate;
  copy: ResultsCopy;
  locale: 'ru' | 'en';
  creatingPieceForId?: string | null;
  onCreatePiece?: (post: EvaluatedResultsPost) => void;
  onSelectPost?: (post: EvaluatedResultsPost) => void;
}) {
  const { post } = candidate;
  const busy = creatingPieceForId === post.id;
  const displayTitle = post.title || post.excerpt || post.externalPostId;
  const assistantWorkspace = useAssistantWorkspace();

  return (
    <div
      className="flex flex-col gap-[12px] rounded-[8px] border border-cf-border bg-cf-surface-subtle p-[16px]"
      data-evergreen-bucket={candidate.bucket}
      data-evergreen-post-id={post.id}
    >
      <div className="flex flex-wrap items-center justify-between gap-[8px]">
        <div className="flex flex-wrap items-center gap-[8px]">
          <PlatformBadge identifier={post.platform} size={24} />
          <span className="cf-label-md text-cf-ink">{post.channelName}</span>
          <span className="cf-caption text-cf-ink-muted">
            {copy.formats[post.format]}
          </span>
          <Status tone="info" density="dense">
            {copy.insights.ageBadge(candidate.ageDays)}
          </Status>
        </div>
        <ResultsVerdictBadge
          verdict={post.verdict}
          ratioToMedian={post.ratioToMedian}
          sampleSize={post.baselineSampleSize}
          copy={copy}
        />
      </div>

      <div>
        <p className="line-clamp-2 break-words cf-body-md text-cf-ink">
          {displayTitle}
        </p>
        <div className="mt-[4px] flex flex-wrap items-center gap-[4px] cf-body-sm text-cf-ink-muted">
          <span>
            {copy.table.columns.attention}:{' '}
            <span className="cf-label-sm tabular-nums text-cf-ink">
              {formatMetricNumber(post.primaryMetricValue, locale)}
            </span>
          </span>
          {post.engagementRate !== null ? (
            <span>
              {'· ER '}
              <span className="cf-label-sm tabular-nums text-cf-ink">
                {formatPercentValue(post.engagementRate)}
              </span>
            </span>
          ) : null}
          <Hint label={copy.hintFor(displayTitle)} className="shrink-0">
            {copy.insights.recommendationLabels[candidate.recommendation]}
          </Hint>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-[8px]">
        {onCreatePiece ? (
          <Button
            variant="primary"
            density="dense"
            loading={busy}
            loadingLabel={copy.insights.creatingPieceLabel}
            onClick={() => onCreatePiece(post)}
          >
            {copy.insights.createPieceCta}
          </Button>
        ) : null}

        {onSelectPost ? (
          <Button
            variant="secondary"
            density="dense"
            onClick={() => onSelectPost(post)}
          >
            {copy.table.inspectAction}
          </Button>
        ) : null}

        {assistantWorkspace ? (
          <AssistantContextAction
            context={{
              version: 'assistant-work-context/v1',
              kind: post.contentPieceId ? 'piece' : 'channel',
              id: post.contentPieceId || post.integrationId,
              ...(post.contentPieceId ? { pieceId: post.contentPieceId } : {}),
              channelId: post.integrationId,
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

export function ResultsInsightsSection({
  insights,
  evergreenWindow,
  onEvergreenWindowChange,
  onFilterByFormat,
  onFilterByTag,
  creatingPieceForId,
  onCreatePiece,
  onSelectPost,
  copy,
  locale,
}: {
  insights: ResultsInsightsModel;
  evergreenWindow: EvergreenWindowMode;
  onEvergreenWindowChange: (mode: EvergreenWindowMode) => void;
  onFilterByFormat?: (format: ResultsFormat) => void;
  onFilterByTag?: (tag: string) => void;
  creatingPieceForId?: string | null;
  onCreatePiece?: (post: EvaluatedResultsPost) => void;
  onSelectPost?: (post: EvaluatedResultsPost) => void;
  copy: ResultsCopy;
  locale: 'ru' | 'en';
}) {
  return (
    <div
      className="grid grid-cols-1 gap-[24px] lg:grid-cols-12"
      data-results-section="insights"
    >
      <Panel
        as="section"
        title={copy.insights.sectionTitle}
        hint={copy.insights.sectionDescription}
        hintLabel={copy.hintFor(copy.insights.sectionTitle)}
        className="min-w-0 lg:col-span-5"
        contentClassName="flex flex-col gap-[20px]"
      >
        <div>
          <SectionLabel as="h3">{copy.insights.formatsTitle}</SectionLabel>
          {insights.formats.length === 0 ? (
            <p className="mt-[8px] cf-body-sm text-cf-ink-muted">
              {copy.insights.formatsEmpty}
            </p>
          ) : (
            <ul className="mt-[12px] flex flex-col gap-[8px]">
              {insights.formats.map((fmt) => (
                <li
                  key={fmt.format}
                  className="flex flex-wrap items-center justify-between gap-[8px] rounded-[8px] bg-cf-surface-subtle px-[12px] py-[8px]"
                >
                  <div className="min-w-0">
                    {onFilterByFormat ? (
                      <Button
                        variant="quiet"
                        density="dense"
                        onClick={() => onFilterByFormat(fmt.format)}
                      >
                        {copy.formats[fmt.format]}
                      </Button>
                    ) : (
                      <span className="cf-label-md text-cf-ink">
                        {copy.formats[fmt.format]}
                      </span>
                    )}
                    <span className="ml-[8px] cf-caption text-cf-ink-muted tabular-nums">
                      {copy.insights.postsShort(fmt.postCount)}
                    </span>
                  </div>
                  <div className="flex items-center gap-[12px] cf-label-sm tabular-nums">
                    <span className="text-cf-ink-muted">
                      {copy.insights.medianShort}:{' '}
                      <strong className="text-cf-ink">
                        {formatMetricNumber(fmt.medianPrimaryMetric, locale)}
                      </strong>
                    </span>
                    <Status
                      tone={
                        fmt.aboveNormShare !== null && fmt.aboveNormShare >= 0.3
                          ? 'accent'
                          : 'neutral'
                      }
                      density="dense"
                    >
                      {copy.insights.aboveNormShort}:{' '}
                      {formatPercentValue(fmt.aboveNormShare)}
                    </Status>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="border-t border-cf-border pt-[16px]">
          <div className="flex min-w-0 items-center gap-[4px]">
            <SectionLabel as="h3">{copy.insights.tagsTitle}</SectionLabel>
            <Hint
              label={copy.hintFor(copy.insights.tagsTitle)}
              className="shrink-0"
            >
              {copy.insights.tagsHint}
            </Hint>
          </div>
          {insights.tags.length === 0 ? (
            <p className="mt-[8px] cf-body-sm text-cf-ink-muted">
              {copy.insights.tagsEmpty}
            </p>
          ) : (
            <ul className="mt-[12px] flex flex-col gap-[8px]">
              {insights.tags.slice(0, 12).map((tagRow) => (
                <li
                  key={tagRow.tag}
                  className="flex flex-wrap items-center justify-between gap-[8px] rounded-[8px] bg-cf-surface-subtle px-[12px] py-[8px]"
                >
                  <div className="min-w-0">
                    {onFilterByTag ? (
                      <Button
                        variant="quiet"
                        density="dense"
                        onClick={() => onFilterByTag(tagRow.tag)}
                      >
                        #{tagRow.tag}
                      </Button>
                    ) : (
                      <span className="cf-label-md text-cf-ink">
                        #{tagRow.tag}
                      </span>
                    )}
                    <span className="ml-[8px] cf-caption text-cf-ink-muted tabular-nums">
                      {copy.insights.postsShort(tagRow.postCount)}
                    </span>
                  </div>
                  <div className="flex items-center gap-[12px] cf-label-sm tabular-nums">
                    <span className="text-cf-ink-muted">
                      {copy.insights.medianShort}:{' '}
                      <strong className="text-cf-ink">
                        {formatMetricNumber(tagRow.medianPrimaryMetric, locale)}
                      </strong>
                    </span>
                    <Status
                      tone={
                        tagRow.aboveNormShare !== null &&
                        tagRow.aboveNormShare >= 0.3
                          ? 'accent'
                          : 'neutral'
                      }
                      density="dense"
                    >
                      {copy.insights.aboveNormShort}:{' '}
                      {formatPercentValue(tagRow.aboveNormShare)}
                    </Status>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>

      <Panel
        as="section"
        title={copy.insights.evergreenTitle}
        hint={copy.insights.evergreenDescription}
        hintLabel={copy.hintFor(copy.insights.evergreenTitle)}
        actions={
          <Segmented
            label={copy.insights.windowLabel}
            value={evergreenWindow}
            onChange={onEvergreenWindowChange}
            options={[
              { value: '60_90', label: copy.insights.window60to90 },
              { value: '60_plus', label: copy.insights.window60Plus },
            ]}
          />
        }
        className="min-w-0 lg:col-span-7"
        contentClassName="flex flex-col gap-[20px]"
        data-results-section="evergreen"
      >
        <div>
          <div className="flex min-w-0 items-center gap-[4px]">
            <SectionLabel as="h3">{copy.insights.provenHitsTitle}</SectionLabel>
            <Hint
              label={copy.hintFor(copy.insights.provenHitsTitle)}
              className="shrink-0"
            >
              {copy.insights.provenHitsDescription}
            </Hint>
          </div>
          {insights.evergreen.provenHits.length === 0 ? (
            <p className="mt-[12px] rounded-[8px] bg-cf-surface-subtle p-[12px] cf-body-sm text-cf-ink-muted">
              {copy.insights.evergreenEmpty}
            </p>
          ) : (
            <div className="mt-[12px] flex flex-col gap-[12px]">
              {insights.evergreen.provenHits.slice(0, 5).map((item) => (
                <EvergreenCandidateRow
                  key={item.post.id}
                  candidate={item}
                  copy={copy}
                  locale={locale}
                  creatingPieceForId={creatingPieceForId}
                  onCreatePiece={onCreatePiece}
                  onSelectPost={onSelectPost}
                />
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-cf-border pt-[16px]">
          <div className="flex min-w-0 items-center gap-[4px]">
            <SectionLabel as="h3">{copy.insights.underReachedTitle}</SectionLabel>
            <Hint
              label={copy.hintFor(copy.insights.underReachedTitle)}
              className="shrink-0"
            >
              {copy.insights.underReachedDescription}
            </Hint>
          </div>
          {insights.evergreen.highEngagementLowReach.length === 0 ? (
            <p className="mt-[12px] rounded-[8px] bg-cf-surface-subtle p-[12px] cf-body-sm text-cf-ink-muted">
              {copy.insights.evergreenEmpty}
            </p>
          ) : (
            <div className="mt-[12px] flex flex-col gap-[12px]">
              {insights.evergreen.highEngagementLowReach
                .slice(0, 5)
                .map((item) => (
                  <EvergreenCandidateRow
                    key={item.post.id}
                    candidate={item}
                    copy={copy}
                    locale={locale}
                    creatingPieceForId={creatingPieceForId}
                    onCreatePiece={onCreatePiece}
                    onSelectPost={onSelectPost}
                  />
                ))}
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
