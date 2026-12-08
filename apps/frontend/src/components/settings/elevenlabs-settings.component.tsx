'use client';

import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { useVariables } from '@contentfactory/react/helpers/variable.context';
import { Button } from '@contentfactory/react/form/button';
import { Input } from '@contentfactory/react/form/input';
import { Toggle } from '@contentfactory/react/form/toggle';
import { Hint } from '@contentfactory/react/layout/hint';
import { isOrganizationAdmin } from '@contentfactory/nestjs-libraries/user/organization.roles';
import type { ElevenLabsWorkspaceSettingsViewV1 } from '@contentfactory/nestjs-libraries/elevenlabs/elevenlabs.types';
import { ConfirmButton } from '../ui/confirm-button';
import { Disclosure } from '../ui/disclosure';
import { LabelledField } from '../ui/field-label';
import { ErrorState, SkeletonRows, Status } from '../ui/surface';
import { useUser } from '../layout/user.context';
import { SettingsSection } from './settings-section';
import { elevenLabsCopy } from './elevenlabs.copy';

const API = '/elevenlabs/settings';
const ELEVENLABS_KEYS_URL = 'https://elevenlabs.io/app/developers/api-keys';

export function ElevenLabsSettings() {
  const { language } = useVariables();
  const locale = language === 'en' ? 'en' : 'ru';
  const copy = elevenLabsCopy(locale).settings;
  const request = useFetch();
  const user = useUser();
  const canEdit = isOrganizationAdmin(user?.role);

  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [monthlyLimit, setMonthlyLimit] = useState('0');
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorText, setErrorText] = useState('');

  const { data, error, isLoading, mutate } =
    useSWR<ElevenLabsWorkspaceSettingsViewV1>(
      canEdit ? ['elevenlabs-settings-v1', user?.orgId] : null,
      async () => {
        const res = await request(API);
        if (!res.ok) {
          throw new Error('ELEVENLABS_SETTINGS_LOAD_FAILED');
        }
        return (await res.json()) as ElevenLabsWorkspaceSettingsViewV1;
      },
      { revalidateOnFocus: false }
    );

  useEffect(() => {
    if (!data) return;
    setEnabled(data.enabled);
    setMonthlyLimit(String(data.monthlyCharLimit ?? 0));
  }, [data]);

  if (!canEdit) {
    return null;
  }

  const submitSettings = async (
    payload: Record<string, unknown>,
    successNotice: string
  ) => {
    setNotice('');
    setErrorText('');
    setSaving(true);
    try {
      const res = await request(API, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const code = typeof errBody?.code === 'string' ? errBody.code : '';
        const errorByCode: Record<string, string> = {
          ELEVENLABS_KEY_INVALID: copy.invalidKeyError,
          ELEVENLABS_LIMIT_INVALID: copy.limitTooSmallError,
          ELEVENLABS_INPUT_INVALID: copy.limitTooSmallError,
          ELEVENLABS_RATE_LIMITED: copy.rateLimitError,
          ELEVENLABS_PROVIDER_UNAVAILABLE: copy.providerUnavailableError,
        };
        throw new Error(
          errorByCode[code] ??
            (typeof errBody?.message === 'string'
              ? errBody.message
              : copy.loadError)
        );
      }
      const updated = (await res.json()) as ElevenLabsWorkspaceSettingsViewV1;
      await mutate(updated, false);
      setApiKey('');
      setNotice(successNotice);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : copy.loadError);
    } finally {
      setSaving(false);
    }
  };

  const handleConnect = async () => {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      setNotice('');
      setErrorText(copy.validationKeyOrSettings);
      return;
    }
    await submitSettings(
      {
        apiKey: trimmedKey,
        enabled: true,
        monthlyCharLimit: null,
      },
      copy.connectedNotice
    );
  };

  const handleSave = async () => {
    const trimmedKey = apiKey.trim();
    const rawLimit = monthlyLimit.trim();
    const parsedLimit = rawLimit === '' ? 0 : Number(rawLimit);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 0) {
      setNotice('');
      setErrorText(copy.limitTooSmallError);
      return;
    }
    const roundedLimit = Math.round(parsedLimit);
    if (roundedLimit > 0 && roundedLimit < 100) {
      setNotice('');
      setErrorText(copy.limitTooSmallError);
      return;
    }

    const payload: Record<string, unknown> = {
      enabled,
      monthlyCharLimit: roundedLimit === 0 ? null : roundedLimit,
    };
    if (trimmedKey) {
      payload.apiKey = trimmedKey;
    }
    await submitSettings(payload, copy.savedNotice);
  };

  const handleClear = async () => {
    setNotice('');
    setErrorText('');
    setClearing(true);
    try {
      const res = await request(`${API}/key`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const code = typeof errBody?.code === 'string' ? errBody.code : '';
        const errorByCode: Record<string, string> = {
          ELEVENLABS_KEY_INVALID: copy.invalidKeyError,
          ELEVENLABS_LIMIT_INVALID: copy.limitTooSmallError,
          ELEVENLABS_INPUT_INVALID: copy.limitTooSmallError,
          ELEVENLABS_RATE_LIMITED: copy.rateLimitError,
          ELEVENLABS_PROVIDER_UNAVAILABLE: copy.providerUnavailableError,
        };
        throw new Error(
          errorByCode[code] ??
            (typeof errBody?.message === 'string'
              ? errBody.message
              : copy.loadError)
        );
      }
      const updated = (await res.json()) as ElevenLabsWorkspaceSettingsViewV1;
      await mutate(updated, false);
      setApiKey('');
      setNotice(copy.clearedNotice);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : copy.loadError);
    } finally {
      setClearing(false);
    }
  };

  const busy = saving || clearing;

  const badgeTone = !data?.configured
    ? 'neutral'
    : data.enabled
      ? 'accent'
      : 'warning';
  const badgeText = !data?.configured
    ? copy.statusEmpty
    : data.enabled
      ? copy.statusConfigured
      : copy.statusDisabled;

  const limitDisplay =
    data && data.monthlyCharLimit !== null && data.monthlyCharLimit > 0
      ? data.remainingCharsThisMonth !== null
        ? `${data.remainingCharsThisMonth.toLocaleString(locale)} ${copy.charsUnit}`
        : '—'
      : copy.unlimitedShort;

  const guideHint = (
    <span className="flex flex-col gap-[8px]">
      {copy.guideSteps.map((step) => (
        <span key={step} className="block">
          {step}
        </span>
      ))}
      <span className="block text-cf-ink-muted">{copy.guideFooter}</span>
    </span>
  );

  return (
    <SettingsSection
      layout="row"
      title={copy.title}
      caption={copy.caption}
      hintLabel={copy.hintLabel}
      hint={guideHint}
    >
      {isLoading && !data ? (
        <SkeletonRows rows={2} label={copy.title} />
      ) : error && !data ? (
        <ErrorState
          title={copy.loadError}
          action={
            <Button variant="secondary" onClick={() => mutate()}>
              {copy.retry}
            </Button>
          }
        />
      ) : (
        <div
          className="flex min-w-0 flex-col gap-[16px]"
          data-elevenlabs-settings
        >
          {!data?.configured ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-[12px]">
                <Status tone={badgeTone}>{badgeText}</Status>
                <a
                  href={ELEVENLABS_KEYS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="cf-body-sm text-cf-accent underline-offset-4 hover:underline"
                >
                  {copy.getKeyLinkLabel}
                </a>
              </div>

              <div className="flex flex-col gap-[12px] sm:flex-row sm:items-end">
                <Input
                  standalone
                  name="elevenlabs-api-key"
                  label={copy.apiKeyLabel}
                  secret
                  placeholder={copy.apiKeyPlaceholder}
                  value={apiKey}
                  disabled={busy}
                  fieldClassName="min-w-0 flex-1"
                  onChange={(event) => setApiKey(event.target.value)}
                />
                <Button
                  type="button"
                  variant="primary"
                  loading={saving}
                  loadingLabel={copy.connectingButton}
                  disabled={busy}
                  onClick={handleConnect}
                >
                  {copy.connectButton}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-[16px] gap-y-[8px]">
                <Status tone={badgeTone}>{badgeText}</Status>
                {data.accountSnapshot?.tier ? (
                  <span className="cf-caption text-cf-ink-muted">
                    {copy.planLabel}: {data.accountSnapshot.tier}
                  </span>
                ) : null}
                <span className="cf-body-sm text-cf-ink-muted">
                  {copy.usedShort}:{' '}
                  {data.usedCharsThisMonth.toLocaleString(locale)}{' '}
                  {copy.charsUnit} · {copy.remainingShort}: {limitDisplay}
                </span>
              </div>

              <Disclosure
                className="flex flex-col"
                summary={
                  <span className="cf-body-sm text-cf-ink">
                    {copy.manageSummary}
                  </span>
                }
                contentClassName="flex flex-col gap-[16px] pt-[12px]"
              >
                <div className="flex flex-wrap items-center gap-[8px]">
                  <Toggle
                    checked={enabled}
                    disabled={busy}
                    label={copy.enabledLabel}
                    onChange={setEnabled}
                  />
                  <Hint label={copy.enabledLabel}>{copy.enabledHint}</Hint>
                </div>

                <div className="grid grid-cols-1 items-start gap-[16px] lg:grid-cols-2">
                  <LabelledField
                    id="elevenlabs-monthly-limit"
                    label={copy.monthlyLimitLabel}
                    hintLabel={copy.monthlyLimitLabel}
                    hint={copy.monthlyLimitHint}
                  >
                    <Input
                      id="elevenlabs-monthly-limit"
                      standalone
                      name="elevenlabs-monthly-limit"
                      type="number"
                      min={0}
                      label=""
                      placeholder={copy.monthlyLimitPlaceholder}
                      value={monthlyLimit}
                      disabled={busy}
                      onChange={(event) => setMonthlyLimit(event.target.value)}
                    />
                  </LabelledField>

                  <Input
                    standalone
                    name="elevenlabs-api-key"
                    label={copy.replaceKeyLabel}
                    secret
                    placeholder={copy.apiKeyStoredPlaceholder}
                    value={apiKey}
                    disabled={busy}
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-[12px]">
                  <Button
                    type="button"
                    variant="secondary"
                    loading={saving}
                    loadingLabel={copy.savingButton}
                    disabled={busy}
                    onClick={handleSave}
                  >
                    {copy.saveButton}
                  </Button>

                  <ConfirmButton
                    variant="quiet"
                    label={copy.clearButton}
                    armedLabel={copy.clearArmedButton}
                    loading={clearing}
                    loadingLabel={copy.clearingButton}
                    disabled={busy}
                    onConfirm={handleClear}
                  />
                </div>
              </Disclosure>
            </>
          )}

          {notice ? (
            <p role="status" className="cf-body-sm text-cf-accent">
              {notice}
            </p>
          ) : null}

          {errorText ? (
            <p role="alert" className="cf-body-sm text-cf-danger">
              {errorText}
            </p>
          ) : null}
        </div>
      )}
    </SettingsSection>
  );
}
