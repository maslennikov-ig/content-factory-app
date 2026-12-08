'use client';

import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  ResultsDailyPoint,
  ResultsTrajectoryPoints,
} from './results.model';
import { formatMetricNumber } from './results.model';

export type ResultsChartMetricKey = 'views' | 'interactions' | 'clicks';

export function ResultsDailyTrendChart({
  data,
  metricKey,
  seriesLabel,
  emptyLabel,
  locale,
}: {
  data: readonly ResultsDailyPoint[];
  metricKey: ResultsChartMetricKey;
  seriesLabel: string;
  emptyLabel: string;
  locale: 'ru' | 'en';
}) {
  const hasAnySignal = data.some(
    (d) => (d[metricKey] ?? 0) > 0 || d.postsPublished > 0
  );
  if (!data.length || !hasAnySignal) {
    return (
      <div className="flex h-[200px] items-center justify-center rounded-[8px] bg-cf-surface-subtle px-[16px] cf-body-sm text-cf-ink-muted">
        {emptyLabel}
      </div>
    );
  }

  const chartData = data.map((d) => {
    const month = d.date.slice(5, 7);
    const day = d.date.slice(8, 10);
    return {
      date:
        month && day
          ? locale === 'ru'
            ? `${day}.${month}`
            : `${month}-${day}`
          : d.date.slice(5),
      value: d[metricKey] ?? 0,
    };
  });

  return (
    <div
      className="h-[220px] w-full min-w-0"
      data-results-chart="daily-trend"
      aria-label={seriesLabel}
    >
      <ResponsiveContainer
        width="100%"
        height={220}
        initialDimension={{ width: 640, height: 220 }}
      >
        <AreaChart
          data={chartData}
          margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
        >
          <CartesianGrid
            stroke="var(--cf-border)"
            strokeDasharray="3 3"
            vertical={false}
          />
          <XAxis
            dataKey="date"
            stroke="var(--cf-ink-muted)"
            tick={{ fill: 'var(--cf-ink-muted)', fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: 'var(--cf-border)' }}
          />
          <YAxis
            stroke="var(--cf-ink-muted)"
            tick={{ fill: 'var(--cf-ink-muted)', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            width={48}
            tickFormatter={(v) => formatMetricNumber(Number(v), locale)}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: 'var(--cf-surface-raised)',
              borderColor: 'var(--cf-border-strong)',
              borderRadius: '8px',
              color: 'var(--cf-ink)',
            }}
            labelStyle={{ color: 'var(--cf-ink-muted)' }}
            formatter={(value: unknown) => [
              formatMetricNumber(Number(value), locale),
              seriesLabel,
            ]}
          />
          <Area
            type="monotone"
            dataKey="value"
            name={seriesLabel}
            stroke="var(--cf-accent)"
            strokeWidth={2}
            fill="var(--cf-accent-soft)"
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ResultsTrajectorySparkline({
  trajectory,
  labels,
  locale = 'ru',
}: {
  trajectory: ResultsTrajectoryPoints;
  labels: {
    h24: string;
    h72: string;
    d7: string;
    d30: string;
    latest: string;
  };
  locale?: 'ru' | 'en';
}) {
  const rawPoints = [
    { step: labels.h24, value: trajectory.h24 },
    { step: labels.h72, value: trajectory.h72 },
    { step: labels.d7, value: trajectory.d7 },
    { step: labels.d30, value: trajectory.d30 },
    { step: labels.latest, value: trajectory.latest },
  ].filter((p): p is { step: string; value: number } => p.value !== null);

  if (rawPoints.length < 2) {
    return (
      <span className="cf-caption text-cf-ink-muted tabular-nums">
        {rawPoints.length === 1
          ? `${rawPoints[0].step}: ${formatMetricNumber(rawPoints[0].value, locale)}`
          : '—'}
      </span>
    );
  }

  return (
    <div
      className="inline-flex h-[28px] w-[112px] items-center"
      data-results-sparkline="trajectory"
    >
      <LineChart
        width={112}
        height={28}
        data={rawPoints}
        margin={{ top: 4, right: 4, left: 4, bottom: 4 }}
      >
        <Line
          type="monotone"
          dataKey="value"
          stroke="var(--cf-accent)"
          strokeWidth={1.75}
          dot={{ r: 2, fill: 'var(--cf-accent)', strokeWidth: 0 }}
          isAnimationActive={false}
        />
      </LineChart>
    </div>
  );
}

export function ResultsInspectorCurveChart({
  trajectory,
  labels,
  seriesLabel,
  locale,
}: {
  trajectory: ResultsTrajectoryPoints;
  labels: {
    h24: string;
    h72: string;
    d7: string;
    d30: string;
    latest: string;
  };
  seriesLabel?: string;
  locale: 'ru' | 'en';
}) {
  const points = [
    { step: labels.h24, value: trajectory.h24 },
    { step: labels.h72, value: trajectory.h72 },
    { step: labels.d7, value: trajectory.d7 },
    { step: labels.d30, value: trajectory.d30 },
    { step: labels.latest, value: trajectory.latest },
  ].filter((p): p is { step: string; value: number } => p.value !== null);

  if (!points.length) {
    return (
      <div className="rounded-[8px] bg-cf-surface-subtle p-[12px] cf-body-sm text-cf-ink-muted">
        —
      </div>
    );
  }

  return (
    <div className="h-[160px] w-full min-w-0" data-results-chart="inspector-curve">
      <ResponsiveContainer
        width="100%"
        height={160}
        initialDimension={{ width: 320, height: 160 }}
      >
        <LineChart
          data={points}
          margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
        >
          <CartesianGrid
            stroke="var(--cf-border)"
            strokeDasharray="3 3"
            vertical={false}
          />
          <XAxis
            dataKey="step"
            stroke="var(--cf-ink-muted)"
            tick={{ fill: 'var(--cf-ink-muted)', fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: 'var(--cf-border)' }}
          />
          <YAxis
            stroke="var(--cf-ink-muted)"
            tick={{ fill: 'var(--cf-ink-muted)', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            width={44}
            tickFormatter={(v) => formatMetricNumber(Number(v), locale)}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: 'var(--cf-surface-raised)',
              borderColor: 'var(--cf-border-strong)',
              borderRadius: '8px',
              color: 'var(--cf-ink)',
            }}
            formatter={(v: unknown) => [
              formatMetricNumber(Number(v), locale),
              seriesLabel ?? labels.latest,
            ]}
          />
          <Line
            type="monotone"
            dataKey="value"
            stroke="var(--cf-accent)"
            strokeWidth={2}
            dot={{ r: 3, fill: 'var(--cf-accent)', strokeWidth: 0 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
