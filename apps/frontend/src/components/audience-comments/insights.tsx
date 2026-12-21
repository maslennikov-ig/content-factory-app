'use client';

import { useState, type ReactNode } from 'react';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { Button } from '@contentfactory/react/form/button';
import { ButtonLink } from '@contentfactory/react/form/button-link';
import { Textarea } from '@contentfactory/react/form/textarea';
import type {
  AudienceInsightsReport,
  CommentCalibrationReport,
} from '@contentfactory/nestjs-libraries/audience-comments/audience-comments.types';
import { useUser } from '../layout/user.context';
import { ConfirmButton } from '../ui/confirm-button';
import { Disclosure } from '../ui/disclosure';
import { Segmented } from '../ui/segmented';
import { EmptyState, ErrorState, SkeletonRows } from '../ui/surface';

const API = '/audience-comments';

type Props = {
  section: 'insights' | 'calibration';
  integrationId?: string;
  restrictionKey: string;
  canEdit: boolean;
  onThread: (id: string) => void;
};

function useReport<T>(
  endpoint: string,
  integrationId?: string,
  restrictionKey?: string
) {
  const request = useFetch();
  const user = useUser();
  const path =
    API +
    endpoint +
    (integrationId
      ? '?integrationId=' + encodeURIComponent(integrationId)
      : '');
  return useSWR<T>(
    user?.orgId ? [path, user.orgId, user.id, restrictionKey] : null,
    async () => {
      const response = await request(path);
      if (!response.ok) throw new Error('Comments report unavailable');
      return response.json();
    },
    { shouldRetryOnError: false }
  );
}

function ReportGroup({
  title,
  count,
  children,
  defaultOpen = false,
}: {
  title: string;
  count?: number;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <Disclosure
      summary={
        <span className="flex items-center justify-between gap-3">
          <span className="cf-label-md text-cf-ink">{title}</span>
          {count !== undefined && (
            <span className="cf-caption text-cf-ink-muted tabular-nums">
              {count}
            </span>
          )}
        </span>
      }
      defaultOpen={defaultOpen}
      className="border-b border-cf-border"
      triggerClassName="px-0"
      contentClassName="flex min-w-0 flex-col gap-3 pb-4"
    >
      {children}
    </Disclosure>
  );
}

function ReportPending({
  error,
  onRetry,
}: {
  error: boolean;
  onRetry: () => void;
}) {
  const t = useT();
  return error ? (
    <ErrorState
      title={t(
        'audience_comments_insights_load_failed',
        'Could not load the report'
      )}
      action={
        <Button variant="quiet" onClick={onRetry}>
          {t('refresh', 'Refresh')}
        </Button>
      }
    />
  ) : (
    <SkeletonRows rows={3} label={t('loading', 'Loading')} />
  );
}

function ThreadLinks({
  ids,
  onThread,
}: {
  ids: string[];
  onThread: Props['onThread'];
}) {
  const t = useT();
  const unique = [...new Set(ids)];
  return (
    <div className="flex flex-wrap gap-1">
      {unique.map((id, index) => (
        <Button
          key={id}
          variant="quiet"
          density="dense"
          className="max-w-full"
          onClick={() => onThread(id)}
        >
          {unique.length === 1
            ? t('audience_comments_insights_open_comment', 'Open comment')
            : t(
                'audience_comments_insights_comment_number',
                'Comment {{number}}',
                { number: index + 1 }
              )}
        </Button>
      ))}
    </div>
  );
}

function IdeaRow({
  title,
  ids,
  canEdit,
  onThread,
}: {
  title: string;
  ids: string[];
  canEdit: boolean;
  onThread: Props['onThread'];
}) {
  const t = useT();
  const request = useFetch();
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>(
    'idle'
  );

  async function createIdea() {
    setState('saving');
    try {
      const response = await request(API + '/ideas', {
        method: 'POST',
        body: JSON.stringify({ threadIds: ids, title }),
      });
      if (!response.ok) throw new Error('Idea unavailable');
      setState('saved');
    } catch {
      setState('failed');
    }
  }

  return (
    <li className="flex min-w-0 flex-col gap-2 py-3">
      <p className="cf-body-md break-words text-cf-ink">{title}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ThreadLinks ids={ids} onThread={onThread} />
        {canEdit &&
          (state === 'saved' ? (
            <ButtonLink
              variant="quiet"
              density="dense"
              href="/content?tab=leads"
            >
              {t('audience_comments_insights_idea_saved', 'Idea saved · Open')}
            </ButtonLink>
          ) : (
            <Button
              variant="secondary"
              density="dense"
              disabled={!ids.length}
              loading={state === 'saving'}
              loadingLabel={t('saving', 'Saving…')}
              onClick={() => void createIdea()}
            >
              {t('audience_comments_insights_save_idea', 'Save as idea')}
            </Button>
          ))}
      </div>
      {state === 'failed' && (
        <p role="alert" className="cf-body-sm text-cf-danger">
          {t('error_occurred', 'An error occurred. Please try again.')}
        </p>
      )}
      {state === 'saved' && (
        <span role="status" className="sr-only">
          {t('audience_comments_insights_idea_saved', 'Idea saved · Open')}
        </span>
      )}
    </li>
  );
}

function AudienceReport({
  integrationId,
  restrictionKey,
  canEdit,
  onThread,
}: Omit<Props, 'section'>) {
  const t = useT();
  const report = useReport<AudienceInsightsReport>(
    '/insights',
    integrationId,
    restrictionKey
  );
  if (!report.data || report.error)
    return (
      <ReportPending
        error={!!report.error}
        onRetry={() => void report.mutate()}
      />
    );
  const data = report.data;
  const topics = [
    {
      label: t(
        'audience_comments_insights_questions',
        'Frequently asked questions'
      ),
      items: data.frequentlyAskedQuestions,
    },
    {
      label: t('audience_comments_insights_problems', 'Recurring problems'),
      items: data.recurringProblems,
    },
    {
      label: t('audience_comments_insights_requests', 'Requests for tutorials'),
      items: data.tutorialRequests,
    },
    {
      label: t('audience_comments_insights_discussions', 'Discussion topics'),
      items: data.discussionTopics,
    },
    {
      label: t(
        'audience_comments_insights_objections',
        'Objections and criticism'
      ),
      items: data.objectionsAndCriticism,
    },
    {
      label: t(
        'audience_comments_insights_unclear_posts',
        'Posts that need clarification'
      ),
      items: data.confusingPublications.map((item) => ({
        topic:
          item.postTitle ||
          t('audience_comments_insights_untitled_post', 'Untitled post'),
        count: item.count,
        sampleThreadIds: item.threadIds,
      })),
    },
  ];
  const anyInsights =
    topics.some(({ items }) => items.length) ||
    data.potentialCustomers.length ||
    data.suggestedContentSubjects.length;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="cf-body-sm text-cf-ink-muted">
        {t(
          'audience_comments_insights_period',
          'The last 30 days, up to 100 recent comment threads.'
        )}
      </p>
      {!canEdit && (
        <p className="cf-body-sm text-cf-ink-muted">
          {t(
            'audience_comments_insights_readonly',
            'Workspace editors and administrators can make changes here.'
          )}
        </p>
      )}
      {anyInsights ? (
        <>
          <ReportGroup
            title={t('audience_comments_insights_ideas', 'Content ideas')}
            count={data.suggestedContentSubjects.length}
            defaultOpen={data.suggestedContentSubjects.length > 0}
          >
            {data.suggestedContentSubjects.length ? (
              <ul className="divide-y divide-cf-border">
                {data.suggestedContentSubjects.map((idea) => (
                  <IdeaRow
                    key={idea.sourceThreadIds.join(',')}
                    title={idea.title}
                    ids={idea.sourceThreadIds}
                    canEdit={canEdit}
                    onThread={onThread}
                  />
                ))}
              </ul>
            ) : (
              <p className="cf-body-sm text-cf-ink-muted">
                {t('audience_comments_insights_empty', 'Nothing to show yet.')}
              </p>
            )}
          </ReportGroup>
          <ReportGroup
            title={t('audience_comments_insights_leads', 'Potential customers')}
            count={data.potentialCustomers.length}
            defaultOpen={
              !data.suggestedContentSubjects.length &&
              data.potentialCustomers.length > 0
            }
          >
            {data.potentialCustomers.length ? (
              <ul className="divide-y divide-cf-border">
                {data.potentialCustomers.map((lead) => (
                  <li
                    key={lead.threadId}
                    className="flex min-w-0 flex-col gap-2 py-3"
                  >
                    <p className="cf-label-md break-words text-cf-ink">
                      {lead.author}{' '}
                      <span className="cf-caption text-cf-ink-muted">
                        · {lead.platform}
                      </span>
                    </p>
                    <p className="cf-body-md break-words text-cf-ink">
                      {lead.excerpt}
                    </p>
                    {lead.reason && (
                      <Disclosure
                        summary={t(
                          'audience_comments_insights_lead_reason',
                          'Why this may be a lead'
                        )}
                        contentClassName="px-3 pb-2"
                      >
                        <p className="cf-body-sm break-words text-cf-ink-muted">
                          {lead.reason}
                        </p>
                      </Disclosure>
                    )}
                    <ThreadLinks ids={[lead.threadId]} onThread={onThread} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="cf-body-sm text-cf-ink-muted">
                {t('audience_comments_insights_empty', 'Nothing to show yet.')}
              </p>
            )}
          </ReportGroup>
          {topics
            .filter(({ items }) => items.length)
            .map(({ label, items }) => (
              <ReportGroup key={label} title={label} count={items.length}>
                <ul className="divide-y divide-cf-border">
                  {items.map((item, index) => (
                    <li
                      key={item.sampleThreadIds[0] || index}
                      className="flex min-w-0 flex-col gap-2 py-3"
                    >
                      <p className="flex items-start gap-3 cf-body-md text-cf-ink">
                        <span className="min-w-0 flex-1 break-words">
                          {item.topic}
                        </span>
                        <span className="cf-caption text-cf-ink-muted tabular-nums">
                          {item.count}
                        </span>
                      </p>
                      <ThreadLinks
                        ids={item.sampleThreadIds}
                        onThread={onThread}
                      />
                    </li>
                  ))}
                </ul>
              </ReportGroup>
            ))}
        </>
      ) : (
        <EmptyState
          title={t('audience_comments_insights_empty', 'Nothing to show yet.')}
          description={t(
            'audience_comments_insights_empty_description',
            'Insights will appear as audience comments are collected and classified.'
          )}
        />
      )}
    </div>
  );
}

type RuleKind = 'STYLE' | 'FACT';

function RuleEditor({
  integrationId,
  eventId,
  onSaved,
}: {
  integrationId: string;
  eventId?: string;
  onSaved: () => void;
}) {
  const t = useT();
  const request = useFetch();
  const [instruction, setInstruction] = useState('');
  const [kind, setKind] = useState<RuleKind>('STYLE');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>(
    'idle'
  );

  async function applyRule() {
    setState('saving');
    try {
      const response = await request(API + '/learning/rules', {
        method: 'POST',
        body: JSON.stringify({
          integrationId,
          eventId,
          instruction: instruction.trim(),
          kind,
        }),
      });
      if (!response.ok) throw new Error('Rule unavailable');
      setInstruction('');
      setState('saved');
      onSaved();
    } catch {
      setState('failed');
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Segmented<RuleKind>
        label={t('audience_comments_insights_rule_kind', 'Rule type')}
        value={kind}
        options={[
          { value: 'STYLE', label: t('style', 'Style') },
          {
            value: 'FACT',
            label: t('audience_comments_insights_fact', 'Fact'),
          },
        ]}
        onChange={setKind}
        wrap
      />
      <Textarea
        disableForm
        name="instruction"
        label={t(
          'audience_comments_insights_instruction',
          'What should the assistant remember?'
        )}
        translationKey="audience_comments_insights_instruction"
        layout="content"
        className="w-full"
        value={instruction}
        maxLength={1000}
        disabled={state === 'saving'}
        onChange={(event) => {
          setInstruction(event.target.value);
          if (state === 'saved') setState('idle');
        }}
      />
      <div>
        <Button
          variant="secondary"
          disabled={!instruction.trim()}
          loading={state === 'saving'}
          loadingLabel={t('saving', 'Saving…')}
          onClick={() => void applyRule()}
        >
          {t('audience_comments_insights_apply_rule', 'Apply rule')}
        </Button>
      </div>
      {state === 'saved' && (
        <p role="status" className="cf-body-sm text-cf-accent">
          {t(
            'audience_comments_insights_rule_saved',
            'Rule applied to future replies.'
          )}
        </p>
      )}
      {state === 'failed' && (
        <p role="alert" className="cf-body-sm text-cf-danger">
          {t('error_occurred', 'An error occurred. Please try again.')}
        </p>
      )}
    </div>
  );
}

function AppliedRule({
  entry,
  channel,
  canEdit,
  onSaved,
}: {
  entry: CommentCalibrationReport['appliedRules'][number];
  channel?: string;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const t = useT();
  const request = useFetch();
  const instruction =
    typeof entry.rule.instruction === 'string' ? entry.rule.instruction : '';
  const kind = entry.rule.kind === 'FACT' ? 'FACT' : 'STYLE';
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>(
    'idle'
  );
  async function revertRule() {
    setState('saving');
    try {
      const response = await request(API + '/learning/rules', {
        method: 'POST',
        body: JSON.stringify({
          integrationId: entry.integrationId,
          eventId: entry.id,
          instruction,
          kind,
          revert: true,
        }),
      });
      if (!response.ok) throw new Error('Rule unavailable');
      setState('saved');
      onSaved();
    } catch {
      setState('failed');
    }
  }

  if (state === 'saved') return null;
  return (
    <li className="flex min-w-0 flex-col gap-2 py-3">
      <p className="cf-caption break-words text-cf-ink-muted">
        {kind === 'FACT'
          ? t('audience_comments_insights_fact', 'Fact')
          : t('style', 'Style')}
        {channel ? ' · ' + channel : ''}
      </p>
      <p className="cf-body-md break-words whitespace-pre-wrap text-cf-ink">
        {instruction}
      </p>
      {canEdit && (
        <div>
          <ConfirmButton
            label={t('audience_comments_insights_revert_rule', 'Revert rule')}
            armedLabel={t(
              'audience_comments_insights_revert_confirm',
              'Revert this rule?'
            )}
            loading={state === 'saving'}
            loadingLabel={t('saving', 'Saving…')}
            onConfirm={() => void revertRule()}
          />
        </div>
      )}
      {state === 'failed' && (
        <p role="alert" className="cf-body-sm text-cf-danger">
          {t('error_occurred', 'An error occurred. Please try again.')}
        </p>
      )}
    </li>
  );
}

function Calibration({
  integrationId,
  restrictionKey,
  canEdit,
}: Pick<Props, 'integrationId' | 'restrictionKey' | 'canEdit'>) {
  const t = useT();
  const report = useReport<CommentCalibrationReport>(
    '/calibration',
    integrationId,
    restrictionKey
  );
  const capabilities = useReport<{
    channels: { integrationId: string; name: string }[];
  }>('/capabilities');
  if (!report.data || report.error)
    return (
      <ReportPending
        error={!!report.error}
        onRetry={() => void report.mutate()}
      />
    );
  const data = report.data;
  const channels = new Map(
    capabilities.data?.channels.map((channel) => [
      channel.integrationId,
      channel.name,
    ])
  );
  const channelName = (id: string) => channels.get(id) || id;
  const refresh = () => {
    void report.mutate().catch(() => undefined);
  };
  const metrics = [
    [
      t('audience_comments_insights_unchanged', 'Approved unchanged'),
      data.approvedUnchanged,
    ],
    [
      t('audience_comments_insights_edited', 'Approved with edits'),
      data.approvedWithEdits,
    ],
    [t('audience_comments_insights_dismissed', 'Dismissed'), data.dismissed],
    [t('audience_comments_insights_escalated', 'Escalated'), data.escalated],
    [
      t('audience_comments_insights_edit_share', 'Average share edited'),
      data.averageEditShare === null
        ? '—'
        : Math.round(data.averageEditShare * 100) + '%',
    ],
  ];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section className="flex flex-col gap-2">
        <p className="cf-heading-md text-cf-ink">
          {t('audience_comments_insights_evaluated', 'Replies reviewed')}{' '}
          <span className="cf-caption text-cf-ink-muted tabular-nums">
            {data.totalEvaluated} / {data.targetWindow.min}–
            {data.targetWindow.max}
          </span>
        </p>
        <p className="cf-body-sm text-cf-ink-muted">
          {data.readyForBroaderAutomation
            ? t(
                'audience_comments_insights_ready',
                'Calibration suggests readiness for broader automation.'
              )
            : t(
                'audience_comments_insights_keep_reviewing',
                'Keep reviewing replies to calibrate the assistant.'
              )}
        </p>
        <Disclosure
          summary={t('details', 'Details')}
          contentClassName="flex flex-col gap-3 pb-2"
        >
          <dl className="flex flex-col gap-2">
            {metrics.map(([label, value]) => (
              <div key={label} className="flex justify-between gap-4">
                <dt className="cf-body-sm text-cf-ink-muted">{label}</dt>
                <dd className="cf-caption text-cf-ink tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {!!data.topCorrectionPatterns.length && (
            <>
              <h3 className="cf-label-md text-cf-ink">
                {t('audience_comments_insights_patterns', 'Common corrections')}
              </h3>
              <ul className="divide-y divide-cf-border">
                {data.topCorrectionPatterns.map((item) => (
                  <li
                    key={item.pattern}
                    className="flex items-start gap-3 py-2 cf-body-sm text-cf-ink-muted"
                  >
                    <span className="min-w-0 flex-1 break-words">
                      {item.pattern}
                    </span>
                    <span className="cf-caption tabular-nums">
                      {item.count}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Disclosure>
      </section>
      {!canEdit && (
        <p className="cf-body-sm text-cf-ink-muted">
          {t(
            'audience_comments_insights_readonly',
            'Workspace editors and administrators can make changes here.'
          )}
        </p>
      )}
      <ReportGroup
        title={t('audience_comments_insights_active_rules', 'Active rules')}
        count={data.appliedRules.length}
        defaultOpen={data.appliedRules.length > 0}
      >
        {data.appliedRules.length ? (
          <ul className="divide-y divide-cf-border">
            {data.appliedRules.map((entry) => (
              <AppliedRule
                key={entry.id}
                entry={entry}
                channel={
                  integrationId ? undefined : channelName(entry.integrationId)
                }
                canEdit={canEdit}
                onSaved={refresh}
              />
            ))}
          </ul>
        ) : (
          <p className="cf-body-sm text-cf-ink-muted">
            {t('audience_comments_insights_empty', 'Nothing to show yet.')}
          </p>
        )}
        {canEdit && (
          <Disclosure
            summary={t('audience_comments_insights_add_rule', 'Add rule')}
            contentClassName="flex flex-col gap-3 px-1 pb-2"
          >
            {integrationId ? (
              <RuleEditor integrationId={integrationId} onSaved={refresh} />
            ) : (
              <p className="cf-body-sm text-cf-ink-muted">
                {t('select_channel_first', 'Pick a channel')}
              </p>
            )}
          </Disclosure>
        )}
      </ReportGroup>
      <ReportGroup
        title={t('audience_comments_insights_examples', 'Edited replies')}
        count={data.pendingLearningSuggestions.length}
        defaultOpen={
          data.pendingLearningSuggestions.length > 0 &&
          !data.appliedRules.length
        }
      >
        {data.pendingLearningSuggestions.length ? (
          <ul className="divide-y divide-cf-border">
            {data.pendingLearningSuggestions.map((example) => (
              <li key={example.id} className="py-2">
                <Disclosure
                  summary={
                    <span className="block min-w-0">
                      {!integrationId && (
                        <span className="block cf-caption break-words text-cf-ink-muted">
                          {channelName(example.integrationId)}
                        </span>
                      )}
                      <span className="block cf-body-sm break-words line-clamp-2">
                        {example.finalText ||
                          example.suggestedText ||
                          t('details', 'Details')}
                      </span>
                    </span>
                  }
                  contentClassName="flex min-w-0 flex-col gap-3 px-2 py-3"
                >
                  {example.suggestedText && (
                    <div>
                      <p className="cf-label-md text-cf-ink-muted">
                        {t(
                          'audience_comments_insights_original',
                          'Suggested reply'
                        )}
                      </p>
                      <p className="cf-body-sm break-words whitespace-pre-wrap">
                        {example.suggestedText}
                      </p>
                    </div>
                  )}
                  {example.finalText && (
                    <div>
                      <p className="cf-label-md text-cf-ink-muted">
                        {t(
                          'audience_comments_insights_final',
                          'Your edited reply'
                        )}
                      </p>
                      <p className="cf-body-sm break-words whitespace-pre-wrap">
                        {example.finalText}
                      </p>
                    </div>
                  )}
                  {canEdit && (
                    <RuleEditor
                      integrationId={example.integrationId}
                      eventId={example.id}
                      onSaved={refresh}
                    />
                  )}
                </Disclosure>
              </li>
            ))}
          </ul>
        ) : (
          <p className="cf-body-sm text-cf-ink-muted">
            {t(
              'audience_comments_insights_no_edits',
              'Edited replies will appear here after review.'
            )}
          </p>
        )}
      </ReportGroup>
    </div>
  );
}

export function CommentsInsights({
  section,
  integrationId,
  restrictionKey,
  canEdit,
  onThread,
}: Props) {
  const user = useUser();
  const scope = JSON.stringify([
    user?.orgId,
    user?.id,
    integrationId,
    restrictionKey,
  ]);
  return section === 'insights' ? (
    <AudienceReport
      key={scope}
      integrationId={integrationId}
      restrictionKey={restrictionKey}
      canEdit={canEdit}
      onThread={onThread}
    />
  ) : (
    <Calibration
      key={scope}
      integrationId={integrationId}
      restrictionKey={restrictionKey}
      canEdit={canEdit}
    />
  );
}
