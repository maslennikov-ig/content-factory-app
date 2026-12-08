import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import type {
  ElevenLabsAccountSnapshotV1,
  ElevenLabsAccountVoiceV1,
  ElevenLabsCharacterAlignmentV1,
  ElevenLabsClientPort,
  ElevenLabsPronunciationRuleV1,
} from './elevenlabs.types';

async function streamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

function sanitizeMessage(raw: string, apiKey: string): string {
  const trimmed = apiKey.trim();
  let safe = raw;
  if (trimmed) safe = safe.split(trimmed).join('[KEY]');
  return safe.replace(/sk_[A-Za-z0-9]{12,}/g, '[KEY]').slice(0, 300);
}

function mapProviderError(error: unknown, apiKey: string): never {
  if (error instanceof HttpException) throw error;
  const errObj = error as { statusCode?: number; status?: number; message?: string; body?: { detail?: { message?: string } } } | null;
  const status = Number(errObj?.statusCode ?? errObj?.status ?? 0);
  const rawMessage =
    errObj?.body?.detail?.message ||
    errObj?.message ||
    'ElevenLabs request failed.';
  const message = sanitizeMessage(String(rawMessage), apiKey);
  if (status === 401 || status === 403) {
    throw new HttpException(
      { code: 'ELEVENLABS_KEY_INVALID', message: 'ElevenLabs API key was rejected.' },
      HttpStatus.UNAUTHORIZED
    );
  }
  if (status === 429) {
    throw new HttpException(
      { code: 'ELEVENLABS_RATE_LIMITED', message: 'ElevenLabs rate or quota limit reached.' },
      HttpStatus.TOO_MANY_REQUESTS
    );
  }
  if (status >= 400 && status < 500) {
    throw new HttpException(
      { code: 'ELEVENLABS_REQUEST_REJECTED', message },
      status
    );
  }
  throw new HttpException(
    { code: 'ELEVENLABS_PROVIDER_UNAVAILABLE', message: 'ElevenLabs service is temporarily unavailable.' },
    HttpStatus.BAD_GATEWAY
  );
}

@Injectable()
export class ElevenLabsClientAdapter implements ElevenLabsClientPort {
  private clientFor(apiKey: string): ElevenLabsClient {
    return new ElevenLabsClient({ apiKey: apiKey.trim() });
  }

  async getSubscription(apiKey: string): Promise<ElevenLabsAccountSnapshotV1> {
    try {
      const sub = await this.clientFor(apiKey).user.subscription.get();
      return {
        tier: String(sub.tier || 'unknown'),
        characterCount: Number(sub.characterCount ?? 0),
        characterLimit: Number(sub.characterLimit ?? 0),
        canUseInstantVoiceCloning: Boolean(sub.canUseInstantVoiceCloning),
        voiceLimit: Number(sub.voiceLimit ?? 0),
        checkedAt: new Date().toISOString(),
      };
    } catch (error) {
      const errObj = error as {
        statusCode?: number;
        status?: number;
        message?: string;
        body?: { detail?: { status?: string; message?: string } };
      } | null;
      const status = Number(errObj?.statusCode ?? errObj?.status ?? 0);
      const detail = `${errObj?.body?.detail?.status ?? ''} ${errObj?.body?.detail?.message ?? ''} ${errObj?.message ?? ''}`;
      if (
        (status === 401 || status === 403) &&
        /missing_permissions|user_read/i.test(detail)
      ) {
        try {
          await this.clientFor(apiKey).voices.search({ pageSize: 1 });
          return {
            tier: 'api-key',
            characterCount: 0,
            characterLimit: 0,
            canUseInstantVoiceCloning: false,
            voiceLimit: 0,
            checkedAt: new Date().toISOString(),
          };
        } catch (fallbackError) {
          mapProviderError(fallbackError, apiKey);
        }
      }
      mapProviderError(error, apiKey);
    }
  }

  async listVoices(apiKey: string): Promise<ElevenLabsAccountVoiceV1[]> {
    try {
      const res = await this.clientFor(apiKey).voices.search({ pageSize: 100 });
      return (res.voices ?? []).map((v) => ({
        voiceId: v.voiceId,
        name: v.name || v.voiceId,
        category: String(v.category || 'premade'),
        ...(v.previewUrl ? { previewUrl: v.previewUrl } : {}),
        ...(v.labels ? { labels: v.labels } : {}),
      }));
    } catch (error) {
      mapProviderError(error, apiKey);
    }
  }

  async createInstantVoiceClone(
    apiKey: string,
    input: {
      name: string;
      audioBuffer: Buffer;
      fileName: string;
      mimeType: string;
      removeBackgroundNoise: boolean;
      description?: string;
    }
  ): Promise<{ voiceId: string; requiresVerification: boolean }> {
    try {
      const res = await this.clientFor(apiKey).voices.ivc.create({
        name: input.name,
        files: [
          {
            data: input.audioBuffer,
            filename: input.fileName,
            contentType: input.mimeType,
          },
        ],
        removeBackgroundNoise: input.removeBackgroundNoise,
        ...(input.description ? { description: input.description } : {}),
      });
      return {
        voiceId: res.voiceId,
        requiresVerification: Boolean(res.requiresVerification),
      };
    } catch (error) {
      mapProviderError(error, apiKey);
    }
  }

  async isolateAudio(
    apiKey: string,
    input: { audioBuffer: Buffer; fileName: string; mimeType: string }
  ): Promise<Buffer> {
    try {
      const stream = await this.clientFor(apiKey).audioIsolation.convert({
        audio: {
          data: input.audioBuffer,
          filename: input.fileName,
          contentType: input.mimeType,
        },
      });
      return await streamToBuffer(stream);
    } catch (error) {
      mapProviderError(error, apiKey);
    }
  }

  async transcribeScribe(
    apiKey: string,
    input: { audioBuffer: Buffer; fileName: string; mimeType: string; languageCode?: string }
  ): Promise<{ text: string; languageCode?: string; audioDurationSecs?: number }> {
    try {
      const res = await this.clientFor(apiKey).speechToText.convert({
        modelId: 'scribe_v2',
        file: {
          data: input.audioBuffer,
          filename: input.fileName,
          contentType: input.mimeType,
        },
        ...(input.languageCode ? { languageCode: input.languageCode } : {}),
      });
      const single = res as { text?: string; languageCode?: string; audioDurationSecs?: number };
      return {
        text: String(single.text ?? '').trim(),
        ...(single.languageCode ? { languageCode: single.languageCode } : {}),
        ...(typeof single.audioDurationSecs === 'number'
          ? { audioDurationSecs: single.audioDurationSecs }
          : {}),
      };
    } catch (error) {
      mapProviderError(error, apiKey);
    }
  }

  async synthesizeWithTimestamps(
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
  ): Promise<{ audioBuffer: Buffer; alignment?: ElevenLabsCharacterAlignmentV1 }> {
    try {
      const res = await this.clientFor(apiKey).textToSpeech.convertWithTimestamps(
        input.voiceId,
        {
          text: input.text,
          modelId: input.modelId,
          outputFormat: input.outputFormat,
          ...(input.pronunciationDictionaryLocators?.length
            ? { pronunciationDictionaryLocators: input.pronunciationDictionaryLocators }
            : {}),
        }
      );
      const audioBuffer = Buffer.from(res.audioBase64, 'base64');
      const rawAlign = res.alignment ?? res.normalizedAlignment;
      const alignment: ElevenLabsCharacterAlignmentV1 | undefined = rawAlign
        ? {
            characters: rawAlign.characters ?? [],
            characterStartTimesSeconds: rawAlign.characterStartTimesSeconds ?? [],
            characterEndTimesSeconds: rawAlign.characterEndTimesSeconds ?? [],
          }
        : undefined;
      return { audioBuffer, ...(alignment ? { alignment } : {}) };
    } catch (error) {
      mapProviderError(error, apiKey);
    }
  }

  async generateSoundEffect(
    apiKey: string,
    input: { text: string; durationSeconds: number }
  ): Promise<Buffer> {
    try {
      const stream = await this.clientFor(apiKey).textToSoundEffects.convert({
        text: input.text,
        durationSeconds: Math.max(0.5, Math.min(22, input.durationSeconds)),
        outputFormat: 'mp3_44100_128',
        promptInfluence: 0.3,
      });
      return await streamToBuffer(stream);
    } catch (error) {
      mapProviderError(error, apiKey);
    }
  }

  async createPronunciationDictionary(
    apiKey: string,
    input: { name: string; rules: ElevenLabsPronunciationRuleV1[] }
  ): Promise<{ dictionaryId: string; versionId: string }> {
    try {
      const res = await this.clientFor(apiKey).pronunciationDictionaries.createFromRules({
        name: input.name,
        rules: input.rules.map((r) => ({
          type: 'alias' as const,
          stringToReplace: r.stringToReplace,
          alias: r.alias,
          caseSensitive: false,
          wordBoundaries: true,
        })),
      });
      return {
        dictionaryId: res.id,
        versionId: res.versionId,
      };
    } catch (error) {
      mapProviderError(error, apiKey);
    }
  }
}
