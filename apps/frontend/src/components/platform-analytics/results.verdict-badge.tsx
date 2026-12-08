'use client';

import type { ReactNode } from 'react';
import { Hint } from '@contentfactory/react/layout/hint';
import { Status } from '@contentfactory/frontend/components/ui/surface';
import type { ResultsCopy } from './results.copy';
import {
  formatRatioMultiplier,
  type ResultsVerdict,
} from './results.model';

function VerdictIcon({ verdict }: { verdict: ResultsVerdict }): ReactNode {
  switch (verdict) {
    case 'viral':
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path
            d="M2.5 9.5L9.5 2.5M9.5 2.5H4.5M9.5 2.5V7.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'above_norm':
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path
            d="M6 9.5V2.5M6 2.5L3 5.5M6 2.5L9 5.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'norm':
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path
            d="M2.5 6H9.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'below_norm':
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path
            d="M6 2.5V9.5M6 9.5L3 6.5M6 9.5L9 6.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'collecting':
    case 'policy_restricted':
    default:
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <circle cx="6" cy="6" r="4" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M6 4V6L7.25 7"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}

function toneOfVerdict(
  verdict: ResultsVerdict
): 'accent' | 'neutral' | 'warning' | 'info' {
  switch (verdict) {
    case 'viral':
    case 'above_norm':
      return 'accent';
    case 'below_norm':
      return 'warning';
    case 'collecting':
      return 'info';
    case 'norm':
    case 'policy_restricted':
    default:
      return 'neutral';
  }
}

export function ResultsVerdictBadge({
  verdict,
  ratioToMedian,
  sampleSize,
  copy,
}: {
  verdict: ResultsVerdict;
  ratioToMedian: number | null;
  sampleSize?: number;
  copy: ResultsCopy;
}) {
  const ratioText = formatRatioMultiplier(ratioToMedian);
  const label = ratioText
    ? `${copy.verdicts[verdict]} · ${ratioText}`
    : copy.verdicts[verdict];

  const badge = (
    <Status
      tone={toneOfVerdict(verdict)}
      density="dense"
      icon={<VerdictIcon verdict={verdict} />}
      data-results-verdict={verdict}
    >
      {label}
    </Status>
  );

  if (verdict === 'collecting') {
    return (
      <span className="inline-flex items-center gap-[4px]">
        {badge}
        <Hint label={copy.verdicts.collecting}>
          {copy.table.collectingBaselineHint(sampleSize ?? 0)}
        </Hint>
      </span>
    );
  }

  if (verdict === 'policy_restricted') {
    return (
      <span className="inline-flex items-center gap-[4px]">
        {badge}
        <Hint label={copy.verdicts.policy_restricted}>
          {copy.table.youtubePolicyHint}
        </Hint>
      </span>
    );
  }

  return badge;
}
