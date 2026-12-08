'use client';

import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { Button } from '@contentfactory/react/form/button';
import { CheckboxField } from '@contentfactory/react/form/checkbox.field';
import { FileInput } from '@contentfactory/react/form/file-input';
import { Input } from '@contentfactory/react/form/input';
import { Select } from '@contentfactory/react/form/select';
import type {
  ElevenLabsAccountVoiceV1,
  ElevenLabsAvatarVoicePayloadV1,
  ElevenLabsPronunciationRuleV1,
  ElevenLabsWorkspaceStatusViewV1,
} from '@contentfactory/nestjs-libraries/elevenlabs/elevenlabs.types';
import { Disclosure } from '../ui/disclosure';
import { LabelledField } from '../ui/field-label';
import { SectionLabel } from '../ui/section-label';
import { ErrorState, Panel, SkeletonRows, Status } from '../ui/surface';
import { WorkingLine } from '../ui/working-line';
import { elevenLabsCopy, type ElevenLabsLocale } from '../settings/elevenlabs.copy';

interface AvatarVoiceResponse {
  binding: ElevenLabsAvatarVoicePayloadV1 | null;
  status: ElevenLabsWorkspaceStatusViewV1;
}

const MAX_CLONE_FILE_BYTES = 25 * 1024 * 1024;

export function AvatarSpokenVoiceSection({
  avatarId,
  locale,
  canEdit,
}: {
  avatarId: string;
  locale: ElevenLabsLocale;
  canEdit: boolean;
}) {
  const copy = elevenLabsCopy(locale).avatarVoice;
  const request = useFetch();

  const voiceQuery = useSWR<AvatarVoiceResponse>(
    ['elevenlabs-avatar-voice-v1', avatarId],
    async () => {
      const res = await request(`/elevenlabs/avatars/${avatarId}/voice`);
      if (!res.ok) {
        throw new Error('ELEVENLABS_AVATAR_LOAD_FAILED');
      }
      return (await res.json()) as AvatarVoiceResponse;
    },
    { revalidateOnFocus: false }
  );

  const status = voiceQuery.data?.status;
  const binding = voiceQuery.data?.binding ?? null;
  const ready = Boolean(status?.configured && status?.enabled);

  const voicesQuery = useSWR<ElevenLabsAccountVoiceV1[]>(
    ready && canEdit ? ['elevenlabs-voices-v1', avatarId] : null,
    async () => {
      const res = await request('/elevenlabs/voices');
      if (!res.ok) {
        throw new Error('ELEVENLABS_VOICES_LOAD_FAILED');
      }
      return (await res.json()) as ElevenLabsAccountVoiceV1[];
    },
    { revalidateOnFocus: false }
  );

  const [selectedVoiceId, setSelectedVoiceId] = useState('');
  const [selecting, setSelecting] = useState(false);

  const [recording, setRecording] = useState(false);
  const [sampleFile, setSampleFile] = useState<File | null>(null);
  const [sampleName, setSampleName] = useState('');
  const [voiceName, setVoiceName] = useState('');
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [cloning, setCloning] = useState(false);

  const [rules, setRules] = useState<ElevenLabsPronunciationRuleV1[]>([]);
  const [savingRules, setSavingRules] = useState(false);

  const [notice, setNotice] = useState('');
  const [errorText, setErrorText] = useState('');

  const recorderRef = useRef<{
    recorder: MediaRecorder;
    stream: MediaStream;
  } | null>(null);

  useEffect(() => {
    setSelectedVoiceId(binding?.voiceId ?? '');
    setRules(
      binding?.pronunciationRules?.length
        ? binding.pronunciationRules
        : []
    );
  }, [binding]);

  useEffect(() => {
    return () => {
      const active = recorderRef.current;
      if (active) {
        try {
          if (active.recorder.state !== 'inactive') {
            active.recorder.stop();
          }
        } catch {
          // ignore cleanup failure
        }
        active.stream.getTracks().forEach((track) => track.stop());
        recorderRef.current = null;
      }
    };
  }, []);

  const handleSelectVoice = async () => {
    if (!selectedVoiceId) return;
    setNotice('');
    setErrorText('');
    setSelecting(true);
    try {
      const match = (voicesQuery.data ?? []).find(
        (v) => v.voiceId === selectedVoiceId
      );
      const res = await request(`/elevenlabs/avatars/${avatarId}/voice/select`, {
        method: 'POST',
        body: JSON.stringify({
          voiceId: selectedVoiceId,
          voiceName: match?.name,
          generatePreview: true,
          locale,
        }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(
          typeof errBody?.message === 'string'
            ? errBody.message
            : copy.loadError
        );
      }
      await voiceQuery.mutate();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : copy.loadError);
    } finally {
      setSelecting(false);
    }
  };

  const toggleRecording = async () => {
    setNotice('');
    setErrorText('');
    if (recording && recorderRef.current) {
      try {
        if (recorderRef.current.recorder.state !== 'inactive') {
          recorderRef.current.recorder.stop();
        }
      } catch {
        recorderRef.current.stream.getTracks().forEach((t) => t.stop());
        recorderRef.current = null;
      }
      setRecording(false);
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setErrorText(copy.micDeniedError);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        recorderRef.current = null;
        setRecording(false);
        const type = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type });
        if (blob.size > 0) {
          const ext = type.includes('ogg') ? 'ogg' : 'webm';
          const file = new File([blob], `voice-sample.${ext}`, { type });
          setSampleFile(file);
          setSampleName(copy.recordedSampleReady);
        }
      };
      recorderRef.current = { recorder, stream };
      recorder.start();
      setRecording(true);
    } catch {
      setErrorText(copy.micDeniedError);
      setRecording(false);
    }
  };

  const handleClone = async () => {
    setNotice('');
    setErrorText('');
    if (!sampleFile) {
      setErrorText(copy.sampleRequiredError);
      return;
    }
    if (sampleFile.size > MAX_CLONE_FILE_BYTES) {
      setErrorText(copy.uploadInstead);
      return;
    }
    if (!voiceName.trim()) {
      setErrorText(copy.voiceNameRequiredError);
      return;
    }
    if (!consentConfirmed) {
      setErrorText(copy.consentRequiredError);
      return;
    }

    setCloning(true);
    try {
      const form = new FormData();
      form.append('file', sampleFile);
      form.append('voiceName', voiceName.trim());
      form.append('consentConfirmed', 'true');
      form.append('locale', locale);
      const res = await request(`/elevenlabs/avatars/${avatarId}/voice/clone`, {
        method: 'POST',
        body: form,
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(
          typeof errBody?.message === 'string'
            ? errBody.message
            : copy.loadError
        );
      }
      setSampleFile(null);
      setSampleName('');
      setVoiceName('');
      setConsentConfirmed(false);
      await Promise.all([voiceQuery.mutate(), voicesQuery.mutate()]);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : copy.loadError);
    } finally {
      setCloning(false);
    }
  };

  const handleSavePronunciation = async () => {
    setNotice('');
    setErrorText('');
    const validRules = rules
      .map((r) => ({
        stringToReplace: r.stringToReplace.trim(),
        alias: r.alias.trim(),
      }))
      .filter((r) => r.stringToReplace.length > 0 && r.alias.length > 0);

    setSavingRules(true);
    try {
      const res = await request(
        `/elevenlabs/avatars/${avatarId}/voice/pronunciation`,
        {
          method: 'PUT',
          body: JSON.stringify({ rules: validRules }),
        }
      );
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(
          typeof errBody?.message === 'string'
            ? errBody.message
            : copy.loadError
        );
      }
      setNotice(copy.pronunciationSaved);
      await voiceQuery.mutate();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : copy.loadError);
    } finally {
      setSavingRules(false);
    }
  };

  const busy = selecting || cloning || savingRules;
  const accountVoices = voicesQuery.data ?? [];

  return (
    <Panel className="flex min-w-0 flex-col gap-[16px]" data-avatar-spoken-voice>
      <div className="flex flex-col gap-[8px]">
        <SectionLabel>{copy.sectionLabel}</SectionLabel>
        <h3 className="cf-heading-sm text-cf-ink">{copy.title}</h3>
        <p className="cf-body-sm text-cf-ink-muted [text-wrap:pretty]">
          {copy.subtitle}
        </p>
      </div>

      {voiceQuery.isLoading && !voiceQuery.data ? (
        <SkeletonRows rows={2} label={copy.title} />
      ) : voiceQuery.error && !voiceQuery.data ? (
        <ErrorState
          title={copy.loadError}
          action={
            <Button variant="secondary" onClick={() => voiceQuery.mutate()}>
              {elevenLabsCopy(locale).settings.retry}
            </Button>
          }
        />
      ) : !ready ? (
        <p className="cf-body-sm rounded-[8px] border border-cf-border bg-cf-surface-subtle p-[12px] text-cf-ink-muted">
          {copy.notConfiguredHint}
        </p>
      ) : (
        <div className="flex min-w-0 flex-col gap-[16px]">
          <div className="flex flex-wrap items-center gap-[8px]">
            <Status tone={binding ? 'accent' : 'neutral'}>
              {binding
                ? `${copy.boundLabel}: ${binding.voiceName}`
                : copy.notBoundLabel}
            </Status>
            {binding ? (
              <span className="cf-caption text-cf-ink-muted">
                {binding.origin === 'cloned'
                  ? copy.cloneSourceTag
                  : copy.selectSourceTag}
              </span>
            ) : null}
          </div>

          {binding?.previewUrl ? (
            <div className="flex flex-col gap-[8px] rounded-[8px] border border-cf-border bg-cf-surface-subtle p-[12px]">
              <span className="cf-caption text-cf-ink-muted">
                {copy.previewLabel}
              </span>
              <audio
                controls
                preload="metadata"
                src={binding.previewUrl}
                className="w-full"
              />
            </div>
          ) : null}

          {canEdit ? (
            <>
              <div className="flex flex-col gap-[12px]">
                <LabelledField
                  id={`avatar-voice-select-${avatarId}`}
                  label={copy.accountVoiceLabel}
                >
                  <Select
                    standalone
                    id={`avatar-voice-select-${avatarId}`}
                    value={selectedVoiceId}
                    disabled={busy || accountVoices.length === 0}
                    onChange={(event) => setSelectedVoiceId(event.target.value)}
                  >
                    <option value="">
                      {accountVoices.length === 0
                        ? copy.accountVoiceEmpty
                        : copy.accountVoicePlaceholder}
                    </option>
                    {accountVoices.map((voice) => (
                      <option key={voice.voiceId} value={voice.voiceId}>
                        {voice.name}
                      </option>
                    ))}
                  </Select>
                </LabelledField>

                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    loading={selecting}
                    loadingLabel={copy.applyingVoiceButton}
                    disabled={busy || !selectedVoiceId}
                    onClick={handleSelectVoice}
                  >
                    {copy.applyVoiceButton}
                  </Button>
                </div>
              </div>

              <Disclosure
                summary={copy.cloneDisclosureSummary}
                className="border-t border-cf-border pt-[12px]"
              >
                <div className="flex min-w-0 flex-col gap-[12px] pt-[8px]">
                  <div className="flex flex-col gap-[8px] rounded-[8px] border border-cf-border bg-cf-surface-subtle p-[12px]">
                    <span className="cf-caption text-cf-ink-muted">
                      {copy.scriptLabel}
                    </span>
                    <p className="cf-body-sm text-cf-ink [text-wrap:pretty]">
                      {copy.scriptText}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-[12px]">
                    <Button
                      type="button"
                      variant={recording ? 'destructive' : 'secondary'}
                      disabled={busy}
                      onClick={toggleRecording}
                    >
                      {recording ? copy.recordStop : copy.recordStart}
                    </Button>

                    <FileInput
                      name={`clone-sample-${avatarId}`}
                      label={copy.uploadFileLabel}
                      accept="audio/*"
                      disabled={busy || recording}
                      onFiles={(chosen) => {
                        const first = chosen[0];
                        if (!first) return;
                        setErrorText('');
                        setSampleFile(first);
                        setSampleName(first.name);
                      }}
                    />
                  </div>

                  <span className="cf-caption text-cf-ink-muted">
                    {copy.uploadInstead}
                  </span>

                  {recording ? (
                    <WorkingLine label={copy.recordingWorking} />
                  ) : sampleName ? (
                    <Status tone="info">{sampleName}</Status>
                  ) : null}

                  <Input
                    standalone
                    name={`clone-voice-name-${avatarId}`}
                    label={copy.voiceNameLabel}
                    placeholder={copy.voiceNamePlaceholder}
                    value={voiceName}
                    disabled={busy}
                    onChange={(event) => setVoiceName(event.target.value)}
                  />

                  <CheckboxField
                    label={copy.consentLabel}
                    checked={consentConfirmed}
                    disabled={busy}
                    onChange={(event) =>
                      setConsentConfirmed(event.target.checked)
                    }
                  />

                  {cloning ? <WorkingLine label={copy.cloningWorking} /> : null}

                  <div>
                    <Button
                      type="button"
                      variant="primary"
                      loading={cloning}
                      loadingLabel={copy.cloningButton}
                      disabled={busy || recording}
                      onClick={handleClone}
                    >
                      {copy.cloneButton}
                    </Button>
                  </div>
                </div>
              </Disclosure>

              {binding ? (
                <Disclosure
                  summary={copy.pronunciationSummary}
                  className="border-t border-cf-border pt-[12px]"
                >
                  <div className="flex min-w-0 flex-col gap-[12px] pt-[8px]">
                    <p className="cf-body-sm text-cf-ink-muted">
                      {copy.pronunciationHint}
                    </p>

                    {rules.map((rule, index) => (
                      <div
                        key={index}
                        className="flex min-w-0 flex-wrap items-end gap-[8px]"
                      >
                        <Input
                          standalone
                          fieldClassName="min-w-[140px] flex-1"
                          name={`pron-term-${index}`}
                          label={copy.termLabel}
                          placeholder={copy.termPlaceholder}
                          value={rule.stringToReplace}
                          disabled={busy}
                          onChange={(event) =>
                            setRules((prev) =>
                              prev.map((item, i) =>
                                i === index
                                  ? {
                                      ...item,
                                      stringToReplace: event.target.value,
                                    }
                                  : item
                              )
                            )
                          }
                        />
                        <Input
                          standalone
                          fieldClassName="min-w-[140px] flex-1"
                          name={`pron-alias-${index}`}
                          label={copy.spokenAsLabel}
                          placeholder={copy.spokenAsPlaceholder}
                          value={rule.alias}
                          disabled={busy}
                          onChange={(event) =>
                            setRules((prev) =>
                              prev.map((item, i) =>
                                i === index
                                  ? { ...item, alias: event.target.value }
                                  : item
                              )
                            )
                          }
                        />
                        <Button
                          type="button"
                          variant="quiet"
                          density="dense"
                          disabled={busy}
                          onClick={() =>
                            setRules((prev) =>
                              prev.filter((_, i) => i !== index)
                            )
                          }
                        >
                          {copy.removeRuleButton}
                        </Button>
                      </div>
                    ))}

                    <div className="flex flex-wrap items-center gap-[12px]">
                      <Button
                        type="button"
                        variant="secondary"
                        density="dense"
                        disabled={busy || rules.length >= 50}
                        onClick={() =>
                          setRules((prev) => [
                            ...prev,
                            { stringToReplace: '', alias: '' },
                          ])
                        }
                      >
                        {copy.addRuleButton}
                      </Button>

                      <Button
                        type="button"
                        variant="primary"
                        density="dense"
                        loading={savingRules}
                        loadingLabel={copy.savingPronunciationButton}
                        disabled={busy}
                        onClick={handleSavePronunciation}
                      >
                        {copy.savePronunciationButton}
                      </Button>
                    </div>
                  </div>
                </Disclosure>
              ) : null}
            </>
          ) : null}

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
    </Panel>
  );
}
