import { z } from 'zod';
import type { LocalCompositionCueV2Schema } from '../videos/local-reel/local-composition.v2';

export type LocalCompositionCueV2 = z.infer<typeof LocalCompositionCueV2Schema>;

export const ELEVENLABS_DEFAULT_TTS_MODEL = 'eleven_multilingual_v2' as const;
export const ELEVENLABS_DEFAULT_STT_MODEL = 'scribe_v2' as const;
export const ELEVENLABS_TELEGRAM_VOICE_CHAR_THRESHOLD = 1200;
export const ELEVENLABS_MAX_TEXT_CHARS = 10000;
export const ELEVENLABS_MAX_PRONUNCIATION_RULES = 50;

export const ElevenLabsPronunciationRuleSchemaV1 = z
  .object({
    stringToReplace: z.string().trim().min(1).max(120),
    alias: z.string().trim().min(1).max(200),
  })
  .strict();
export type ElevenLabsPronunciationRuleV1 = z.infer<typeof ElevenLabsPronunciationRuleSchemaV1>;

export const ElevenLabsAccountSnapshotSchemaV1 = z
  .object({
    tier: z.string().min(1).max(80),
    characterCount: z.number().int().nonnegative(),
    characterLimit: z.number().int().nonnegative(),
    canUseInstantVoiceCloning: z.boolean(),
    voiceLimit: z.number().int().nonnegative(),
    checkedAt: z.string().datetime(),
  })
  .strict();
export type ElevenLabsAccountSnapshotV1 = z.infer<typeof ElevenLabsAccountSnapshotSchemaV1>;

export interface ElevenLabsWorkspaceConfigPayloadV1 {
  version: 1;
  encryptedApiKey: string;
  enabled: boolean;
  monthlyCharLimit: number | null;
  accountSnapshot?: ElevenLabsAccountSnapshotV1;
  updatedAt: string;
}

export interface ElevenLabsWorkspaceSettingsViewV1 {
  configured: boolean;
  enabled: boolean;
  monthlyCharLimit: number | null;
  usedCharsThisMonth: number;
  remainingCharsThisMonth: number | null;
  accountSnapshot: ElevenLabsAccountSnapshotV1 | null;
}

export interface ElevenLabsWorkspaceStatusViewV1 {
  configured: boolean;
  enabled: boolean;
  canUseInstantVoiceCloning: boolean;
  monthlyCharLimit: number | null;
  usedCharsThisMonth: number;
  remainingCharsThisMonth: number | null;
}

export interface ElevenLabsAccountVoiceV1 {
  voiceId: string;
  name: string;
  category: string;
  previewUrl?: string;
  labels?: Record<string, string>;
}

export interface ElevenLabsAvatarVoicePayloadV1 {
  version: 1;
  avatarId: string;
  voiceId: string;
  voiceName: string;
  origin: 'cloned' | 'account';
  consentConfirmedAt?: string;
  consentActorId?: string;
  sampleMediaId?: string;
  previewMediaId?: string;
  previewUrl?: string;
  pronunciationDictionaryId?: string;
  pronunciationVersionId?: string;
  pronunciationRules: ElevenLabsPronunciationRuleV1[];
  updatedAt: string;
}

export interface ElevenLabsUsageLedgerPayloadV1 {
  version: 1;
  period: string; // YYYY-MM
  charactersUsed: number;
  operationsCount: number;
  updatedAt: string;
}

export interface ElevenLabsAlignmentEvidencePayloadV1 {
  version: 1;
  evidenceId: string;
  audioMediaId: string;
  audioSha256: string;
  transcriptSha256: string;
  cuesSha256: string;
  evidenceSha256: string;
  cues: LocalCompositionCueV2[];
  createdAt: string;
}

export type ElevenLabsAudioPurposeV1 =
  | 'auto'
  | 'telegram_voice'
  | 'telegram_audio'
  | 'narration';

export interface ElevenLabsSynthesizeResultV1 {
  mediaId: string;
  url: string;
  mimeType: string;
  formatKind: 'telegram_voice' | 'telegram_audio' | 'narration';
  durationSeconds: number;
  voiceId: string;
  voiceName: string;
  charactersBilled: number;
  cues?: LocalCompositionCueV2[];
  alignmentEvidenceId?: string;
}

export interface ElevenLabsCharacterAlignmentV1 {
  characters: string[];
  characterStartTimesSeconds: number[];
  characterEndTimesSeconds: number[];
}

export interface ElevenLabsClientPort {
  getSubscription(apiKey: string): Promise<ElevenLabsAccountSnapshotV1>;
  listVoices(apiKey: string): Promise<ElevenLabsAccountVoiceV1[]>;
  createInstantVoiceClone(
    apiKey: string,
    input: {
      name: string;
      audioBuffer: Buffer;
      fileName: string;
      mimeType: string;
      removeBackgroundNoise: boolean;
      description?: string;
    }
  ): Promise<{ voiceId: string; requiresVerification: boolean }>;
  isolateAudio(
    apiKey: string,
    input: { audioBuffer: Buffer; fileName: string; mimeType: string }
  ): Promise<Buffer>;
  transcribeScribe(
    apiKey: string,
    input: { audioBuffer: Buffer; fileName: string; mimeType: string; languageCode?: string }
  ): Promise<{ text: string; languageCode?: string; audioDurationSecs?: number }>;
  synthesizeWithTimestamps(
    apiKey: string,
    input: {
      voiceId: string;
      text: string;
      modelId: string;
      outputFormat: 'opus_48000_64' | 'mp3_44100_128';
      pronunciationDictionaryLocators?: Array<{
        pronunciationDictionaryId: string;
        versionId?: string;
      }>;
    }
  ): Promise<{ audioBuffer: Buffer; alignment?: ElevenLabsCharacterAlignmentV1 }>;
  generateSoundEffect(
    apiKey: string,
    input: { text: string; durationSeconds: number }
  ): Promise<Buffer>;
  createPronunciationDictionary(
    apiKey: string,
    input: { name: string; rules: ElevenLabsPronunciationRuleV1[] }
  ): Promise<{ dictionaryId: string; versionId: string }>;
}

export const ELEVENLABS_CLIENT_PORT = Symbol('ELEVENLABS_CLIENT_PORT');
