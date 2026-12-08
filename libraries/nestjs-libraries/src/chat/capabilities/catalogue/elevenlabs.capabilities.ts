import { z } from 'zod';
import { ElevenLabsController } from '@contentfactory/backend/api/routes/elevenlabs.controller';
import { ElevenLabsService } from '@contentfactory/nestjs-libraries/elevenlabs/elevenlabs.service';
import { ElevenLabsReelNarrationService } from '@contentfactory/nestjs-libraries/elevenlabs/elevenlabs-reel-narration.service';
import { defineCapability, door } from '../capability.types';

const id = z.string().trim().min(1).max(160);

export const voiceStatus = defineCapability({
  id: 'voice.status',
  group: 'media',
  label: { ru: 'Готовность озвучки', en: 'Voice synthesis status' },
  description:
    'Check whether ElevenLabs is configured and enabled for this workspace, whether instant voice cloning is available on the workspace plan, and the remaining monthly character quota. Free read.',
  input: z.object({}).strict(),
  risk: 'read',
  door: door(ElevenLabsController, 'getStatus'),
  untrusted: [],
  run: (ctx) => ctx.service(ElevenLabsService).getWorkspaceStatus(ctx.organizationId),
  summarize: (output) => ({ ...output }),
});

export const voicePronunciationSet = defineCapability({
  id: 'voice.pronunciation_set',
  group: 'avatar',
  label: { ru: 'Ударения и произношение', en: 'Set pronunciation rules' },
  description:
    'Save word-to-pronunciation aliases (such as brand names, acronyms, or Russian stress hints) on an avatar ElevenLabs voice so future voiceovers pronounce them consistently.',
  input: z
    .object({
      avatarId: id,
      rules: z
        .array(
          z
            .object({
              stringToReplace: z.string().trim().min(1).max(120),
              alias: z.string().trim().min(1).max(200),
            })
            .strict()
        )
        .max(50),
    })
    .strict(),
  risk: 'write',
  door: door(ElevenLabsController, 'updatePronunciation'),
  untrusted: ['workspace-text'],
  run: (ctx, input) =>
    ctx
      .service(ElevenLabsService)
      .updatePronunciationRules(ctx.organizationId, input.avatarId, input.rules),
  summarize: (output) => ({
    avatarId: output.avatarId,
    voiceId: output.voiceId,
    voiceName: output.voiceName,
    rulesCount: output.pronunciationRules.length,
  }),
});

export const voiceNarratePost = defineCapability({
  id: 'voice.narrate_post',
  group: 'media',
  label: { ru: 'Озвучить текст', en: 'Narrate post audio' },
  description:
    'Synthesize a spoken audio version of a post or author comment using the workspace ElevenLabs account and bound avatar voice, saving it into the workspace media library. Automatically picks a Telegram voice note (OGG Opus) for short comments up to 1200 characters or an MP3 audio track for longer articles unless overridden.',
  input: z
    .object({
      text: z.string().trim().min(1).max(10000),
      title: z.string().trim().max(200).optional(),
      avatarId: id.optional(),
      purpose: z.enum(['auto', 'telegram_voice', 'telegram_audio']).optional(),
    })
    .strict(),
  risk: 'paid',
  door: door(ElevenLabsController, 'synthesize'),
  untrusted: ['workspace-text'],
  run: (ctx, input) =>
    ctx.service(ElevenLabsService).synthesizePostAudio(ctx.organizationId, {
      text: input.text!,
      title: input.title,
      avatarId: input.avatarId,
      purpose: input.purpose,
    }),
  summarize: (output) => ({
    mediaId: output.mediaId,
    url: output.url,
    mimeType: output.mimeType,
    formatKind: output.formatKind,
    durationSeconds: output.durationSeconds,
    voiceName: output.voiceName,
  }),
});

export const voiceNarrateReel = defineCapability({
  id: 'voice.narrate_reel',
  group: 'media',
  label: { ru: 'Озвучить локальный Reel', en: 'Narrate local Reel' },
  description:
    'Add ElevenLabs voiceover, synced word-group captions, and a subtle ambient sound bed (default on) to an already rendered local Reel operation and compose the final MP4 with verified server alignment evidence. Write ambientMoodEn in English if provided.',
  input: z
    .object({
      operationId: z.string().trim().min(1).max(200),
      avatarId: id.optional(),
      spokenScript: z.string().trim().max(10000).optional(),
      includeAmbient: z.boolean().optional(),
      ambientMoodEn: z.string().trim().max(400).optional(),
    })
    .strict(),
  risk: 'paid',
  door: door(ElevenLabsController, 'narrateReel'),
  untrusted: ['workspace-text'],
  run: (ctx, input) =>
    ctx
      .service(ElevenLabsReelNarrationService)
      .narrateLocalReel(ctx.organizationId, ctx.userId, {
        operationId: input.operationId!,
        avatarId: input.avatarId,
        spokenScript: input.spokenScript,
        includeAmbient: input.includeAmbient,
        ambientMoodEn: input.ambientMoodEn,
      }),
  summarize: (output) => ({
    composition: output.composition,
    narrationMediaId: output.narrationMediaId,
    musicMediaId: output.musicMediaId,
    voiceName: output.voiceName,
  }),
});

export const ELEVENLABS_CAPABILITIES = [
  voiceStatus,
  voicePronunciationSet,
  voiceNarratePost,
  voiceNarrateReel,
] as const;
