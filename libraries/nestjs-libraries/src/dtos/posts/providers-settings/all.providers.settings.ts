import { RedditSettingsDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/reddit.dto';
import { PinterestSettingsDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/pinterest.dto';
import { YoutubeSettingsDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/youtube.settings.dto';
import { TikTokDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/tiktok.dto';
import { XDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/x.dto';
import { LemmySettingsDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/lemmy.dto';
import { DribbbleDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/dribbble.dto';
import { DiscordDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/discord.dto';
import { SlackDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/slack.dto';
import { KickDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/kick.dto';
import { TwitchDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/twitch.dto';
import { InstagramDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/instagram.dto';
import { LinkedinDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/linkedin.dto';
import {
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { MediumSettingsDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/medium.settings.dto';
import { DevToSettingsDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/dev.to.settings.dto';
import { HashnodeSettingsDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/hashnode.settings.dto';
import { WordpressDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/wordpress.dto';
import { ListmonkDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/listmonk.dto';
import { GmbSettingsDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/gmb.settings.dto';
import { FarcasterDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/farcaster.dto';
import { FacebookDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/facebook.dto';
import { MoltbookDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/moltbook.dto';
import { SkoolDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/skool.dto';
import { WhopDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/whop.dto';
import { MeweDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/mewe.dto';
import { TumblrDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/tumblr.dto';
import { VkDto } from '@contentfactory/nestjs-libraries/dtos/posts/providers-settings/vk.dto';

export type ProviderExtension<T extends string, M> = { __type: T } & M;
export type AllProvidersSettings =
  | ProviderExtension<'reddit', RedditSettingsDto>
  | ProviderExtension<'lemmy', LemmySettingsDto>
  | ProviderExtension<'youtube', YoutubeSettingsDto>
  | ProviderExtension<'pinterest', PinterestSettingsDto>
  | ProviderExtension<'dribbble', DribbbleDto>
  | ProviderExtension<'tiktok', TikTokDto>
  | ProviderExtension<'discord', DiscordDto>
  | ProviderExtension<'slack', SlackDto>
  | ProviderExtension<'kick', KickDto>
  | ProviderExtension<'twitch', TwitchDto>
  | ProviderExtension<'x', XDto>
  | ProviderExtension<'linkedin', LinkedinDto>
  | ProviderExtension<'linkedin-page', LinkedinDto>
  | ProviderExtension<'instagram', InstagramDto>
  | ProviderExtension<'instagram-standalone', InstagramDto>
  | ProviderExtension<'medium', MediumSettingsDto>
  | ProviderExtension<'devto', DevToSettingsDto>
  | ProviderExtension<'hashnode', HashnodeSettingsDto>
  | ProviderExtension<'wordpress', WordpressDto>
  | ProviderExtension<'listmonk', ListmonkDto>
  | ProviderExtension<'gmb', GmbSettingsDto>
  | ProviderExtension<'facebook', FacebookDto>
  | ProviderExtension<'wrapcast', FarcasterDto>
  | ProviderExtension<'threads', None>
  | ProviderExtension<'mastodon', None>
  | ProviderExtension<'bluesky', None>
  | ProviderExtension<'telegram', TelegramSettings>
  | ProviderExtension<'nostr', None>
  | ProviderExtension<'moltbook', MoltbookDto>
  | ProviderExtension<'vk', VkDto>
  | ProviderExtension<'skool', SkoolDto>
  | ProviderExtension<'mewe', MeweDto>
  | ProviderExtension<'tumblr', TumblrDto>
  | ProviderExtension<'whop', WhopDto>;

type None = NonNullable<unknown>;

class TelegramStoryLinkAreaDto {
  @IsString()
  url!: string;

  @IsOptional()
  @IsString()
  label?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  xPercentage?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  yPercentage?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(100)
  widthPercentage?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(100)
  heightPercentage?: number;

  @IsOptional()
  @IsNumber()
  @Min(-360)
  @Max(360)
  rotationAngle?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  cornerRadiusPercentage?: number;
}

class TelegramStorySettingsDto {
  @IsOptional()
  @IsIn([21600, 43200, 86400, 172800])
  activePeriod?: 21600 | 43200 | 86400 | 172800;

  @IsOptional()
  @IsBoolean()
  postToChatPage?: boolean;

  @IsOptional()
  @IsBoolean()
  isAnimation?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(60)
  coverFrameTimestamp?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(60)
  durationSeconds?: number;

  @IsOptional()
  @Type(() => TelegramStoryLinkAreaDto)
  @ValidateNested()
  linkArea?: TelegramStoryLinkAreaDto;
}

class TelegramSettings {
  @IsOptional()
  @IsIn(['rich', 'story'])
  telegramFormat?: 'rich' | 'story';

  @IsOptional()
  @Type(() => TelegramStorySettingsDto)
  @ValidateNested()
  telegramStory?: TelegramStorySettingsDto;
}

export const allProviders = (setEmpty?: any) => {
  return [
    { value: RedditSettingsDto, name: 'reddit' },
    { value: LemmySettingsDto, name: 'lemmy' },
    { value: YoutubeSettingsDto, name: 'youtube' },
    { value: PinterestSettingsDto, name: 'pinterest' },
    { value: DribbbleDto, name: 'dribbble' },
    { value: TikTokDto, name: 'tiktok' },
    { value: DiscordDto, name: 'discord' },
    { value: SlackDto, name: 'slack' },
    { value: KickDto, name: 'kick' },
    { value: TwitchDto, name: 'twitch' },
    { value: XDto, name: 'x' },
    { value: LinkedinDto, name: 'linkedin' },
    { value: LinkedinDto, name: 'linkedin-page' },
    { value: InstagramDto, name: 'instagram' },
    { value: InstagramDto, name: 'instagram-standalone' },
    { value: MediumSettingsDto, name: 'medium' },
    { value: DevToSettingsDto, name: 'devto' },
    { value: WordpressDto, name: 'wordpress' },
    { value: HashnodeSettingsDto, name: 'hashnode' },
    { value: ListmonkDto, name: 'listmonk' },
    { value: GmbSettingsDto, name: 'gmb' },
    { value: FarcasterDto, name: 'wrapcast' },
    { value: FacebookDto, name: 'facebook' },
    { value: setEmpty, name: 'threads' },
    { value: setEmpty, name: 'mastodon' },
    { value: setEmpty, name: 'bluesky' },
    { value: TelegramSettings, name: 'telegram' },
    { value: setEmpty, name: 'nostr' },
    { value: VkDto, name: 'vk' },
    { value: MoltbookDto, name: 'moltbook' },
    { value: SkoolDto, name: 'skool' },
    { value: WhopDto, name: 'whop' },
    { value: MeweDto, name: 'mewe' },
    { value: TumblrDto, name: 'tumblr' },
  ].filter((f) => f.value);
};

export class EmptySettings {
  @IsIn(allProviders(EmptySettings).map((p) => p.name), {
    message: `"__type" must be ${allProviders(EmptySettings)
      .map((p) => p.name)
      .join(', ')}`,
  })
  __type: string;
}
