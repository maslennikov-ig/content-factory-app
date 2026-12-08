import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { SocialFactoryRepository } from '../content-intelligence/social-factory/social-factory.repository';
import { SocialFactoryProductionService, type ProductionOperation } from '../content-intelligence/social-factory/production.service';
import type { CampaignItemV1 } from '../content-intelligence/social-factory/contracts/social-factory.v1';
import { ElevenLabsService } from './elevenlabs.service';

@Injectable()
export class ElevenLabsReelNarrationService {
  constructor(
    private readonly store: SocialFactoryRepository,
    private readonly elevenLabs: ElevenLabsService,
    private readonly production: SocialFactoryProductionService
  ) {}

  async narrateLocalReel(
    organizationId: string,
    actorId: string,
    input: {
      operationId: string;
      avatarId?: string;
      spokenScript?: string;
      includeAmbient?: boolean;
      ambientMoodEn?: string;
    }
  ) {
    const opRow = await this.store.read<ProductionOperation>(
      organizationId,
      'editorial',
      input.operationId
    );
    const op = opRow?.payload;
    if (!op || op.version !== 2 || op.baseInput?.actorId !== actorId || !op.baseInput.sourceArtifact) {
      throw new HttpException(
        { code: 'ELEVENLABS_REEL_OPERATION_NOT_FOUND', message: 'Reel operation not found.' },
        HttpStatus.NOT_FOUND
      );
    }

    const itemRow = await this.store.read<CampaignItemV1>(
      organizationId,
      'campaign_item',
      op.itemId
    );
    const item = itemRow?.payload;
    const material = item?.material ?? op.videoBaseMaterial ?? op.material;
    if (!item || !material) {
      throw new HttpException(
        { code: 'ELEVENLABS_REEL_MATERIAL_MISSING', message: 'Prepared Reel material is required.' },
        HttpStatus.CONFLICT
      );
    }

    const videoAsset = material.assets.find((a) => a.kind === 'video');
    if (!videoAsset?.mediaId) {
      throw new HttpException(
        {
          code: 'ELEVENLABS_REEL_VIDEO_MISSING',
          message: 'Render the local Reel visuals first before adding voice narration.',
        },
        HttpStatus.CONFLICT
      );
    }

    const scriptFromScenes = material.scenes
      ?.map((s) => s.spokenText?.trim() || s.screenText?.trim() || '')
      .filter(Boolean)
      .join(' ');
    const spokenText = (
      input.spokenScript?.trim() ||
      material.script?.trim() ||
      scriptFromScenes ||
      [material.hook, material.body].filter(Boolean).join(' ').trim()
    ).trim();

    if (!spokenText) {
      throw new HttpException(
        { code: 'ELEVENLABS_TEXT_REQUIRED', message: 'Spoken script is empty.' },
        HttpStatus.BAD_REQUEST
      );
    }

    const narration = await this.elevenLabs.synthesizePostAudio(organizationId, {
      text: spokenText,
      title: material.title,
      avatarId: input.avatarId,
      purpose: 'narration',
    });

    const videoDuration = Math.max(
      narration.durationSeconds,
      Number(videoAsset.durationSeconds ?? narration.durationSeconds)
    );
    const clampedDuration = Math.min(600, Math.max(1, Number(videoDuration.toFixed(2))));

    let musicMediaId: string | undefined;
    if (input.includeAmbient !== false) {
      const ambient = await this.elevenLabs.generateAmbientBed(organizationId, {
        moodPromptEn: input.ambientMoodEn,
        durationSeconds: Math.min(22, Math.max(5, Math.round(clampedDuration))),
      });
      musicMediaId = ambient.mediaId;
    }

    const sourceRef = op.baseInput.sourceArtifact.ref;
    const sourceObj = {
      pieceId: sourceRef.pieceId,
      revision: sourceRef.revision,
      textSha256: op.baseInput.sourceArtifact.contentDigest,
      ...(sourceRef.kind === 'adaptation' ? { adaptationId: sourceRef.adaptationId } : {}),
    };

    const isLong = item.format === 'long_video';
    const hasCues = Boolean(narration.cues?.length);
    const manifest = {
      version: 3 as const,
      kind: 'local_owned_composition' as const,
      source: sourceObj,
      ...(op.productionId ? { sourceProductionRevisionId: op.productionId } : {}),
      title: material.title || 'Voiced Reel',
      locale: op.baseInput.sourceArtifact.locale || 'ru-RU',
      funding: { kind: 'local_compute' as const, scope: 'final_only' as const },
      settings: {
        width: isLong ? (1920 as const) : (1080 as const),
        height: isLong ? (1080 as const) : (1920 as const),
        fps: 30 as const,
        fit: 'contain_pad' as const,
        transition: 'hard_cut' as const,
        captions: hasCues ? ('authored_timed_text' as const) : ('none' as const),
      },
      scenes: [
        {
          id: 'scene-1',
          mediaId: videoAsset.mediaId,
          durationSeconds: clampedDuration,
          sourceAudio: 'silent' as const,
        },
      ],
      narration: {
        mediaId: narration.mediaId,
        mode: 'replace' as const,
        gain: 1 as const,
        offsetSeconds: 0 as const,
      },
      ...(musicMediaId
        ? {
            music: {
              mediaId: musicMediaId,
              gain: 0.15 as const,
              offsetSeconds: 0 as const,
              fit: 'trim_to_edit' as const,
            },
          }
        : {}),
      ...(hasCues && narration.cues
        ? {
            timedText: {
              origin: 'authored_timed_text' as const,
              cues: narration.cues,
              ...(narration.alignmentEvidenceId
                ? { alignmentEvidenceId: narration.alignmentEvidenceId }
                : {}),
            },
          }
        : {}),
    };

    const composition = await this.production.composeLocalVideoV2(organizationId, actorId, {
      operationId: op.id,
      expectedContentRevision: item.contentRevision,
      requestId: `elevenlabs-reel-${randomUUID()}`,
      manifest,
    });

    return {
      composition,
      narrationMediaId: narration.mediaId,
      narrationUrl: narration.url,
      ...(musicMediaId ? { musicMediaId } : {}),
      ...(narration.alignmentEvidenceId
        ? { alignmentEvidenceId: narration.alignmentEvidenceId }
        : {}),
      voiceId: narration.voiceId,
      voiceName: narration.voiceName,
    };
  }
}
