import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Put,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import type { Organization, User } from '@prisma/client';
import { z } from 'zod';
import { GetOrgFromRequest } from '@contentfactory/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@contentfactory/nestjs-libraries/user/user.from.request';
import { CheckPolicies } from '@contentfactory/backend/services/auth/permissions/permissions.ability';
import {
  AuthorizationActions,
  Sections,
} from '@contentfactory/backend/services/auth/permissions/permission.exception.class';
import { ElevenLabsService } from '@contentfactory/nestjs-libraries/elevenlabs/elevenlabs.service';
import { ElevenLabsReelNarrationService } from '@contentfactory/nestjs-libraries/elevenlabs/elevenlabs-reel-narration.service';
import { ElevenLabsPronunciationRuleSchemaV1 } from '@contentfactory/nestjs-libraries/elevenlabs/elevenlabs.types';

const settingsInputSchema = z
  .object({
    apiKey: z.string().trim().min(1).max(500).optional(),
    enabled: z.boolean().optional(),
    monthlyCharLimit: z
      .union([z.literal(0), z.number().int().min(100).max(50_000_000)])
      .nullable()
      .optional(),
  })
  .strict();

const selectVoiceSchema = z
  .object({
    voiceId: z.string().trim().min(1).max(160),
    voiceName: z.string().trim().min(1).max(120).optional(),
    generatePreview: z.boolean().optional(),
    locale: z.enum(['ru', 'en']).optional(),
  })
  .strict();

const pronunciationSchema = z
  .object({
    rules: z.array(ElevenLabsPronunciationRuleSchemaV1).max(50),
  })
  .strict();

const synthesizeSchema = z
  .object({
    text: z.string().trim().min(1).max(10000),
    title: z.string().trim().max(200).optional(),
    avatarId: z.string().trim().min(1).max(160).optional(),
    purpose: z.enum(['auto', 'telegram_voice', 'telegram_audio', 'narration']).optional(),
  })
  .strict();

const narrateReelSchema = z
  .object({
    operationId: z.string().trim().min(1).max(200),
    avatarId: z.string().trim().min(1).max(160).optional(),
    spokenScript: z.string().trim().max(10000).optional(),
    includeAmbient: z.boolean().optional(),
    ambientMoodEn: z.string().trim().max(400).optional(),
  })
  .strict();

function parseBody<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.infer<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException({
      code: 'ELEVENLABS_INPUT_INVALID',
      message: 'Invalid ElevenLabs request payload.',
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    });
  }
  return parsed.data;
}

const AVATAR_ID_PATTERN = /^[A-Za-z0-9_-]{1,160}$/;

function assertAvatarParam(avatarId: string): string {
  if (!AVATAR_ID_PATTERN.test(avatarId)) {
    throw new HttpException(
      { code: 'ELEVENLABS_AVATAR_INVALID', message: 'Invalid avatar identifier.' },
      HttpStatus.BAD_REQUEST
    );
  }
  return avatarId;
}

@ApiTags('ElevenLabs')
@Controller('/elevenlabs')
export class ElevenLabsController {
  constructor(
    private readonly elevenLabs: ElevenLabsService,
    private readonly reelNarration: ElevenLabsReelNarrationService
  ) {}

  @Get('/settings')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  getSettings(@GetOrgFromRequest() org: Organization) {
    return this.elevenLabs.getWorkspaceSettings(org.id);
  }

  @Post('/settings')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  saveSettings(@GetOrgFromRequest() org: Organization, @Body() body: unknown) {
    const input = parseBody(settingsInputSchema, body);
    return this.elevenLabs.saveWorkspaceSettings(org.id, input);
  }

  @Delete('/settings/key')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  clearKey(@GetOrgFromRequest() org: Organization) {
    return this.elevenLabs.clearWorkspaceKey(org.id);
  }

  @Get('/status')
  getStatus(@GetOrgFromRequest() org: Organization) {
    return this.elevenLabs.getWorkspaceStatus(org.id);
  }

  @Get('/voices')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  listVoices(@GetOrgFromRequest() org: Organization) {
    return this.elevenLabs.listAccountVoices(org.id);
  }

  @Get('/avatars/:avatarId/voice')
  getAvatarVoice(
    @GetOrgFromRequest() org: Organization,
    @Param('avatarId') avatarId: string
  ) {
    return this.elevenLabs.getAvatarVoice(org.id, assertAvatarParam(avatarId));
  }

  @Post('/avatars/:avatarId/voice/select')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  selectAvatarVoice(
    @GetOrgFromRequest() org: Organization,
    @Param('avatarId') avatarId: string,
    @Body() body: unknown
  ) {
    const input = parseBody(selectVoiceSchema, body);
    return this.elevenLabs.selectAvatarVoice(org.id, assertAvatarParam(avatarId), {
      voiceId: input.voiceId!,
      voiceName: input.voiceName,
      generatePreview: input.generatePreview,
      locale: input.locale,
    });
  }

  @Post('/avatars/:avatarId/voice/clone')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  @UseInterceptors(FileInterceptor('file'))
  cloneAvatarVoice(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('avatarId') avatarId: string,
    @UploadedFile() file?: Express.Multer.File,
    @Body() body?: Record<string, unknown>
  ) {
    if (!file?.buffer) {
      throw new BadRequestException({
        code: 'ELEVENLABS_AUDIO_REQUIRED',
        message: 'Audio recording file is required.',
      });
    }
    const consent =
      body?.consentConfirmed === true || body?.consentConfirmed === 'true';
    const voiceName = typeof body?.voiceName === 'string' ? body.voiceName : '';
    const locale = body?.locale === 'en' ? 'en' : 'ru';
    return this.elevenLabs.cloneAvatarVoice(org.id, user.id, assertAvatarParam(avatarId), {
      audioBuffer: file.buffer,
      mimeType: file.mimetype,
      fileName: file.originalname,
      voiceName,
      consentConfirmed: consent,
      locale,
    });
  }

  @Put('/avatars/:avatarId/voice/pronunciation')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  updatePronunciation(
    @GetOrgFromRequest() org: Organization,
    @Param('avatarId') avatarId: string,
    @Body() body: unknown
  ) {
    const input = parseBody(pronunciationSchema, body);
    return this.elevenLabs.updatePronunciationRules(
      org.id,
      assertAvatarParam(avatarId),
      input.rules
    );
  }

  @Post('/synthesize')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  synthesize(@GetOrgFromRequest() org: Organization, @Body() body: unknown) {
    const input = parseBody(synthesizeSchema, body);
    return this.elevenLabs.synthesizePostAudio(org.id, {
      text: input.text!,
      title: input.title,
      avatarId: input.avatarId,
      purpose: input.purpose,
    });
  }

  @Post('/narrate-reel')
  @CheckPolicies([AuthorizationActions.Create, Sections.EDITOR])
  narrateReel(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: unknown
  ) {
    const input = parseBody(narrateReelSchema, body);
    return this.reelNarration.narrateLocalReel(org.id, user.id, {
      operationId: input.operationId!,
      avatarId: input.avatarId,
      spokenScript: input.spokenScript,
      includeAmbient: input.includeAmbient,
      ambientMoodEn: input.ambientMoodEn,
    });
  }
}
