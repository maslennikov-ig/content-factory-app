import { createHash, randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { AuthService } from '@contentfactory/helpers/auth/auth.service';
import { MediaService } from '../database/prisma/media/media.service';
import { UploadFactory } from '../upload/upload.factory';
import { SocialFactoryRepository } from '../content-intelligence/social-factory/social-factory.repository';
import type { SocialFactoryStoreV1 } from '../content-intelligence/social-factory/contracts/social-factory.v1';
import {
  ELEVENLABS_CLIENT_PORT,
  ELEVENLABS_DEFAULT_TTS_MODEL,
  ELEVENLABS_MAX_PRONUNCIATION_RULES,
  ELEVENLABS_MAX_TEXT_CHARS,
  ELEVENLABS_TELEGRAM_VOICE_CHAR_THRESHOLD,
  ElevenLabsPronunciationRuleSchemaV1,
  type ElevenLabsAccountSnapshotV1,
  type ElevenLabsAccountVoiceV1,
  type ElevenLabsAudioPurposeV1,
  type ElevenLabsAvatarVoicePayloadV1,
  type ElevenLabsClientPort,
  type ElevenLabsPronunciationRuleV1,
  type ElevenLabsSynthesizeResultV1,
  type ElevenLabsUsageLedgerPayloadV1,
  type ElevenLabsWorkspaceConfigPayloadV1,
  type ElevenLabsWorkspaceSettingsViewV1,
  type ElevenLabsWorkspaceStatusViewV1,
} from './elevenlabs.types';
import {
  buildAlignmentEvidenceV1,
  buildSpeechCuesFromAlignment,
} from './elevenlabs-captions';
import {
  detectBackgroundNoise,
  extensionForAudioMime,
  measureAudioDurationSeconds,
  validateAudioInput,
} from './elevenlabs-audio-probe';

export const ELEVENLABS_UPLOAD_PORT = Symbol('ELEVENLABS_UPLOAD_PORT');

export interface ElevenLabsUploadPort {
  uploadAudioBuffer(input: {
    buffer: Buffer;
    fileName: string;
    mimeType: string;
  }): Promise<{ name: string; path: string }>;
}

const WORKSPACE_CONFIG_ID = 'workspace';
const DEFAULT_AMBIENT_PROMPT_EN =
  'Soft warm minimal ambient background texture, subtle, unobtrusive under spoken voiceover';

const AUDITION_SAMPLE_TEXT = {
  ru: 'Привет. Это проверка звучания моего голоса в Контент-заводе.',
  en: 'Hello. This is a quick voice check inside Content Factory.',
} as const;

function currentPeriod(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function fail(code: string, message: string, status = HttpStatus.CONFLICT): never {
  throw new HttpException({ code, message }, status);
}

function normalizeTextForSpeech(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[`*_~#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

@Injectable()
export class ElevenLabsService {
  constructor(
    private readonly store: SocialFactoryRepository,
    private readonly media: MediaService,
    @Inject(ELEVENLABS_CLIENT_PORT)
    private readonly client: ElevenLabsClientPort,
    @Optional()
    @Inject(ELEVENLABS_UPLOAD_PORT)
    private readonly uploadPort?: ElevenLabsUploadPort
  ) {}

  private async uploadAudioBuffer(input: {
    buffer: Buffer;
    fileName: string;
    mimeType: string;
  }): Promise<{ name: string; path: string }> {
    if (this.uploadPort) {
      return this.uploadPort.uploadAudioBuffer(input);
    }
    const storage = UploadFactory.createStorage();
    const uploaded = await storage.uploadFile({
      buffer: input.buffer,
      originalname: input.fileName,
      mimetype: input.mimeType,
      fieldname: 'file',
      encoding: '7bit',
      size: input.buffer.byteLength,
    } as Express.Multer.File);
    return {
      name: String(uploaded.filename || uploaded.originalname || input.fileName),
      path: String(uploaded.path),
    };
  }

  private async readConfig(
    organizationId: string,
    scoped: SocialFactoryStoreV1 = this.store
  ) {
    return scoped.read<ElevenLabsWorkspaceConfigPayloadV1>(
      organizationId,
      'elevenlabs_workspace_config',
      WORKSPACE_CONFIG_ID
    );
  }

  private async readUsage(
    organizationId: string,
    period = currentPeriod(),
    scoped: SocialFactoryStoreV1 = this.store
  ) {
    return scoped.read<ElevenLabsUsageLedgerPayloadV1>(
      organizationId,
      'elevenlabs_usage_ledger',
      period
    );
  }

  private projectSettings(
    config: ElevenLabsWorkspaceConfigPayloadV1 | null | undefined,
    usedCharsThisMonth: number
  ): ElevenLabsWorkspaceSettingsViewV1 {
    const configured = Boolean(config?.encryptedApiKey?.trim());
    const enabled = configured && config?.enabled === true;
    const monthlyCharLimit = config?.monthlyCharLimit ?? null;
    const remainingCharsThisMonth =
      monthlyCharLimit === null ? null : Math.max(0, monthlyCharLimit - usedCharsThisMonth);
    return {
      configured,
      enabled,
      monthlyCharLimit,
      usedCharsThisMonth,
      remainingCharsThisMonth,
      accountSnapshot: configured ? config?.accountSnapshot ?? null : null,
    };
  }

  async getWorkspaceSettings(organizationId: string): Promise<ElevenLabsWorkspaceSettingsViewV1> {
    const [configRow, usageRow] = await Promise.all([
      this.readConfig(organizationId),
      this.readUsage(organizationId),
    ]);
    return this.projectSettings(configRow?.payload, usageRow?.payload.charactersUsed ?? 0);
  }

  async getWorkspaceStatus(organizationId: string): Promise<ElevenLabsWorkspaceStatusViewV1> {
    const settings = await this.getWorkspaceSettings(organizationId);
    return {
      configured: settings.configured,
      enabled: settings.enabled,
      canUseInstantVoiceCloning: Boolean(settings.accountSnapshot?.canUseInstantVoiceCloning),
      monthlyCharLimit: settings.monthlyCharLimit,
      usedCharsThisMonth: settings.usedCharsThisMonth,
      remainingCharsThisMonth: settings.remainingCharsThisMonth,
    };
  }

  async saveWorkspaceSettings(
    organizationId: string,
    input: {
      apiKey?: string;
      enabled?: boolean;
      monthlyCharLimit?: number | null;
    }
  ): Promise<ElevenLabsWorkspaceSettingsViewV1> {
    const trimmedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : undefined;
    if (trimmedKey !== undefined && !trimmedKey) {
      fail('ELEVENLABS_KEY_INVALID', 'ElevenLabs API key cannot be empty.', HttpStatus.BAD_REQUEST);
    }
    const normalizedLimit =
      input.monthlyCharLimit === 0 ? null : input.monthlyCharLimit;
    if (
      normalizedLimit !== undefined &&
      normalizedLimit !== null &&
      (!Number.isInteger(normalizedLimit) ||
        normalizedLimit < 100 ||
        normalizedLimit > 50_000_000)
    ) {
      fail(
        'ELEVENLABS_LIMIT_INVALID',
        'Monthly character limit must be between 100 and 50,000,000.',
        HttpStatus.BAD_REQUEST
      );
    }

    let freshSnapshot: ElevenLabsAccountSnapshotV1 | undefined;
    if (trimmedKey) {
      freshSnapshot = await this.client.getSubscription(trimmedKey);
    }

    await this.store.transact(async (scoped) => {
      const existing = await this.readConfig(organizationId, scoped);
      const prev = existing?.payload;
      const encryptedApiKey = trimmedKey
        ? AuthService.fixedEncryption(trimmedKey)
        : prev?.encryptedApiKey ?? '';
      if (!encryptedApiKey && input.enabled === true) {
        fail('ELEVENLABS_NOT_CONFIGURED', 'Enter an ElevenLabs API key first.');
      }
      const nextPayload: ElevenLabsWorkspaceConfigPayloadV1 = {
        version: 1,
        encryptedApiKey,
        enabled:
          input.enabled !== undefined
            ? input.enabled
            : trimmedKey
              ? true
              : prev?.enabled ?? false,
        monthlyCharLimit:
          normalizedLimit !== undefined
            ? normalizedLimit
            : prev?.monthlyCharLimit ?? null,
        ...(freshSnapshot
          ? { accountSnapshot: freshSnapshot }
          : prev?.accountSnapshot
            ? { accountSnapshot: prev.accountSnapshot }
            : {}),
        updatedAt: new Date().toISOString(),
      };
      await scoped.put<ElevenLabsWorkspaceConfigPayloadV1>({
        organizationId,
        kind: 'elevenlabs_workspace_config',
        id: WORKSPACE_CONFIG_ID,
        expectedRevision: existing?.revision ?? 0,
        payload: nextPayload,
      });
    });

    return this.getWorkspaceSettings(organizationId);
  }

  async clearWorkspaceKey(organizationId: string): Promise<ElevenLabsWorkspaceSettingsViewV1> {
    await this.store.transact(async (scoped) => {
      const existing = await this.readConfig(organizationId, scoped);
      if (!existing) return;
      await scoped.put<ElevenLabsWorkspaceConfigPayloadV1>({
        organizationId,
        kind: 'elevenlabs_workspace_config',
        id: WORKSPACE_CONFIG_ID,
        expectedRevision: existing.revision,
        payload: {
          version: 1,
          encryptedApiKey: '',
          enabled: false,
          monthlyCharLimit: existing.payload.monthlyCharLimit ?? null,
          updatedAt: new Date().toISOString(),
        },
      });
    });
    return this.getWorkspaceSettings(organizationId);
  }

  private async requireCredentialsAndAdmit(
    organizationId: string,
    estimatedChars: number
  ): Promise<{ apiKey: string; config: ElevenLabsWorkspaceConfigPayloadV1 }> {
    const configRow = await this.readConfig(organizationId);
    const config = configRow?.payload;
    if (!config?.encryptedApiKey || !config.enabled) {
      fail(
        'ELEVENLABS_NOT_CONFIGURED',
        'ElevenLabs is not configured or disabled for this workspace.'
      );
    }
    let apiKey: string;
    try {
      apiKey = AuthService.fixedDecryption(config.encryptedApiKey);
    } catch {
      fail('ELEVENLABS_KEY_UNREADABLE', 'Saved ElevenLabs API key could not be decrypted.');
    }
    if (!apiKey) {
      fail('ELEVENLABS_NOT_CONFIGURED', 'ElevenLabs API key is empty.');
    }
    if (config.monthlyCharLimit !== null && estimatedChars > 0) {
      const usageRow = await this.readUsage(organizationId);
      const used = usageRow?.payload.charactersUsed ?? 0;
      if (used + estimatedChars > config.monthlyCharLimit) {
        fail(
          'ELEVENLABS_QUOTA_EXCEEDED',
          'Workspace monthly ElevenLabs character limit reached.'
        );
      }
    }
    return { apiKey, config };
  }

  private async recordUsage(organizationId: string, characters: number): Promise<void> {
    const delta = Math.max(0, Math.round(characters));
    const period = currentPeriod();
    await this.store.transact(async (scoped) => {
      const existing = await this.readUsage(organizationId, period, scoped);
      const prev = existing?.payload;
      await scoped.put<ElevenLabsUsageLedgerPayloadV1>({
        organizationId,
        kind: 'elevenlabs_usage_ledger',
        id: period,
        expectedRevision: existing?.revision ?? 0,
        payload: {
          version: 1,
          period,
          charactersUsed: (prev?.charactersUsed ?? 0) + delta,
          operationsCount: (prev?.operationsCount ?? 0) + 1,
          updatedAt: new Date().toISOString(),
        },
      });
    });
  }

  async listAccountVoices(organizationId: string): Promise<ElevenLabsAccountVoiceV1[]> {
    const { apiKey } = await this.requireCredentialsAndAdmit(organizationId, 0);
    return this.client.listVoices(apiKey);
  }

  async getAvatarVoice(
    organizationId: string,
    avatarId: string
  ): Promise<{
    binding: ElevenLabsAvatarVoicePayloadV1 | null;
    status: ElevenLabsWorkspaceStatusViewV1;
  }> {
    const [row, status] = await Promise.all([
      this.store.read<ElevenLabsAvatarVoicePayloadV1>(
        organizationId,
        'elevenlabs_avatar_voice',
        avatarId
      ),
      this.getWorkspaceStatus(organizationId),
    ]);
    return {
      binding: row?.payload ?? null,
      status,
    };
  }

  async selectAvatarVoice(
    organizationId: string,
    avatarId: string,
    input: {
      voiceId: string;
      voiceName?: string;
      generatePreview?: boolean;
      locale?: 'ru' | 'en';
    }
  ): Promise<ElevenLabsAvatarVoicePayloadV1> {
    const voiceId = String(input.voiceId ?? '').trim();
    if (!voiceId) {
      fail('ELEVENLABS_VOICE_REQUIRED', 'Voice ID is required.', HttpStatus.BAD_REQUEST);
    }
    const { apiKey } = await this.requireCredentialsAndAdmit(organizationId, 0);
    const voices = await this.client.listVoices(apiKey);
    const match = voices.find((v) => v.voiceId === voiceId);
    if (!match) {
      fail(
        'ELEVENLABS_VOICE_NOT_FOUND',
        'Selected voice was not found in this workspace ElevenLabs account.',
        HttpStatus.NOT_FOUND
      );
    }

    let previewMediaId: string | undefined;
    let previewUrl: string | undefined = match.previewUrl;
    if (input.generatePreview) {
      const sampleText = AUDITION_SAMPLE_TEXT[input.locale === 'en' ? 'en' : 'ru'];
      const preview = await this.synthesizePostAudio(organizationId, {
        text: sampleText,
        title: `${match.name} preview`,
        avatarId,
        purpose: 'telegram_audio',
        voiceIdOverride: voiceId,
        voiceNameOverride: match.name,
      });
      previewMediaId = preview.mediaId;
      previewUrl = preview.url;
    }

    return this.store.transact(async (scoped) => {
      const existing = await scoped.read<ElevenLabsAvatarVoicePayloadV1>(
        organizationId,
        'elevenlabs_avatar_voice',
        avatarId
      );
      const prev = existing?.payload;
      const saved = await scoped.put<ElevenLabsAvatarVoicePayloadV1>({
        organizationId,
        kind: 'elevenlabs_avatar_voice',
        id: avatarId,
        expectedRevision: existing?.revision ?? 0,
        payload: {
          version: 1,
          avatarId,
          voiceId: match.voiceId,
          voiceName: input.voiceName?.trim() || match.name,
          origin: match.category === 'cloned' ? 'cloned' : 'account',
          ...(prev?.consentConfirmedAt ? { consentConfirmedAt: prev.consentConfirmedAt } : {}),
          ...(prev?.consentActorId ? { consentActorId: prev.consentActorId } : {}),
          ...(prev?.sampleMediaId ? { sampleMediaId: prev.sampleMediaId } : {}),
          ...(previewMediaId ? { previewMediaId } : prev?.previewMediaId ? { previewMediaId: prev.previewMediaId } : {}),
          ...(previewUrl ? { previewUrl } : {}),
          ...(prev?.pronunciationDictionaryId
            ? { pronunciationDictionaryId: prev.pronunciationDictionaryId }
            : {}),
          ...(prev?.pronunciationVersionId
            ? { pronunciationVersionId: prev.pronunciationVersionId }
            : {}),
          pronunciationRules: prev?.pronunciationRules ?? [],
          updatedAt: new Date().toISOString(),
        },
      });
      return saved.payload;
    });
  }

  async cloneAvatarVoice(
    organizationId: string,
    actorId: string,
    avatarId: string,
    input: {
      audioBuffer: Buffer;
      mimeType?: string;
      fileName?: string;
      voiceName: string;
      consentConfirmed: boolean;
      locale?: 'ru' | 'en';
    }
  ): Promise<ElevenLabsAvatarVoicePayloadV1> {
    if (input.consentConfirmed !== true) {
      fail(
        'ELEVENLABS_CONSENT_REQUIRED',
        'Speaker consent confirmation is required before cloning a voice.',
        HttpStatus.BAD_REQUEST
      );
    }
    const voiceName = String(input.voiceName ?? '').trim().slice(0, 80);
    if (!voiceName) {
      fail('ELEVENLABS_VOICE_NAME_REQUIRED', 'Voice name is required.', HttpStatus.BAD_REQUEST);
    }

    const mimeType = validateAudioInput(input.audioBuffer, input.mimeType);
    const sampleText = AUDITION_SAMPLE_TEXT[input.locale === 'en' ? 'en' : 'ru'];
    const { apiKey } = await this.requireCredentialsAndAdmit(
      organizationId,
      sampleText.length
    );
    const freshSub = await this.client.getSubscription(apiKey);
    if (!freshSub.canUseInstantVoiceCloning) {
      fail(
        'ELEVENLABS_CLONING_UNAVAILABLE_ON_PLAN',
        'Instant Voice Cloning is not available on this ElevenLabs subscription plan.'
      );
    }

    const noise = await detectBackgroundNoise(input.audioBuffer, mimeType);
    const ext = extensionForAudioMime(mimeType);
    const safeFileName = input.fileName?.trim() || `voice-sample.${ext}`;

    // Save raw recording to workspace Media when accepted by storage; do not fail cloning if WebM container differs.
    let sampleMediaId: string | undefined;
    try {
      const uploadedSample = await this.uploadAudioBuffer({
        buffer: input.audioBuffer,
        fileName: safeFileName,
        mimeType,
      });
      const savedSample = (await this.media.saveFile(
        organizationId,
        uploadedSample.name,
        uploadedSample.path,
        safeFileName
      )) as { id: string };
      sampleMediaId = savedSample.id;
    } catch {
      sampleMediaId = undefined;
    }

    const created = await this.client.createInstantVoiceClone(apiKey, {
      name: voiceName,
      audioBuffer: input.audioBuffer,
      fileName: safeFileName,
      mimeType,
      removeBackgroundNoise: noise.removeBackgroundNoise,
      description: `Content Factory avatar ${avatarId}`,
    });

    // Generate immediate 1-sentence audition sample using the newly created voice.
    const existingBinding = await this.store.read<ElevenLabsAvatarVoicePayloadV1>(
      organizationId,
      'elevenlabs_avatar_voice',
      avatarId
    );
    const locators = existingBinding?.payload.pronunciationDictionaryId
      ? [
          {
            pronunciationDictionaryId: existingBinding.payload.pronunciationDictionaryId,
            ...(existingBinding.payload.pronunciationVersionId
              ? { versionId: existingBinding.payload.pronunciationVersionId }
              : {}),
          },
        ]
      : undefined;

    const previewSynth = await this.client.synthesizeWithTimestamps(apiKey, {
      voiceId: created.voiceId,
      text: sampleText,
      modelId: ELEVENLABS_DEFAULT_TTS_MODEL,
      outputFormat: 'mp3_44100_128',
      ...(locators ? { pronunciationDictionaryLocators: locators } : {}),
    });
    await this.recordUsage(organizationId, sampleText.length);

    const previewFileName = `${voiceName.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 32) || 'voice'}-preview.mp3`;
    const uploadedPreview = await this.uploadAudioBuffer({
      buffer: previewSynth.audioBuffer,
      fileName: previewFileName,
      mimeType: 'audio/mpeg',
    });
    const savedPreview = (await this.media.saveFile(
      organizationId,
      uploadedPreview.name,
      uploadedPreview.path,
      previewFileName
    )) as { id: string; path: string };

    return this.store.transact(async (scoped) => {
      const existing = await scoped.read<ElevenLabsAvatarVoicePayloadV1>(
        organizationId,
        'elevenlabs_avatar_voice',
        avatarId
      );
      const prev = existing?.payload;
      const saved = await scoped.put<ElevenLabsAvatarVoicePayloadV1>({
        organizationId,
        kind: 'elevenlabs_avatar_voice',
        id: avatarId,
        expectedRevision: existing?.revision ?? 0,
        payload: {
          version: 1,
          avatarId,
          voiceId: created.voiceId,
          voiceName,
          origin: 'cloned',
          consentConfirmedAt: new Date().toISOString(),
          consentActorId: actorId,
          ...(sampleMediaId ? { sampleMediaId } : {}),
          previewMediaId: savedPreview.id,
          previewUrl: savedPreview.path,
          ...(prev?.pronunciationDictionaryId
            ? { pronunciationDictionaryId: prev.pronunciationDictionaryId }
            : {}),
          ...(prev?.pronunciationVersionId
            ? { pronunciationVersionId: prev.pronunciationVersionId }
            : {}),
          pronunciationRules: prev?.pronunciationRules ?? [],
          updatedAt: new Date().toISOString(),
        },
      });
      return saved.payload;
    });
  }

  async updatePronunciationRules(
    organizationId: string,
    avatarId: string,
    rawRules: ElevenLabsPronunciationRuleV1[]
  ): Promise<ElevenLabsAvatarVoicePayloadV1> {
    if (!Array.isArray(rawRules) || rawRules.length > ELEVENLABS_MAX_PRONUNCIATION_RULES) {
      fail(
        'ELEVENLABS_PRONUNCIATION_LIMIT',
        `At most ${ELEVENLABS_MAX_PRONUNCIATION_RULES} pronunciation rules are allowed.`,
        HttpStatus.BAD_REQUEST
      );
    }
    const rules = rawRules.map((r) => ElevenLabsPronunciationRuleSchemaV1.parse(r));
    const { apiKey } = await this.requireCredentialsAndAdmit(organizationId, 0);

    let dictionaryId: string | undefined;
    let versionId: string | undefined;
    if (rules.length > 0) {
      const created = await this.client.createPronunciationDictionary(apiKey, {
        name: `cf-avatar-${avatarId.slice(0, 12)}-${Date.now()}`,
        rules,
      });
      dictionaryId = created.dictionaryId;
      versionId = created.versionId;
    }

    return this.store.transact(async (scoped) => {
      const existing = await scoped.read<ElevenLabsAvatarVoicePayloadV1>(
        organizationId,
        'elevenlabs_avatar_voice',
        avatarId
      );
      const prev = existing?.payload;
      const saved = await scoped.put<ElevenLabsAvatarVoicePayloadV1>({
        organizationId,
        kind: 'elevenlabs_avatar_voice',
        id: avatarId,
        expectedRevision: existing?.revision ?? 0,
        payload: {
          version: 1,
          avatarId,
          voiceId: prev?.voiceId ?? '',
          voiceName: prev?.voiceName ?? '',
          origin: prev?.origin ?? 'account',
          ...(prev?.consentConfirmedAt ? { consentConfirmedAt: prev.consentConfirmedAt } : {}),
          ...(prev?.consentActorId ? { consentActorId: prev.consentActorId } : {}),
          ...(prev?.sampleMediaId ? { sampleMediaId: prev.sampleMediaId } : {}),
          ...(prev?.previewMediaId ? { previewMediaId: prev.previewMediaId } : {}),
          ...(prev?.previewUrl ? { previewUrl: prev.previewUrl } : {}),
          ...(dictionaryId ? { pronunciationDictionaryId: dictionaryId } : {}),
          ...(versionId ? { pronunciationVersionId: versionId } : {}),
          pronunciationRules: rules,
          updatedAt: new Date().toISOString(),
        },
      });
      return saved.payload;
    });
  }

  async resolveVoiceForOrg(
    organizationId: string,
    avatarId?: string
  ): Promise<{
    voiceId: string;
    voiceName: string;
    pronunciationDictionaryLocators?: Array<{
      pronunciationDictionaryId: string;
      versionId?: string;
    }>;
  }> {
    if (avatarId) {
      const bound = await this.store.read<ElevenLabsAvatarVoicePayloadV1>(
        organizationId,
        'elevenlabs_avatar_voice',
        avatarId
      );
      if (bound?.payload.voiceId) {
        return {
          voiceId: bound.payload.voiceId,
          voiceName: bound.payload.voiceName || bound.payload.voiceId,
          ...(bound.payload.pronunciationDictionaryId
            ? {
                pronunciationDictionaryLocators: [
                  {
                    pronunciationDictionaryId: bound.payload.pronunciationDictionaryId,
                    ...(bound.payload.pronunciationVersionId
                      ? { versionId: bound.payload.pronunciationVersionId }
                      : {}),
                  },
                ],
              }
            : {}),
        };
      }
    }

    const bindings = await this.store.list<ElevenLabsAvatarVoicePayloadV1>(
      organizationId,
      'elevenlabs_avatar_voice',
      50
    );
    const clonedOrBound =
      bindings.find((b) => b.payload.voiceId && b.payload.origin === 'cloned') ??
      bindings.find((b) => b.payload.voiceId);
    if (clonedOrBound?.payload.voiceId) {
      return {
        voiceId: clonedOrBound.payload.voiceId,
        voiceName: clonedOrBound.payload.voiceName || clonedOrBound.payload.voiceId,
        ...(clonedOrBound.payload.pronunciationDictionaryId
          ? {
              pronunciationDictionaryLocators: [
                {
                  pronunciationDictionaryId: clonedOrBound.payload.pronunciationDictionaryId,
                  ...(clonedOrBound.payload.pronunciationVersionId
                    ? { versionId: clonedOrBound.payload.pronunciationVersionId }
                    : {}),
                },
              ],
            }
          : {}),
      };
    }

    const voices = await this.listAccountVoices(organizationId);
    if (!voices.length) {
      fail('ELEVENLABS_NO_VOICES', 'No voices found in this workspace ElevenLabs account.');
    }
    return {
      voiceId: voices[0].voiceId,
      voiceName: voices[0].name,
    };
  }

  async synthesizePostAudio(
    organizationId: string,
    input: {
      text: string;
      title?: string;
      avatarId?: string;
      purpose?: ElevenLabsAudioPurposeV1;
      voiceIdOverride?: string;
      voiceNameOverride?: string;
    }
  ): Promise<ElevenLabsSynthesizeResultV1> {
    const cleanText = normalizeTextForSpeech(String(input.text ?? ''));
    if (!cleanText) {
      fail('ELEVENLABS_TEXT_REQUIRED', 'Text for voice synthesis is empty.', HttpStatus.BAD_REQUEST);
    }
    if (cleanText.length > ELEVENLABS_MAX_TEXT_CHARS) {
      fail(
        'ELEVENLABS_TEXT_TOO_LONG',
        `Text exceeds the ${ELEVENLABS_MAX_TEXT_CHARS} character per-synthesis limit.`,
        HttpStatus.BAD_REQUEST
      );
    }

    const { apiKey } = await this.requireCredentialsAndAdmit(organizationId, cleanText.length);
    const resolved = input.voiceIdOverride
      ? {
          voiceId: input.voiceIdOverride,
          voiceName: input.voiceNameOverride || input.voiceIdOverride,
        }
      : await this.resolveVoiceForOrg(organizationId, input.avatarId);

    const requestedPurpose = input.purpose ?? 'auto';
    const formatKind: 'telegram_voice' | 'telegram_audio' | 'narration' =
      requestedPurpose === 'auto'
        ? cleanText.length <= ELEVENLABS_TELEGRAM_VOICE_CHAR_THRESHOLD
          ? 'telegram_voice'
          : 'telegram_audio'
        : requestedPurpose;

    const outputFormat =
      formatKind === 'telegram_voice' ? 'opus_48000_64' : 'mp3_44100_128';
    const mimeType = formatKind === 'telegram_voice' ? 'audio/ogg' : 'audio/mpeg';
    const ext = formatKind === 'telegram_voice' ? 'ogg' : 'mp3';

    const synth = await this.client.synthesizeWithTimestamps(apiKey, {
      voiceId: resolved.voiceId,
      text: cleanText,
      modelId: ELEVENLABS_DEFAULT_TTS_MODEL,
      outputFormat,
      ...(resolved.pronunciationDictionaryLocators
        ? { pronunciationDictionaryLocators: resolved.pronunciationDictionaryLocators }
        : {}),
    });
    await this.recordUsage(organizationId, cleanText.length);

    const durationSeconds = await measureAudioDurationSeconds(
      synth.audioBuffer,
      mimeType,
      cleanText.length
    );

    const baseTitle = (input.title || 'voice').replace(/[^A-Za-z0-9\u0400-\u04FF_-]+/g, '-').slice(0, 40);
    const fileName = `${baseTitle || 'voice'}-${Date.now()}.${ext}`;
    const uploaded = await this.uploadAudioBuffer({
      buffer: synth.audioBuffer,
      fileName,
      mimeType,
    });
    const saved = (await this.media.saveFile(
      organizationId,
      uploaded.name,
      uploaded.path,
      fileName
    )) as { id: string; path: string };

    if (formatKind !== 'narration') {
      return {
        mediaId: saved.id,
        url: saved.path,
        mimeType,
        formatKind,
        durationSeconds,
        voiceId: resolved.voiceId,
        voiceName: resolved.voiceName,
        charactersBilled: cleanText.length,
      };
    }

    const cues = buildSpeechCuesFromAlignment(synth.alignment, durationSeconds, cleanText);
    const evidenceId = randomUUID();
    const evidence = buildAlignmentEvidenceV1({
      evidenceId,
      audioMediaId: saved.id,
      audioSha256: sha256Hex(synth.audioBuffer),
      transcript: cleanText,
      cues,
    });
    await this.store.put({
      organizationId,
      kind: 'elevenlabs_alignment_evidence',
      id: evidenceId,
      expectedRevision: 0,
      payload: evidence,
    });

    return {
      mediaId: saved.id,
      url: saved.path,
      mimeType,
      formatKind,
      durationSeconds,
      voiceId: resolved.voiceId,
      voiceName: resolved.voiceName,
      charactersBilled: cleanText.length,
      cues,
      alignmentEvidenceId: evidenceId,
    };
  }

  async generateAmbientBed(
    organizationId: string,
    input: { moodPromptEn?: string; durationSeconds?: number }
  ): Promise<{ mediaId: string; url: string; durationSeconds: number }> {
    const promptEn =
      typeof input.moodPromptEn === 'string' && input.moodPromptEn.trim()
        ? input.moodPromptEn.trim().slice(0, 400)
        : DEFAULT_AMBIENT_PROMPT_EN;
    const durationSeconds = Math.max(
      5,
      Math.min(22, Math.round(Number(input.durationSeconds ?? 12)))
    );
    const { apiKey } = await this.requireCredentialsAndAdmit(organizationId, 100);
    const audioBuffer = await this.client.generateSoundEffect(apiKey, {
      text: promptEn,
      durationSeconds,
    });
    await this.recordUsage(organizationId, 100);

    const fileName = `ambient-${Date.now()}.mp3`;
    const uploaded = await this.uploadAudioBuffer({
      buffer: audioBuffer,
      fileName,
      mimeType: 'audio/mpeg',
    });
    const saved = (await this.media.saveFile(
      organizationId,
      uploaded.name,
      uploaded.path,
      fileName
    )) as { id: string; path: string };

    const measured = await measureAudioDurationSeconds(audioBuffer, 'audio/mpeg', durationSeconds * 14);
    return {
      mediaId: saved.id,
      url: saved.path,
      durationSeconds: measured,
    };
  }

  /**
   * Transparent Scribe speech-to-text for chat voice notes.
   * Returns `null` when ElevenLabs is not configured or quota-limited for this
   * workspace so callers can fall back to the default STT provider cleanly.
   */
  async transcribeForWorkspace(
    organizationId: string,
    _actorId: string,
    input: { buffer: Buffer; mimeType?: string; languageCode?: string }
  ): Promise<{ text: string; languageCode?: string } | null> {
    const configRow = await this.readConfig(organizationId);
    const config = configRow?.payload;
    if (!config?.encryptedApiKey || !config.enabled) {
      return null;
    }

    let apiKey: string;
    try {
      apiKey = AuthService.fixedDecryption(config.encryptedApiKey);
    } catch {
      return null;
    }
    if (!apiKey) return null;

    const mimeType = validateAudioInput(input.buffer, input.mimeType);
    const estimatedSeconds = await measureAudioDurationSeconds(input.buffer, mimeType, 140);
    const estimatedChars = Math.max(50, Math.round(estimatedSeconds * 15));
    if (config.monthlyCharLimit !== null) {
      const usageRow = await this.readUsage(organizationId);
      const used = usageRow?.payload.charactersUsed ?? 0;
      if (used + estimatedChars > config.monthlyCharLimit) {
        return null;
      }
    }

    const ext = extensionForAudioMime(mimeType);
    const fileName = `voice-note.${ext}`;
    const noise = await detectBackgroundNoise(input.buffer, mimeType);
    let audioForStt = input.buffer;
    let sttMime = mimeType;
    let sttFileName = fileName;
    if (noise.noisy) {
      try {
        audioForStt = await this.client.isolateAudio(apiKey, {
          audioBuffer: input.buffer,
          fileName,
          mimeType,
        });
        sttMime = 'audio/mpeg';
        sttFileName = 'voice-note-clean.mp3';
      } catch {
        audioForStt = input.buffer;
      }
    }

    const result = await this.client.transcribeScribe(apiKey, {
      audioBuffer: audioForStt,
      fileName: sttFileName,
      mimeType: sttMime,
      ...(input.languageCode ? { languageCode: input.languageCode } : {}),
    });
    const text = String(result.text ?? '').trim();
    await this.recordUsage(organizationId, Math.max(1, text.length));
    return {
      text,
      ...(result.languageCode ? { languageCode: result.languageCode } : {}),
    };
  }
}
