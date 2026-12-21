import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsDateString,
  IsNotEmpty,
  ValidateNested,
  IsArray,
  IsBoolean,
  IsIn,
  Matches,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type {
  CommentOperatingMode,
  CommentPolicyRules,
  CommentPolicyScopeType,
} from '@contentfactory/nestjs-libraries/audience-comments/audience-comments.types';

export class SyncCommentsDto {
  @IsOptional()
  @IsString()
  integrationId?: string;

  @IsOptional()
  @IsBoolean()
  isBackfill?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limitPosts?: number;
}

export class GenerateCommentDraftDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  extraInstruction?: string;

  @IsOptional()
  @IsBoolean()
  forceDraft?: boolean;
}

export class EditCommentDraftDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedRevision?: number;

  @IsString()
  @MaxLength(4000)
  text!: string;
}

export class ApproveCommentDraftDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedRevision?: number;
}

export class SendCommentDraftDto {
  @IsOptional()
  @IsString()
  expectedDigest?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  idempotencyKey?: string;
}

export class BulkApproveCommentDraftsDto {
  @IsArray()
  @IsString({ each: true })
  draftIds!: string[];
}

export class DismissCommentDraftDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ManualReplyCommentDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  expectedCommentHash?: string;

  @IsString()
  @MaxLength(4000)
  text!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  idempotencyKey?: string;
}

class ArchiveThreadTargetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  id!: string;

  @IsDateString()
  latestCommentAt!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  latestCommentHash!: string;
}

export class ArchiveThreadsDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  integrationId!: string;

  @IsDateString()
  before!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ArchiveThreadTargetDto)
  threads!: ArchiveThreadTargetDto[];
}

export class SkipCommentThreadDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class EscalateCommentThreadDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class MarkCommentThreadReadDto {
  @IsOptional()
  @IsBoolean()
  unread?: boolean;
}

export class ConvertCommentsToIdeaDto {
  @IsArray()
  @IsString({ each: true })
  threadIds!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class ApplyCommentLearningRuleDto {
  @IsString()
  integrationId!: string;

  @IsOptional()
  @IsString()
  eventId?: string;

  @IsString()
  @MaxLength(1000)
  instruction!: string;

  @IsEnum(['STYLE', 'FACT'])
  kind!: 'STYLE' | 'FACT';

  @IsOptional()
  @IsBoolean()
  revert?: boolean;
}

export class UpdateCommentSourceDto {
  @IsString()
  @MaxLength(200)
  integrationId: string;

  @IsBoolean()
  enabled: boolean;
}

export class UpdateCommentSettingsDto {
  @IsEnum(['WORKSPACE_DEFAULT', 'CHANNEL', 'PUBLICATION'])
  scopeType!: CommentPolicyScopeType;

  @IsOptional()
  @IsString()
  integrationId?: string;

  @IsOptional()
  @IsString()
  trackedPostId?: string;

  @IsOptional()
  @IsEnum(['MANUAL', 'SEMI_AUTOMATIC', 'AUTOMATIC'])
  mode?: CommentOperatingMode;

  @IsOptional()
  @IsBoolean()
  paused?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  pauseReason?: string;

  @IsOptional()
  @IsObject()
  rules?: Partial<CommentPolicyRules>;
}

export class PauseCommentAutomationDto {
  @IsOptional()
  @IsString()
  integrationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ResumeCommentAutomationDto {
  @IsOptional()
  @IsString()
  integrationId?: string;
}

export class YouTubeConsentDecisionDto {
  @IsIn(['ai', 'telegram', 'agents'])
  purpose!: 'ai' | 'telegram' | 'agents';

  @IsBoolean()
  granted!: boolean;

  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  revision!: string;
}
