import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class ResultsOverviewQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  from?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  to?: string;
}

export class ResultsPostsQueryDto extends ResultsOverviewQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  integrationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  platform?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  format?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  tag?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  verdict?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @IsIn(['publishedAt', 'ratioToMedian', 'views', 'engagements', 'clicks'])
  sortBy?: 'publishedAt' | 'ratioToMedian' | 'views' | 'engagements' | 'clicks';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortDir?: 'asc' | 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class ResultsInsightsQueryDto extends ResultsOverviewQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(14)
  @Max(730)
  minAgeDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(14)
  @Max(730)
  maxAgeDays?: number;
}

export class MergeReleasePostsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  trackedPostIds!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(128)
  releaseGroupId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  title?: string;
}

export class UnlinkReleasePostDto {
  @IsString()
  @MaxLength(128)
  trackedPostId!: string;
}

export class LinkReleasePostDto {
  @IsString()
  @MaxLength(128)
  trackedPostId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  releaseKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  releaseGroupId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  title?: string;

  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class CreatePieceFromResultDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  trackedPostId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  releaseGroupId?: string;

  @IsOptional()
  @IsIn(['ru', 'en'])
  language?: 'ru' | 'en';
}

export class CreateTrackedLinkDto {
  @IsString()
  @MaxLength(2048)
  targetUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  integrationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  postId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  trackedPostId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  releaseGroupId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmSource?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmMedium?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmCampaign?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmContent?: string;
}

export class SyncWorkspaceChannelsDto {
  @IsOptional()
  @IsBoolean()
  onlyStale?: boolean;
}

export class UpdateWorkspaceLinkSettingsDto {
  @IsIn(['BUILTIN', 'KUTT'])
  provider!: 'BUILTIN' | 'KUTT';

  @IsOptional()
  @IsString()
  @MaxLength(512)
  kuttEndpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  kuttDomain?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  kuttApiKey?: string;

  @IsOptional()
  @IsBoolean()
  clearApiKey?: boolean;
}
