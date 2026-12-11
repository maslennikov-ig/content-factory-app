import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
} from 'class-validator';

export class VkDto {
  @IsOptional()
  @IsIn(['post', 'clip'])
  post_type?: 'post' | 'clip';

  @IsOptional()
  @IsInt()
  @IsPositive()
  group_id?: number;

  @IsOptional()
  @IsBoolean()
  from_group?: boolean;

  @IsOptional()
  @IsBoolean()
  wallpost?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  description?: string;
}
