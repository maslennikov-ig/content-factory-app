import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HttpException, HttpStatus } from '@nestjs/common';
import { parseBuffer } from 'music-metadata';

const execFileAsync = promisify(execFile);

export const ELEVENLABS_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const ELEVENLABS_SUPPORTED_AUDIO_MIME = [
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/vnd.wave',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/ogg',
  'audio/opus',
  'audio/webm',
  'audio/flac',
  'video/webm',
] as const;

export function normalizeAudioMimeType(mimeType?: string): string {
  const base = (mimeType ?? 'audio/webm').split(';')[0]?.trim().toLowerCase();
  return base || 'audio/webm';
}

export function extensionForAudioMime(mimeType: string): string {
  const mime = normalizeAudioMimeType(mimeType);
  if (mime === 'audio/mpeg' || mime === 'audio/mp3') return 'mp3';
  if (mime === 'audio/wav' || mime === 'audio/x-wav' || mime === 'audio/vnd.wave') return 'wav';
  if (mime === 'audio/mp4' || mime === 'audio/x-m4a' || mime === 'audio/m4a') return 'm4a';
  if (mime === 'audio/ogg') return 'ogg';
  if (mime === 'audio/opus') return 'opus';
  if (mime === 'audio/flac') return 'flac';
  return 'webm';
}

export function validateAudioInput(buffer: Buffer, mimeType?: string): string {
  const normalized = normalizeAudioMimeType(mimeType);
  if (!(ELEVENLABS_SUPPORTED_AUDIO_MIME as readonly string[]).includes(normalized)) {
    throw new HttpException(
      { code: 'ELEVENLABS_UNSUPPORTED_AUDIO', message: 'Unsupported audio format.' },
      HttpStatus.BAD_REQUEST
    );
  }
  if (!Buffer.isBuffer(buffer) || buffer.byteLength <= 0 || buffer.byteLength > ELEVENLABS_MAX_AUDIO_BYTES) {
    throw new HttpException(
      {
        code: 'ELEVENLABS_AUDIO_SIZE_INVALID',
        message: 'Audio file must be non-empty and under 25 MB.',
      },
      HttpStatus.BAD_REQUEST
    );
  }
  return normalized;
}

export async function measureAudioDurationSeconds(
  buffer: Buffer,
  mimeType: string,
  fallbackTextLength = 0
): Promise<number> {
  try {
    const parsed = await parseBuffer(buffer, { mimeType: normalizeAudioMimeType(mimeType) });
    const duration = parsed.format.duration;
    if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
      return Number(duration.toFixed(2));
    }
  } catch {
    // Fallback below when container lacks duration header.
  }
  // Safe deterministic estimate (~14 chars/sec spoken speech, min 1s).
  return Math.max(1, Number((fallbackTextLength / 14).toFixed(2)));
}

/**
 * Inspects background noise floor when FFmpeg is configured; falls back to enabling
 * noise cleanup for browser/phone recordings when probing is unavailable.
 * Notice: ElevenLabs recommends `removeBackgroundNoise: false` on clean studio audio
 * to avoid degrading vocal fidelity, and `true` when ambient noise is present.
 */
export async function detectBackgroundNoise(
  buffer: Buffer,
  mimeType: string
): Promise<{ noisy: boolean; removeBackgroundNoise: boolean; noiseFloorDb?: number }> {
  const ffmpeg = process.env.CF_LOCAL_COMPOSITION_FFMPEG || process.env.CF_LOCAL_REEL_FFMPEG;
  if (!ffmpeg) {
    return { noisy: true, removeBackgroundNoise: true };
  }
  const workDir = await mkdtemp(join(tmpdir(), 'cf-el-probe-'));
  const ext = extensionForAudioMime(mimeType);
  const file = join(workDir, `sample.${ext}`);
  try {
    await writeFile(file, buffer);
    const { stderr } = await execFileAsync(
      ffmpeg,
      ['-nostdin', '-i', file, '-af', 'astats=metadata=0:reset=0', '-f', 'null', '-'],
      { timeout: 10_000, maxBuffer: 512 * 1024 }
    );
    const match = /RMS level dB:\s*(-?\d+(?:\.\d+)?)/i.exec(stderr || '');
    const minMatch = /Min level dB:\s*(-?\d+(?:\.\d+)?)/i.exec(stderr || '');
    const floor = minMatch ? Number(minMatch[1]) : match ? Number(match[1]) : undefined;
    if (floor !== undefined && Number.isFinite(floor)) {
      const noisy = floor > -50;
      return { noisy, removeBackgroundNoise: noisy, noiseFloorDb: floor };
    }
  } catch {
    // Probe unavailable for this container/runtime; default to safe cleanup.
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
  return { noisy: true, removeBackgroundNoise: true };
}
