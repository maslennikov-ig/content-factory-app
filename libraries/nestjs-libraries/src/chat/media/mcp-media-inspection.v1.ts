import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { parseSync } from 'subtitle';

const execFileAsync = promisify(execFile);

export type MediaInspectionV1 = {
  width?: number;
  height?: number;
  fps?: number;
  durationSeconds?: number;
  videoCodec?: string;
  audioCodec?: string;
  audioSampleRate?: number;
  pixelFormat?: string;
  bitRate?: number;
  hasAudio?: boolean;
  fileSizeBytes: number;
  aspectRatio?: string;
  cueCount?: number;
  warnings: string[];
};

type FfprobeStream = {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  duration?: string | number;
  sample_rate?: string | number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  bit_rate?: string | number;
};

type FfprobeOutput = {
  streams?: FfprobeStream[];
  format?: {
    duration?: string | number;
    bit_rate?: string | number;
    size?: string | number;
  };
};

export type MediaInspectionDepsV1 = {
  runFfprobe?: (filePath: string) => Promise<FfprobeOutput>;
};

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

function computeAspectRatio(width?: number, height?: number): string | undefined {
  if (!width || !height || width <= 0 || height <= 0) return undefined;
  const divisor = gcd(Math.round(width), Math.round(height));
  return `${Math.round(width) / divisor}:${Math.round(height) / divisor}`;
}

function parseFrameRate(raw?: string): number | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const [numStr, denStr] = raw.split('/');
  const num = Number(numStr);
  const den = denStr === undefined ? 1 : Number(denStr);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0 || num <= 0) return undefined;
  return Math.round((num / den) * 1000) / 1000;
}

function parsePositiveNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

async function defaultRunFfprobe(filePath: string): Promise<FfprobeOutput> {
  const ffprobeBin = process.env.CF_FFPROBE_PATH || process.env.CF_LOCAL_COMPOSITION_FFPROBE || 'ffprobe';
  const { stdout } = await execFileAsync(
    ffprobeBin,
    [
      '-v', 'error',
      '-max_alloc', '268435456',
      '-threads', '2',
      '-protocol_whitelist', 'file,pipe',
      '-show_entries',
      'stream=codec_type,codec_name,pix_fmt,width,height,duration,sample_rate,channels,avg_frame_rate,r_frame_rate,bit_rate:format=duration,bit_rate,size',
      '-of', 'json',
      filePath,
    ],
    { timeout: 15_000, maxBuffer: 512 * 1024, windowsHide: true }
  );
  return JSON.parse(stdout) as FfprobeOutput;
}

/**
 * Inspect an already-validated uploaded file on disk (sharp for images,
 * subtitle for .vtt/.srt, execFile ffprobe without shell interpolation for video/audio).
 */
export async function inspectUploadedMediaFileV1(
  filePath: string,
  mimeType: string,
  fileSizeBytes: number,
  deps?: MediaInspectionDepsV1
): Promise<MediaInspectionV1> {
  if (mimeType.startsWith('image/')) {
    try {
      const imageBytes = await readFile(filePath);
      const meta = await sharp(imageBytes, { limitInputPixels: 40_000_000 }).metadata();
      const width = meta.width || undefined;
      const height = meta.height || undefined;
      return {
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        ...(computeAspectRatio(width, height) ? { aspectRatio: computeAspectRatio(width, height) } : {}),
        fileSizeBytes,
        warnings: [],
      };
    } catch {
      return { fileSizeBytes, warnings: ['Image dimensions could not be read.'] };
    }
  }

  if (mimeType === 'text/vtt' || mimeType === 'application/x-subrip') {
    try {
      const text = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '');
      const nodes = parseSync(text);
      const cues = nodes.filter((node): node is Extract<typeof node, { type: 'cue' }> => node.type === 'cue');
      const maxEndMs = cues.reduce((max, cue) => Math.max(max, Number(cue.data?.end || 0)), 0);
      return {
        cueCount: cues.length,
        ...(maxEndMs > 0 ? { durationSeconds: Math.round((maxEndMs / 1000) * 1000) / 1000 } : {}),
        fileSizeBytes,
        warnings: [],
      };
    } catch {
      return { fileSizeBytes, warnings: ['Subtitle metadata could not be inspected.'] };
    }
  }

  if (mimeType.startsWith('video/') || mimeType.startsWith('audio/')) {
    let probe: FfprobeOutput;
    try {
      probe = await (deps?.runFfprobe ?? defaultRunFfprobe)(filePath);
    } catch {
      return {
        fileSizeBytes,
        warnings: ['ffprobe unavailable; codec and duration checks skipped.'],
      };
    }

    const streams = Array.isArray(probe?.streams) ? probe.streams : [];
    const video = streams.find((s) => s.codec_type === 'video');
    const audio = streams.find((s) => s.codec_type === 'audio');
    const isVideo = mimeType.startsWith('video/');

    const width = parsePositiveNumber(video?.width);
    const height = parsePositiveNumber(video?.height);
    const fps = parseFrameRate(video?.avg_frame_rate) ?? parseFrameRate(video?.r_frame_rate);
    const durationRaw =
      parsePositiveNumber(probe?.format?.duration) ??
      parsePositiveNumber(video?.duration) ??
      parsePositiveNumber(audio?.duration);
    const durationSeconds = durationRaw !== undefined ? Math.round(durationRaw * 1000) / 1000 : undefined;
    const videoCodec = video?.codec_name ? String(video.codec_name).toLowerCase() : undefined;
    const audioCodec = audio?.codec_name ? String(audio.codec_name).toLowerCase() : undefined;
    const audioSampleRate = parsePositiveNumber(audio?.sample_rate);
    const pixelFormat = video?.pix_fmt ? String(video.pix_fmt).toLowerCase() : undefined;
    const bitRate =
      parsePositiveNumber(probe?.format?.bit_rate) ??
      parsePositiveNumber(video?.bit_rate) ??
      parsePositiveNumber(audio?.bit_rate);
    const hasAudio = Boolean(audio);
    const aspectRatio = computeAspectRatio(width, height);

    const warnings: string[] = [];
    if (isVideo) {
      if (videoCodec && videoCodec !== 'h264') {
        warnings.push(`Video codec is ${videoCodec}; Meta/TikTok recommend H.264 (h264).`);
      }
      if (pixelFormat && pixelFormat !== 'yuv420p') {
        warnings.push(`Pixel format is ${pixelFormat}; yuv420p is recommended to avoid Meta 2207052 transcode failures.`);
      }
      if (hasAudio && audioCodec && audioCodec !== 'aac') {
        warnings.push(`Audio codec is ${audioCodec}; AAC is recommended for social video platforms.`);
      }
      if (hasAudio && audioSampleRate && audioSampleRate !== 48000) {
        warnings.push(`Audio sample rate is ${audioSampleRate} Hz; 48000 Hz AAC is recommended.`);
      }
      if (bitRate && bitRate > 20_000_000) {
        warnings.push(`Video bitrate (${Math.round(bitRate / 1_000_000)} Mbps) exceeds 20 Mbps and may fail platform ingest.`);
      }
      if (durationSeconds && durationSeconds > 90) {
        warnings.push(`Duration (${durationSeconds}s) exceeds 90s Instagram Reels recommended limit.`);
      }
      if (durationSeconds && durationSeconds > 180) {
        warnings.push(`Duration (${durationSeconds}s) exceeds 180s YouTube Shorts limit.`);
      }
    } else if (hasAudio && audioCodec && !['aac', 'mp3', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le'].includes(audioCodec)) {
      warnings.push(`Audio codec ${audioCodec} may require transcoding.`);
    }

    return {
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(fps !== undefined ? { fps } : {}),
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      ...(videoCodec ? { videoCodec } : {}),
      ...(audioCodec ? { audioCodec } : {}),
      ...(audioSampleRate !== undefined ? { audioSampleRate } : {}),
      ...(pixelFormat ? { pixelFormat } : {}),
      ...(bitRate !== undefined ? { bitRate } : {}),
      hasAudio,
      fileSizeBytes,
      ...(aspectRatio ? { aspectRatio } : {}),
      warnings,
    };
  }

  if (mimeType === 'application/pdf') {
    try {
      const head = (await readFile(filePath)).subarray(0, 8).toString('ascii');
      if (!head.startsWith('%PDF-')) {
        return { fileSizeBytes, warnings: ['PDF header (%PDF-) was not found at byte 0.'] };
      }
    } catch {
      // Ignore unreadable file metadata fallback
    }
    return { fileSizeBytes, warnings: [] };
  }

  return { fileSizeBytes, warnings: [] };
}
