import { createHash } from 'node:crypto';
import {
  localCompositionDigestV2,
} from '../videos/local-reel/local-composition.v2';
import type {
  ElevenLabsAlignmentEvidencePayloadV1,
  ElevenLabsCharacterAlignmentV1,
  LocalCompositionCueV2,
} from './elevenlabs.types';

const sha256 = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');

const MIN_CUE_SECONDS = 1 / 30;
const MAX_CUE_CHARS = 42;
const MAX_CUE_WORDS = 6;
const HARD_SENTENCE_BREAK = /[.!?…;:]$/;

interface WordSpan {
  text: string;
  startSeconds: number;
  endSeconds: number;
}

function extractWordSpans(alignment: ElevenLabsCharacterAlignmentV1): WordSpan[] {
  const { characters, characterStartTimesSeconds, characterEndTimesSeconds } = alignment;
  const count = Math.min(
    characters.length,
    characterStartTimesSeconds.length,
    characterEndTimesSeconds.length
  );
  const words: WordSpan[] = [];
  let buf = '';
  let wordStart: number | null = null;
  let wordEnd = 0;

  const flush = () => {
    const clean = buf.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (clean && wordStart !== null) {
      words.push({
        text: clean,
        startSeconds: Math.max(0, wordStart),
        endSeconds: Math.max(wordStart + MIN_CUE_SECONDS, wordEnd),
      });
    }
    buf = '';
    wordStart = null;
    wordEnd = 0;
  };

  for (let i = 0; i < count; i++) {
    const ch = characters[i] ?? '';
    const start = Number(characterStartTimesSeconds[i]);
    const end = Number(characterEndTimesSeconds[i]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    if (wordStart === null) wordStart = start;
    wordEnd = Math.max(wordEnd, end);
    buf += ch;
  }
  flush();
  return words;
}

/**
 * Converts ElevenLabs character-level alignment into non-overlapping,
 * viewport-friendly `speech_caption` cues compatible with `LocalCompositionInputV2Schema`.
 */
export function buildSpeechCuesFromAlignment(
  alignment: ElevenLabsCharacterAlignmentV1 | undefined,
  maxDurationSeconds: number,
  fallbackText?: string
): LocalCompositionCueV2[] {
  const safeMax = Number.isFinite(maxDurationSeconds) && maxDurationSeconds > MIN_CUE_SECONDS
    ? Math.min(600, maxDurationSeconds)
    : 600;

  const words = alignment ? extractWordSpans(alignment) : [];
  if (!words.length) {
    const fallback = (fallbackText ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!fallback) return [];
    const tokens = fallback.split(' ').filter(Boolean);
    const chunks: string[] = [];
    for (let i = 0; i < tokens.length; i += MAX_CUE_WORDS) {
      chunks.push(tokens.slice(i, i + MAX_CUE_WORDS).join(' ').slice(0, 400));
    }
    const slice = Math.max(MIN_CUE_SECONDS, safeMax / Math.max(1, chunks.length));
    const cues: LocalCompositionCueV2[] = [];
    let cursor = 0;
    for (let i = 0; i < chunks.length; i++) {
      const startSeconds = Number(cursor.toFixed(3));
      const rawEnd = i === chunks.length - 1 ? safeMax : Math.min(safeMax, cursor + slice);
      const endSeconds = Number(Math.max(startSeconds + MIN_CUE_SECONDS, rawEnd).toFixed(3));
      if (endSeconds > safeMax) break;
      cues.push({ startSeconds, endSeconds, text: chunks[i], role: 'speech_caption' });
      cursor = endSeconds;
    }
    return cues;
  }

  const rawChunks: Array<{ text: string; start: number; end: number }> = [];
  let current: WordSpan[] = [];
  let currentLength = 0;

  const pushCurrent = () => {
    if (!current.length) return;
    const text = current.map((w) => w.text).join(' ').trim().slice(0, 400);
    if (text) {
      rawChunks.push({
        text,
        start: current[0].startSeconds,
        end: current[current.length - 1].endSeconds,
      });
    }
    current = [];
    currentLength = 0;
  };

  for (const word of words) {
    const projectedLen = currentLength ? currentLength + 1 + word.text.length : word.text.length;
    if (
      current.length > 0 &&
      (current.length >= MAX_CUE_WORDS || projectedLen > MAX_CUE_CHARS)
    ) {
      pushCurrent();
    }
    current.push(word);
    currentLength = current.map((w) => w.text).join(' ').length;
    if (HARD_SENTENCE_BREAK.test(word.text) && current.length >= 2) {
      pushCurrent();
    }
  }
  pushCurrent();

  const cues: LocalCompositionCueV2[] = [];
  let minStart = 0;
  for (const chunk of rawChunks) {
    const startSeconds = Number(Math.max(minStart, chunk.start).toFixed(3));
    if (startSeconds + MIN_CUE_SECONDS > safeMax) break;
    const endSeconds = Number(
      Math.min(safeMax, Math.max(startSeconds + MIN_CUE_SECONDS, chunk.end)).toFixed(3)
    );
    if (endSeconds - startSeconds < MIN_CUE_SECONDS) continue;
    cues.push({
      startSeconds,
      endSeconds,
      text: chunk.text,
      role: 'speech_caption',
    });
    minStart = endSeconds;
  }
  return cues;
}

export function buildAlignmentEvidenceV1(input: {
  evidenceId: string;
  audioMediaId: string;
  audioSha256: string;
  transcript: string;
  cues: LocalCompositionCueV2[];
  createdAt?: string;
}): ElevenLabsAlignmentEvidencePayloadV1 {
  const transcriptSha256 = sha256(input.transcript.trim());
  const cuesSha256 = localCompositionDigestV2(input.cues);
  const evidenceSha256 = localCompositionDigestV2({
    evidenceId: input.evidenceId,
    audioSha256: input.audioSha256,
    transcriptSha256,
    cuesSha256,
  });
  return {
    version: 1,
    evidenceId: input.evidenceId,
    audioMediaId: input.audioMediaId,
    audioSha256: input.audioSha256,
    transcriptSha256,
    cuesSha256,
    evidenceSha256,
    cues: input.cues,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}
