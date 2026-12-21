import { normalizeAgentChatMode, type AgentChatMode } from '@contentfactory/nestjs-libraries/chat/conductor/chat-mode';
export type { AgentChatMode } from '@contentfactory/nestjs-libraries/chat/conductor/chat-mode';
import { writingSettingsSchema, writingSettingsAnswerSchema, writingLengthOptionsSchema, type WritingSettings, type WritingLengthOption } from '@contentfactory/helpers/utils/writing-settings';
import type { UIMessage } from 'ai';
import { videoApprovalScopeV1, videoWorkspacePath, type VideoApprovalScopeV1 } from '../videos/video-ui.v1';
import { readClipProduction, readClipPilotApprovalScope, type AgentClipProduction, type AgentClipPilotApprovalScope } from './agent.clip-production.contract';

/**
 * The agent screen's contract with `POST /agent/chat` and `/agent/threads`,
 * in one file (`content-factory-next-kcxz.10`).
 *
 * The server declares the wire in
 * `libraries/nestjs-libraries/src/chat/capabilities/agent-parts.contract.ts`;
 * the frontend cannot import a backend module, so the constants below repeat
 * it under the same names, and `tests/agent-parts.mirror.guard.test.cjs`
 * holds the two files together.
 *
 * Everything the screen knows about the wire lives here: the doors, the body
 * the chat door takes, the thread shapes, and how a stored or streamed
 * message part becomes a block the screen draws. The components below this
 * file read `AgentBlock` and `AgentArtifact` only, so when the server's parts
 * change shape, this is the one file that changes with them.
 *
 * Native, and not ours (ADR-0012 «Поправка 27.09.2026»): the stream is AI SDK
 * UI v7; a tool call is `tool-<toolName>` with the capability label as its
 * `title`; an approval is the part state `approval-requested`; a question is
 * `data-tool-call-suspended`, answered with `{ runId, resumeData }`, and the
 * answer continues the same assistant message (spike 26.09, Q3).
 */

/* ---- Mirror of agent-parts.contract.ts ------------------------------------ */

export const AGENT_STREAM_VERSION = 'v7' as const;

export const CARD_KINDS = [
  'workspace',
  'channels',
  'piece',
  'avatar',
  'adaptation',
  'plan',
  'campaign',
  'channel',
  'channel-connect',
  'secret',
  'clip-preproduction',
  'heygen-consent',
  'ideas',
  'facts',
  'media',
] as const;
export type CardKind = (typeof CARD_KINDS)[number];

/** How a platform is connected from the chat (`kcxz.19`). */
export const CHANNEL_CONNECT_FLOWS = ['telegram', 'oauth'] as const;
export type ChannelConnectFlow = (typeof CHANNEL_CONNECT_FLOWS)[number];

export const PROGRESS_PART_TYPE = 'data-progress' as const;

export const CAPABILITY_REFUSAL_CODES = [
  'IDENTITY_MISSING',
  'CAPABILITY_INPUT_INVALID',
  'CAPABILITY_RESULT_UNAVAILABLE',
  'APPROVAL_MISMATCH',
  'PAID_CAP_REACHED',
  'AGENT_TASK_OPERATION_IN_FLIGHT',
  'AGENT_TASK_OPERATION_FAILED',
  'AGENT_TASK_TIME_BUDGET',
  'AGENT_TASK_TOKEN_BUDGET',
  'AGENT_TASK_COST_BUDGET',
  'AGENT_TASK_COST_UNKNOWN',
  'AGENT_TASK_UNCERTAIN',
  'AGENT_TASK_NO_PROGRESS',
  'AGENT_TASK_EMERGENCY_FUSE',
  'AGENT_TASK_STOPPED',
  'PERMISSION_DENIED',
  'YOUTUBE_DATA_RESTRICTED',
  'INPUT_NEEDS_PERSON',
  'MATERIAL_NOT_AVAILABLE',
  'MATERIAL_STALE',
  'MATERIAL_PASSAGE_NOT_FOUND',
  'AGENT_QUESTION_STALE',
  'APPROVAL_CONTENT_CHANGED',
  'PROPOSAL_CARD_OPEN',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_UNAVAILABLE',
] as const;

export const AGENT_ERROR_CODES = [
  'AGENT_FAILED',
  'AGENT_TASK_OPERATION_FAILED',
  'AI_PROVIDER_UNAVAILABLE',
  'AI_PROVIDER_PAYMENT_REQUIRED',
  'AI_ALLOWANCE_EXHAUSTED',
  'AI_PROVIDER_BUSY',
  'AI_PROVIDER_TIMEOUT',
  'AI_PROVIDER_REJECTED',
  'AGENT_PICTURE_NOT_SEEN',
  'AGENT_BLOCKED',
  'AGENT_RUN_NOT_PENDING',
  'AGENT_QUESTION_STALE',
] as const;

export const AGENT_DOOR_ERROR_CODES = [
  'AGENT_BAD_REQUEST',
  'AGENT_NOT_YOURS',
  'ai_rate_limited',
] as const;

/** The key «Решите за меня» answers a question card with. */
export const AGENT_DECIDE_FOR_PERSON_KEY = 'decideForPerson' as const;

/**
 * The key a question card's id rides under (review W2 F3): the server puts
 * it on every card it shows, and the answer sends it back as `cardId`, so an
 * answer lands only on the card it answers.
 */
export const AGENT_CARD_ID_KEY = 'cardId' as const;

/**
 * A selection card's `suspendPayload` (`kcxz.12`): rows to keep, several at
 * once. `selected` is the product's own default; the answer is
 * `{ [answerKey]: ids }` or `{ [AGENT_DECIDE_FOR_PERSON_KEY]: true }`.
 */
export type AgentSelectionQuestionPayload = {
  kind: 'selection';
  question: string;
  answerKey: string;
  options: Array<{
    id: string;
    label: string;
    selected: boolean;
    status?: string | null;
    source?: string | null;
    /** Complete proposal text; private signed continuation stays server-side. */
    preview?: { before: string; after: string; reason?: string; target?: 'title' | 'text';
    };
  }>;
  canDecideForPerson: boolean;
  fullPreview?: { title: string | null; text: string };
  cardId?: string;
};

/**
 * The adaptation interview card's `suspendPayload` (`kcxz.14`). Answer:
 * `{ answers: [{ key, text, origin }], decideKeys }` or «Решите за меня».
 */
export type AgentInterviewQuestionPayload = {
  kind: 'interview';
  question: string;
  questions: Array<{
    key: string;
    question: string;
    suggested: string | null;
    options?: string[];
    why?: string;
  }>;
  canDecideForPerson: true;
  channel: { id: string; name: string; provider: string } | null;
  cardId?: string;
};

/** Exact manual questions; accepted answers live in the native checkpoint. */
export type AgentDomainQuestionAnswer = {
  key: string;
  mode: 'choice' | 'custom' | 'confirmed' | 'delegate';
  text?: string;
  optionIds?: string[];
};

export type AgentDomainQuestionPayload = {
  kind: 'domain-questions';
  batchId: string;
  question: string;
  source: {
    kind: 'piece' | 'adaptation';
    pieceId: string;
    channelId?: string;
    revision: string;
  };
  questions: Array<{
    key: string;
    question: string;
    options?: Array<{ id: string; label: string; recommended?: boolean }>;
    ownOption?: string;
    suggested?: string | null;
    why?: string;
    selectionMode: 'single' | 'multiple';
    canDecideForPerson: true;
  }>;
  answers: AgentDomainQuestionAnswer[];
  activeKey: string;
  canDecideForPerson: true;
  cardId?: string;
};

/**
 * A consent card that names its answer key (`kcxz.14`: adapting into an
 * autopilot channel). Answer `{ [answerKey]: true | false }`; no «Решите за
 * меня».
 */
export type AgentConsentQuestionPayload = {
  kind: 'consent';
  /** What is consented to; `autopilot` — writing into an autopilot channel. */
  subject: 'autopilot';
  question: string;
  answerKey: string;
  canDecideForPerson: false;
  channel: { id: string; name: string; provider: string } | null;
  cardId?: string;
};

/**
 * The card of `media.keep` (owner decision 28.09.2026, «агент видит
 * картинки»): the browser that holds the picture it showed the agent puts it
 * into the media library when the person agrees, and answers
 * `{ kept: true, mediaId }`, `{ kept: false }` or `{ kept: false, gone: true }`
 * when the page no longer holds it. No «Решите за меня».
 */
export type AgentKeepPictureQuestionPayload = {
  kind: 'keep-picture';
  question: string;
  /** The key the browser keeps the picture under. */
  pictureKey: string;
  canDecideForPerson: false;
  cardId?: string;
};

/**
 * Where a plan card's post stands (`kcxz.15`): `reserve` goes out only once
 * confirmed, `scheduled` by itself, `draft` has no plan, `published` is out,
 * `error` was sent and did not go out (review W2 F14).
 */
export const PLAN_SLOT_STATES = ['reserve', 'scheduled', 'draft', 'published', 'error'] as const;
export type PlanSlotState = (typeof PLAN_SLOT_STATES)[number];

/**
 * A plan card's `data` (`data-plan`): `id` is the adaptation, `pieceId` its
 * piece, `at` the ISO time it stands at.
 */
export type AgentPlanCardPayload = {
  kind: 'plan';
  id: string;
  pieceId: string;
  channel?: { id: string; name: string; provider: string };
  at?: string | null;
  state: PlanSlotState;
};

/** Request header: the browser's IANA time zone, the zone of the screens. */
export const AGENT_TIMEZONE_HEADER = 'x-agent-timezone' as const;

/** Response header of `POST /agent/chat` naming the thread it wrote to. */
export const AGENT_THREAD_HEADER = 'x-agent-thread-id' as const;
/** A refused chat request never reached its native run (`1`). */
export const AGENT_NOT_STARTED_HEADER = 'x-agent-not-started' as const;

export const AGENT_THREAD_TITLE_MAX = 120;

/** What the chat door takes as an attachment, inline only (review W1 F2). */
export const AGENT_ATTACHMENT_MEDIA_TYPES = [
  'text/plain',
  'text/markdown',
  'application/json',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;
export const AGENT_TEXT_ATTACHMENT_MEDIA_TYPES = [
  'text/plain',
  'text/markdown',
  'application/json',
] as const;
export const AGENT_ATTACHMENT_MAX_FILES = 5;
export const AGENT_ATTACHMENT_MAX_BYTES = 5242880;
export const AGENT_TEXT_ATTACHMENT_MAX_BYTES = 262144;
export const AGENT_ATTACHMENTS_TOTAL_MAX_BYTES = 10485760;

/** Answers one approval request carries at most: the cards of one step. */
export const AGENT_APPROVALS_PER_REQUEST = 3;

/** The approval card's «what and where» line, at most. */
/** 700 since kcxz.45: a «Не надо» card names each of up to ten leads. */
export const AGENT_APPROVAL_SUMMARY_MAX = 700;

/**
 * Samples attached in the chat (`kcxz.18`): the composer uploads the files to
 * the avatar door itself and the message carries only this receipt; the file
 * body never reaches the chat door or the model.
 */
export const AGENT_SAMPLES_PART_TYPE = 'data-avatar-samples' as const;
export const AGENT_SAMPLES_MAX_FILES = 10;
export const AGENT_SAMPLES_MAX_REASONS = 20;
export type AgentSamplesUpload = {
  avatarId: string | null;
  files: string[];
  accepted: number;
  refused: Array<{ reason: string; count: number }>;
  telegram: Array<{ name: string; selected: number; eligible: number }>;
};

/**
 * Pictures attached in the chat (`kcxz.25`): the composer uploads them to the
 * media library itself and the message carries only this receipt — library
 * ids, names, types; the picture never reaches the chat door or the model.
 */
export const AGENT_MEDIA_PART_TYPE = 'data-media-upload' as const;
export const AGENT_MEDIA_MAX_FILES = 5;
export const AGENT_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;
export type ChatPictureType = (typeof AGENT_MEDIA_TYPES)[number];
export type LibraryUploadReceipt = {
  media: Array<{ id: string; name: string; type: ChatPictureType }>;
};

export const AGENT_VOICE_MEDIA_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
] as const;
export type AgentVoiceMediaType = (typeof AGENT_VOICE_MEDIA_TYPES)[number];
export const AGENT_VOICE_MAX_BYTES = 15728640;

export const BRAND_VOICE_SCORER_ID = 'brand-voice-and-facts' as const;
export const BRAND_VOICE_VERDICTS = [
  'pass',
  'borderline',
  'drift',
  'unconfigured',
] as const;
export type BrandVoiceVerdict = (typeof BRAND_VOICE_VERDICTS)[number];

export type BrandVoiceFactScoreSummary = {
  scorerId: string;
  score: number;
  rulesMatched: number;
  rulesTotal: number;
  factsCount: number;
  slopCount?: number;
  verdict?: 'CLOSE' | 'FAR' | 'UNKNOWN';
  reason?: string;
  voiceVerdict?: BrandVoiceVerdict;
  inCorridor?: number;
  totalMetrics?: number;
  badgeLabel?: string;
};

export const AGENT_NOTIFICATION_STATUSES = [
  'pending',
  'dispatched',
  'seen',
  'dismissed',
] as const;
export type AgentNotificationStatus =
  (typeof AGENT_NOTIFICATION_STATUSES)[number];

export type AgentNotificationItem = {
  id: string;
  threadId: string | null;
  title: string;
  message: string;
  status: AgentNotificationStatus;
  source: string;
  createdAt: string;
};

export type AgentBackgroundTaskItem = {
  taskId: string;
  threadId: string | null;
  description: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out';
  startedAt: string;
  completedAt: string | null;
  error?: string | null;
};

/* ---- Doors ----------------------------------------------------------------- */

export const AGENT_DOORS = {
  chat: '/agent/chat',
  voiceTranscribe: '/agent/voice/transcribe',
  notifications: '/agent/notifications',
  notificationRead: (id: string) =>
    `/agent/notifications/${encodeURIComponent(id)}/read`,
  notificationsReadAll: '/agent/notifications/read-all',
  threads: '/agent/threads',
  workspaceBrowser: '/agent/workspace/browser',
  thread: (id: string) => `/agent/threads/${encodeURIComponent(id)}`,
  forkThread: (id: string) => `/agent/threads/${encodeURIComponent(id)}/fork`,
  threadWorkspace: (id: string) => `/agent/threads/${encodeURIComponent(id)}/workspace`,
  threadVideoBinding: (id: string) => `/agent/threads/${encodeURIComponent(id)}/video-binding`,
  stopThread: (id: string) => `/agent/threads/${encodeURIComponent(id)}/stop`,
  observeThread: (id: string) => `/agent/threads/${encodeURIComponent(id)}/observe`,
  threadSignals: (id: string) => `/agent/threads/${encodeURIComponent(id)}/signals`,
  threadModel: (id: string) => `/agent/threads/${encodeURIComponent(id)}/model`,
  threadMode: (id: string) => `/agent/threads/${encodeURIComponent(id)}/mode`,
  threadObjective: (id: string) => `/agent/threads/${encodeURIComponent(id)}/objective`,
  threadSchedules: (id: string) => `/agent/threads/${encodeURIComponent(id)}/schedules`,
  threadSchedule: (id: string, scheduleId: string) =>
    `/agent/threads/${encodeURIComponent(id)}/schedules/${encodeURIComponent(scheduleId)}`,
  threadObservability: (id: string) => `/agent/threads/${encodeURIComponent(id)}/observability`,
} as const;

export type AgentMessage = UIMessage;

/* ---- Artifacts ------------------------------------------------------------- */

/**
 * Cards drawn in the conversation itself, never opened beside it
 * (`kcxz.19`): connecting a channel is something the person does on the card
 * — the Telegram steps or the platform's button — not a thing to look at; so
 * is typing a key into the key card (`kcxz.20`).
 */
export const INLINE_CARD_KINDS = ['channel-connect', 'secret', 'clip-preproduction', 'heygen-consent'] as const;

/** A browser-only read handle; a one-use provider URL never belongs in chat history. */
export type AgentHeygenConsentRef = { id: string; threadId: string; name: string; expiresAt: string };
export const readHeygenConsentRef = (value: unknown): AgentHeygenConsentRef | null => {
  const row = recordOf(value);
  if (row.kind !== 'heygen-consent' || Object.keys(row).some(key => !['kind', 'id', 'threadId', 'name', 'expiresAt'].includes(key)) ||
    ![row.id, row.threadId].every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id)) ||
    typeof row.name !== 'string' || !row.name.trim() || row.name.length > 500 ||
    typeof row.expiresAt !== 'string' || row.expiresAt.length > 40 || !/^\d{4}-\d\d-\d\dT/.test(row.expiresAt) || !Number.isFinite(Date.parse(row.expiresAt))) return null;
  return { id: row.id as string, threadId: row.threadId as string, name: row.name, expiresAt: row.expiresAt };
};

export type AgentClipPreproductionRef = { id: string; pieceId: string; threadId: string };
export type AgentClipPreproductionView = {
  reference: AgentClipPreproductionRef;
  sourceTitle?: string;
  revisionV2?: {version: 2; parentPilotId: string; scope: 'scenario' | 'references'; newImagePair: true};
  executionModeV2?: {version: 2; mode: 'review' | 'autopilot'; canChange: boolean};
  state: 'preparing' | 'reviewed' | 'needs_input' | 'uncertain';
  sourceCurrent: boolean; independentReviewAccepted: boolean; outputLocale: string;
  blocker?: string;
  scenario?: { firstFrameDirections: string; lastFrameDirections: string; motionDirections: string; screenText: string; spokenText: string; captions: string[]; unknownFacts: string[]; rightsConflicts: string[] };
  review?: { verdict: 'accept' | 'revise' | 'blocked'; findings: { category: 'facts' | 'rights' | 'language' | 'duration' | 'creative'; detail: string }[] };
  models: { role: 'author' | 'critic'; selected: string | null; actual: string | null; state: string }[];
  production?: AgentClipProduction;
};
export const readClipPreproductionRef = (value: unknown): AgentClipPreproductionRef | null => {
  const row = recordOf(value);
  if (![row.id, row.pieceId, row.threadId].every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id))) return null;
  return { id: row.id as string, pieceId: row.pieceId as string, threadId: row.threadId as string };
};
/** Only the current owned read is presentation authority; embedded tool summaries are not. */
export const readClipPreproduction = (value: unknown, ref: AgentClipPreproductionRef): AgentClipPreproductionView | null => {
  const row = recordOf(value);
  if (row.pilotId !== ref.id || row.pieceId !== ref.pieceId || row.threadId !== ref.threadId ||
    !['preparing', 'reviewed', 'needs_input', 'uncertain'].includes(String(row.state)) || typeof row.sourceCurrent !== 'boolean' ||
    typeof row.outputLocale !== 'string' || row.outputLocale.length > 60 || !Array.isArray(row.models) || row.models.length > 4) return null;
  try { new Intl.Locale(row.outputLocale); } catch { return null; }
  const bounded = (text: unknown, max = 5000): text is string => typeof text === 'string' && text.length <= max;
  const result: AgentClipPreproductionView = { reference: {...ref}, state: row.state as AgentClipPreproductionView['state'], sourceCurrent: row.sourceCurrent,
    independentReviewAccepted: row.independentReviewAccepted === true, outputLocale: row.outputLocale, models: [] };
  if (typeof row.sourceTitle === 'string') result.sourceTitle = row.sourceTitle.slice(0, 5000);
  if (typeof row.blocker === 'string') result.blocker = row.blocker.slice(0, 128);
  if (row.revisionV2 !== undefined) {
    const revision = recordOf(row.revisionV2);
    if (revision.version !== 2 || typeof revision.parentPilotId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(revision.parentPilotId) || !['scenario', 'references'].includes(String(revision.scope)) || revision.newImagePair !== true) return null;
    result.revisionV2 = {version: 2, parentPilotId: revision.parentPilotId, scope: revision.scope as 'scenario' | 'references', newImagePair: true};
  }
  if (row.executionModeV2 !== undefined) {
    const mode = recordOf(row.executionModeV2);
    if (mode.version !== 2 || !['review', 'autopilot'].includes(String(mode.mode)) || typeof mode.canChange !== 'boolean') return null;
    result.executionModeV2 = {version: 2, mode: mode.mode as 'review' | 'autopilot', canChange: mode.canChange};
  }
  if (row.scenario !== undefined) {
    const scenario = recordOf(row.scenario);
    if (scenario.directionsLanguage !== 'en' || scenario.outputLocale !== row.outputLocale || scenario.targetSeconds !== 5 || scenario.aspectRatio !== '9:16' ||
      ![scenario.firstFrameDirections, scenario.lastFrameDirections, scenario.motionDirections].every(text => bounded(text) && text.length > 0) ||
      !bounded(scenario.screenText, 2000) || !bounded(scenario.spokenText, 2000) || !Array.isArray(scenario.captions) || scenario.captions.length > 10 || !scenario.captions.every(text => bounded(text, 1000)) ||
      ![scenario.unknownFacts, scenario.rightsConflicts].every(values => Array.isArray(values) && values.length <= 10 && values.every(text => bounded(text)))) return null;
    result.scenario = { firstFrameDirections: scenario.firstFrameDirections as string, lastFrameDirections: scenario.lastFrameDirections as string,
      motionDirections: scenario.motionDirections as string, screenText: scenario.screenText, spokenText: scenario.spokenText, captions: scenario.captions as string[],
      unknownFacts: scenario.unknownFacts as string[], rightsConflicts: scenario.rightsConflicts as string[] };
  }
  if (row.review !== undefined) {
    const review = recordOf(row.review);
    if (!['accept', 'revise', 'blocked'].includes(String(review.verdict)) || !Array.isArray(review.findings) || review.findings.length > 20) return null;
    const findings: NonNullable<AgentClipPreproductionView['review']>['findings'] = [];
    for (const value of review.findings) {
      const finding = recordOf(value);
      if (!['facts', 'rights', 'language', 'duration', 'creative'].includes(String(finding.category)) || !bounded(finding.detail)) return null;
      findings.push({ category: finding.category as typeof findings[number]['category'], detail: finding.detail });
    }
    result.review = { verdict: review.verdict as NonNullable<AgentClipPreproductionView['review']>['verdict'], findings };
  }
  for (const value of row.models) {
    const model = recordOf(value);
    if (!['author', 'critic'].includes(String(model.role))) return null;
    const modelName = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(value) ? value : null;
    result.models.push({ role: model.role as 'author' | 'critic', selected: modelName(model.selected), actual: modelName(model.actual), state: String(model.state) });
  }
  if (row.production !== undefined) {
    const production = readClipProduction(row.production, ref.id, result.outputLocale);
    if (!production) return null;
    result.production = production;
  }
  return result;
};

export type AgentArtifactKind = Exclude<CardKind, (typeof INLINE_CARD_KINDS)[number]>;

const ARTIFACT_KINDS: readonly string[] = CARD_KINDS.filter(
  (kind) => !(INLINE_CARD_KINDS as readonly string[]).includes(kind)
);

export const isArtifactKind = (value: unknown): value is AgentArtifactKind =>
  typeof value === 'string' && ARTIFACT_KINDS.includes(value);

/** The product object a turn produced, by id, with what its part carried. */
export type AgentArtifact = {
  kind: AgentArtifactKind;
  id: string;
  title: string | null;
  code: string | null;
  data: Readonly<Record<string, unknown>>;
};

export type AgentWorkContextV1 = {
  clipPilotId?: string;
  version: 'assistant-work-context/v1';
  kind: 'workspace' | 'piece' | 'avatar' | 'channel' | 'adaptation' | 'plan' | 'campaign' | 'calendar' | 'ideas' | 'facts' | 'media';
  id?: string;
  pieceId?: string;
  channelId?: string;
  adaptationId?: string;
  videoJobId?: string;
  videoDraftId?: string;
  from?: string;
  to?: string;
  revision?: string;
};

export type AgentArtifactRef = {
  kind: AgentArtifactKind;
  id: string;
  pieceId?: string;
  channelId?: string;
  adaptationId?: string;
  videoDraftId?: string;
  videoJobId?: string;
  videoPersonalConnectionId?: string;
  clipPilotId?: string;
};

export type AgentWritingSelection = { channelId?: string; avatarId?: string };

export type AgentWorkspaceV1 = {
  writingSelection?: AgentWritingSelection;
  version: 'assistant-workspace/v1';
  workContext: AgentWorkContextV1 | null;
  artifacts: AgentArtifactRef[];
  activeArtifact: AgentArtifactRef | null;
};

const WORK_CONTEXT_KINDS: readonly string[] = ['workspace', 'piece', 'avatar', 'channel', 'adaptation', 'plan', 'campaign', 'calendar', 'ideas', 'facts', 'media'];
const WORK_ID = /^[A-Za-z0-9_-]{1,128}$/;

export const readAgentWorkContext = (value: unknown): AgentWorkContextV1 | null => {
  const row = recordOf(value);
  if (row.version !== 'assistant-work-context/v1' || typeof row.kind !== 'string' || !WORK_CONTEXT_KINDS.includes(row.kind)) return null;
  const result: AgentWorkContextV1 = { version: 'assistant-work-context/v1', kind: row.kind as AgentWorkContextV1['kind'] };
  for (const key of ['id', 'pieceId', 'channelId', 'adaptationId', 'videoDraftId', 'videoJobId', 'clipPilotId'] as const) {
    if (row[key] !== undefined) {
      if (typeof row[key] !== 'string' || !WORK_ID.test(row[key] as string)) return null;
      result[key] = row[key] as string;
    }
  }
  for (const key of ['from', 'to', 'revision'] as const) {
    if (row[key] !== undefined) {
      if (typeof row[key] !== 'string' || (row[key] as string).length > 128) return null;
      result[key] = row[key] as string;
    }
  }
  if ((result.videoDraftId || result.videoJobId) && (result.kind !== 'media' || result.id && result.id !== 'library')) return null;
  if (result.clipPilotId && (result.kind !== 'piece' || !(result.id || result.pieceId))) return null;
  return result;
};

export const readAgentWritingSelection = (value: unknown): AgentWritingSelection | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = recordOf(value);
  if (Object.keys(row).some(key => !['channelId', 'avatarId'].includes(key))) return undefined;
  const selection: AgentWritingSelection = {};
  for (const key of ['channelId', 'avatarId'] as const) {
    if (row[key] === undefined) continue;
    if (typeof row[key] !== 'string' || !WORK_ID.test(row[key] as string)) return undefined;
    selection[key] = row[key] as string;
  }
  return selection;
};

const readArtifactRef = (value: unknown): AgentArtifactRef | null => {
  const row = recordOf(value);
  if (!isArtifactKind(row.kind) || typeof row.id !== 'string' || !WORK_ID.test(row.id)) return null;
  const ref: AgentArtifactRef = { kind: row.kind, id: row.id };
  for (const key of ['pieceId', 'channelId', 'adaptationId', 'videoDraftId', 'videoJobId', 'videoPersonalConnectionId', 'clipPilotId'] as const) {
    if (row[key] !== undefined) {
      if (typeof row[key] !== 'string' || !WORK_ID.test(row[key] as string)) return null;
      ref[key] = row[key] as string;
    }
  }
  if ((ref.kind === 'adaptation' || ref.kind === 'plan') && !ref.pieceId) return null;
  if (ref.clipPilotId && ref.kind !== 'piece') return null;
  return ref;
};

export const readAgentWorkspace = (value: unknown): AgentWorkspaceV1 | null => {
  const row = recordOf(value);
  if (row.version !== 'assistant-workspace/v1') return null;
  const artifacts = (Array.isArray(row.artifacts) ? row.artifacts : []).slice(-24).map(readArtifactRef).filter((ref): ref is AgentArtifactRef => !!ref);
  const active = readArtifactRef(row.activeArtifact);
  return {
    version: 'assistant-workspace/v1',
    workContext: readAgentWorkContext(row.workContext),
    ...(readAgentWritingSelection(row.writingSelection) !== undefined ? { writingSelection: readAgentWritingSelection(row.writingSelection) } : {}),
    artifacts,
    activeArtifact: active && artifacts.some((ref) => ref.kind === active.kind && ref.id === active.id && ref.pieceId === active.pieceId && ref.videoJobId === active.videoJobId && ref.videoDraftId === active.videoDraftId && ref.clipPilotId === active.clipPilotId) ? active : null,
  };
};

export const refToArtifact = (ref: AgentArtifactRef): AgentArtifact => ({ kind: ref.kind, id: ref.id, title: null, code: null, data: { ...ref } });

export const artifactRefOf = (artifact: AgentArtifact): AgentArtifactRef => ({
  kind: artifact.kind,
  id: artifact.id,
  ...(typeof artifact.data.pieceId === 'string' ? { pieceId: artifact.data.pieceId } : {}),
  ...(artifactChannelId(artifact) ? { channelId: artifactChannelId(artifact) as string } : {}),
  ...(['adaptation', 'plan'].includes(artifact.kind) ? { adaptationId: artifact.id } : {}),
  ...(artifact.kind === 'media' && typeof artifact.data.videoDraftId === 'string' ? { videoDraftId: artifact.data.videoDraftId } : {}),
  ...(artifact.kind === 'media' && typeof artifact.data.videoJobId === 'string' ? { videoJobId: artifact.data.videoJobId } : {}),
  ...(artifact.kind === 'media' && typeof artifact.data.videoPersonalConnectionId === 'string' ? { videoPersonalConnectionId: artifact.data.videoPersonalConnectionId } : {}),
  ...(artifact.kind === 'piece' && typeof artifact.data.clipPilotId === 'string' ? {clipPilotId: artifact.data.clipPilotId} : {}),
});

/** The selected video keeps its identity when it becomes a server-read context. */
export const artifactContextOf = (artifact: AgentArtifact): AgentWorkContextV1 => {
  const ref = artifactRefOf(artifact);
  const video = ref.kind === 'media' && !!(ref.videoDraftId || ref.videoJobId);
  const section = ['workspace', 'channels', 'ideas', 'facts', 'media'].includes(ref.kind) && !video;
  return {version: 'assistant-work-context/v1', kind: ref.kind === 'channels' ? 'workspace' : ref.kind,
    ...(!section ? {id: ref.id} : {}), ...(ref.pieceId ? {pieceId: ref.pieceId} : {}),
    ...(ref.channelId ? {channelId: ref.channelId} : {}), ...(ref.adaptationId ? {adaptationId: ref.adaptationId} : {}),
    ...(ref.videoDraftId ? {videoDraftId: ref.videoDraftId} : {}), ...(ref.videoJobId ? {videoJobId: ref.videoJobId} : {}), ...(ref.clipPilotId ? {clipPilotId: ref.clipPilotId} : {})};
};

/**
 * The channel an adaptation card is about: `channel.id` of the card
 * (`kcxz.14`), or `channelId` as it was first drawn. `null` when the card
 * does not say (an edit or a check names only the adaptation).
 */
export const artifactChannelId = (artifact: {
  data?: Readonly<Record<string, unknown>>;
}): string | null =>
  stringOf(recordOf(artifact.data?.channel).id) ??
  stringOf(artifact.data?.channelId) ??
  null;

/** Where «Открыть на экране» leads for each kind. */
export const artifactHref = (artifact: {
  kind: AgentArtifactKind;
  id: string;
  data?: Readonly<Record<string, unknown>>;
}): string => {
  const id = encodeURIComponent(artifact.id);
  switch (artifact.kind) {
    case 'campaign':
      return `/campaigns/${id}`;
    case 'piece':
      return `/content/pieces/${id}`;
    case 'adaptation':
    case 'plan': {
      const pieceId = stringOf(artifact.data?.pieceId);
      const channelId = artifactChannelId(artifact);
      // A plan slot opens the channel tab at its time (`pieceSlotPath`).
      const when = artifact.kind === 'plan' ? stringOf(artifact.data?.at) : null;
      if (!pieceId) return artifact.kind === 'plan' ? '/launches' : '/content?tab=materials';
      const query = [
        ...(channelId ? [`tab=${encodeURIComponent(channelId)}`] : []),
        ...(channelId && when ? [`when=${encodeURIComponent(when)}`] : []),
      ].join('&');
      return `/content/pieces/${encodeURIComponent(pieceId)}${query ? `?${query}` : ''}`;
    }
    case 'avatar':
      return `/content/avatars/${id}`;
    case 'channel':
      return `/channels/${id}`;
    case 'channels':
      return '/channels';
    case 'ideas':
      return '/content?tab=leads';
    case 'facts':
      return '/content?tab=provenance';
    case 'media': {
      const jobId = stringOf(artifact.data?.videoJobId);
      const draftId = stringOf(artifact.data?.videoDraftId);
      return jobId || draftId ? videoWorkspacePath({ jobId: jobId ?? undefined, draftId: draftId ?? undefined, pieceId: stringOf(artifact.data?.pieceId) ?? undefined }) : '/media';
    }
    case 'workspace':
    default:
      return '/onboarding';
  }
};

const artifactOf = (kind: unknown, data: unknown): AgentArtifact | null => {
  if (!isArtifactKind(kind)) return null;
  const record = recordOf(data);
  const id = stringOf(record.id);
  if (!id) return null;
  return {
    kind,
    id,
    title: stringOf(record.title) ?? stringOf(record.name),
    code: stringOf(record.code),
    data: record,
  };
};

/**
 * A `channel-connect` card (`kcxz.19`): which platform, how it connects, and
 * the channels of that platform that were already there, so the card can
 * name the one that arrived. No word, nonce or token rides here.
 */
export type AgentChannelConnect = {
  provider: string;
  name: string;
  flow: ChannelConnectFlow;
  known: readonly string[];
  /** When the card was made (ISO); `null` on a card from before the window. */
  since: string | null;
};

const readChannelConnect = (data: unknown): AgentChannelConnect | null => {
  const record = recordOf(data);
  const provider = stringOf(record.provider) ?? stringOf(record.id);
  const flow = record.flow === 'telegram' || record.flow === 'oauth' ? record.flow : null;
  if (!provider || !flow) return null;
  return {
    provider,
    name: stringOf(record.name) ?? provider,
    flow,
    known: Array.isArray(record.known)
      ? record.known.filter((id): id is string => typeof id === 'string')
      : [],
    since: stringOf(record.since),
  };
};

/**
 * How long after the card a new channel is still its own (review W3-19
 * P3-3): long enough for a person who steps away mid-connection, short
 * enough that a card left in the history does not claim a channel connected
 * another day. After it the card offers the connection again.
 */
export const CONNECT_WINDOW_MS = 6 * 60 * 60 * 1000;
/** Server clocks may differ a little between the card and the channel row. */
const CONNECT_SKEW_MS = 60 * 1000;

/** A row of `GET /integrations/list`, as the connect card reads it. */
export type ConnectListRow = {
  id: string;
  name: string;
  identifier: string;
  inBetweenSteps?: boolean;
  refreshNeeded?: boolean;
  createdAt?: string | null;
};

const connectSince = (connect: AgentChannelConnect) => {
  const since = connect.since ? Date.parse(connect.since) : Number.NaN;
  return Number.isFinite(since) ? since : null;
};

/** Whether the card may still credit a channel (its window is open). */
export const connectWindowOpen = (connect: AgentChannelConnect, now: number) => {
  const since = connectSince(connect);
  return since !== null && now <= since + CONNECT_WINDOW_MS;
};

/**
 * The channel this card connected, or `null` (review W3-19 P3-3): the same
 * platform, not there when the card was made, created after the card and
 * within its window, and finished — a two-step connection left at the page
 * choice (`inBetweenSteps`) or a channel that already needs reconnecting is
 * not a connected channel. A card without `since` credits nothing. Another
 * member connecting the same platform inside the window is still credited:
 * nothing in the list tells the two apart.
 */
export const arrivedChannelOf = (
  connect: AgentChannelConnect,
  rows: readonly ConnectListRow[]
): ConnectListRow | null => {
  const since = connectSince(connect);
  if (since === null) return null;
  return (
    rows.find((row) => {
      if (row.identifier !== connect.provider || connect.known.includes(row.id)) return false;
      if (row.inBetweenSteps || row.refreshNeeded) return false;
      const created = row.createdAt ? Date.parse(row.createdAt) : Number.NaN;
      return (
        Number.isFinite(created) &&
        created >= since - CONNECT_SKEW_MS &&
        created <= since + CONNECT_WINDOW_MS
      );
    }) ?? null
  );
};

/**
 * What the platform's return said, from the chat's own address (review
 * W3-19 P3-4). The callback page (`continue.integration.tsx`,
 * `navigateOrShow`) sends a failure to the return address the door answered
 * with, as `?precondition=true` (412: the account was connected to another
 * workspace, and a trial cannot take it) or `?msg=<text>` (406); a success
 * carries `added=<platform>` beside its own `msg`. Today the door names the
 * return address only on success, so a 412 lands on «Каналы» with its own
 * dialog and other failures stay on the callback page; this reading keeps
 * the chat honest if a failure does come back here.
 */
export type ConnectReturn =
  | { kind: 'precondition' }
  | { kind: 'failed'; message: string };

export const connectReturnOf = (search: string): ConnectReturn | null => {
  const params = new URLSearchParams(search);
  if (params.get('added')) return null;
  if (params.get('precondition')) return { kind: 'precondition' };
  const message = (params.get('msg') ?? '').trim();
  return message ? { kind: 'failed', message: message.slice(0, 200) } : null;
};

/* ---- Threads --------------------------------------------------------------- */

export type AgentThreadSummary = {
  chatMode?: AgentChatMode;
  id: string;
  title: string | null;
  updatedAt: string | null;
  forkedFromThreadId?: string | null;
  forkedFromMessageId?: string | null;
};

const readThread = (row: unknown): AgentThreadSummary | null => {
  const record = recordOf(row);
  const id = stringOf(record.id);
  if (!id) return null;
  const forkedFromThreadId = stringOf(record.forkedFromThreadId);
  const forkedFromMessageId = stringOf(record.forkedFromMessageId);
  return {
    id,
    title: stringOf(record.title),
    ...(normalizeAgentChatMode(record.chatMode) ? { chatMode: normalizeAgentChatMode(record.chatMode) } : {}),
    updatedAt: stringOf(record.updatedAt) ?? stringOf(record.createdAt),
    ...(forkedFromThreadId ? { forkedFromThreadId } : {}),
    ...(forkedFromMessageId ? { forkedFromMessageId } : {}),
  };
};

export const readVoiceScoreSummary = (
  value: unknown
): BrandVoiceFactScoreSummary | null => {
  const row = recordOf(value);
  if (row.scorerId !== BRAND_VOICE_SCORER_ID) return null;
  const verdict = row.voiceVerdict;
  if (
    verdict !== 'pass' &&
    verdict !== 'borderline' &&
    verdict !== 'drift' &&
    verdict !== 'unconfigured'
  ) {
    return null;
  }
  const badgeLabel = stringOf(row.badgeLabel);
  if (!badgeLabel) return null;
  const inCorridor = typeof row.inCorridor === 'number' ? row.inCorridor : 0;
  const totalMetrics = typeof row.totalMetrics === 'number' ? row.totalMetrics : 0;
  return {
    scorerId: BRAND_VOICE_SCORER_ID,
    score: typeof row.score === 'number' && Number.isFinite(row.score) ? row.score : 0,
    rulesMatched: typeof row.rulesMatched === 'number' ? row.rulesMatched : inCorridor,
    rulesTotal: typeof row.rulesTotal === 'number' ? row.rulesTotal : totalMetrics,
    voiceVerdict: verdict,
    inCorridor,
    totalMetrics,
    factsCount: typeof row.factsCount === 'number' ? row.factsCount : 0,
    slopCount: typeof row.slopCount === 'number' ? row.slopCount : 0,
    badgeLabel,
  };
};

export type AgentNotificationFeed = {
  notifications: AgentNotificationItem[];
  backgroundTasks: AgentBackgroundTaskItem[];
  unreadCount: number;
};

export const readAgentNotifications = (
  body: unknown
): AgentNotificationFeed => {
  const record = recordOf(body);
  const rawNotifications = Array.isArray(record.notifications)
    ? record.notifications
    : [];
  const notifications: AgentNotificationItem[] = [];
  for (const item of rawNotifications) {
    const row = recordOf(item);
    const id = stringOf(row.id);
    const title = stringOf(row.title);
    const message = typeof row.message === 'string' ? row.message : '';
    const status = row.status;
    if (
      !id ||
      !title ||
      (status !== 'pending' &&
        status !== 'dispatched' &&
        status !== 'seen' &&
        status !== 'dismissed')
    ) {
      continue;
    }
    notifications.push({
      id,
      threadId: stringOf(row.threadId),
      title,
      message,
      status,
      source: stringOf(row.source) ?? 'agent',
      createdAt: stringOf(row.createdAt) ?? '',
    });
  }
  const rawTasks = Array.isArray(record.backgroundTasks)
    ? record.backgroundTasks
    : [];
  const backgroundTasks: AgentBackgroundTaskItem[] = [];
  for (const item of rawTasks) {
    const row = recordOf(item);
    const taskId = stringOf(row.taskId);
    const description = stringOf(row.description);
    const status = row.status;
    if (
      !taskId ||
      !description ||
      (status !== 'running' &&
        status !== 'completed' &&
        status !== 'failed' &&
        status !== 'cancelled' &&
        status !== 'timed_out')
    ) {
      continue;
    }
    backgroundTasks.push({
      taskId,
      threadId: stringOf(row.threadId),
      description,
      status,
      startedAt: stringOf(row.startedAt) ?? '',
      completedAt: stringOf(row.completedAt),
      ...(stringOf(row.error) ? { error: stringOf(row.error) } : {}),
    });
  }
  const unreadCount =
    typeof record.unreadCount === 'number' &&
    Number.isFinite(record.unreadCount)
      ? Math.max(0, Math.trunc(record.unreadCount))
      : notifications.filter(
          (n) => n.status === 'pending' || n.status === 'dispatched'
        ).length +
        backgroundTasks.filter((t) => t.status === 'running').length;
  return { notifications, backgroundTasks, unreadCount };
};

/** `GET /agent/threads` → `{ threads }`, newest first. */
export const readThreadList = (body: unknown): AgentThreadSummary[] => {
  const list = recordOf(body).threads;
  return Array.isArray(list)
    ? list
        .map(readThread)
        .filter((row): row is AgentThreadSummary => row !== null)
    : [];
};

/** Optional on old servers; each page remains bounded by native memory. */
export type AgentPagination = {
  page: number;
  perPage: number;
  total: number;
  hasMore: boolean;
};
export const readPagination = (body: unknown): AgentPagination | undefined => {
  const value = recordOf(recordOf(body).pagination);
  if (!Number.isSafeInteger(value.page) || !Number.isSafeInteger(value.perPage) || !Number.isSafeInteger(value.total) || typeof value.hasMore !== 'boolean') return undefined;
  return { page: value.page as number, perPage: value.perPage as number, total: value.total as number, hasMore: value.hasMore };
};

/**
 * An approval or a question still waiting, read from storage after a reload
 * (`AgentPendingRunV1`), so the card is redrawn and answered by `runId`.
 */
export type AgentPendingRun = {
  runId: string;
  toolCallId: string | null;
  toolName: string | null;
  kind: 'approval' | 'question';
  suspendPayload: unknown;
  /** Approval only: what and where, the server's words from the stored call. */
  summary: string | null;
};

const readPending = (row: unknown): AgentPendingRun | null => {
  const record = recordOf(row);
  const runId = stringOf(record.runId);
  if (!runId) return null;
  if (record.kind !== 'approval' && record.kind !== 'question') return null;
  return {
    runId,
    toolCallId: stringOf(record.toolCallId),
    toolName: stringOf(record.toolName),
    kind: record.kind,
    suspendPayload: record.suspendPayload ?? null,
    summary: stringOf(record.summary),
  };
};

export type AgentThreadExecution = {
  requestId: string | null;
  runId?: string;
  state: 'running' | 'settled' | 'unknown';
  outcome?: 'completed' | 'failed' | 'interrupted';
  errorCode?: string;
};
export type AgentSignalReceipt = {
  id: string;
  text: string;
  kind: string;
  durability: 'native' | 'process';
  state?: 'unknown';
};

const readExecution = (body: unknown): AgentThreadExecution => {
  const record = recordOf(body);
  const requestId = stringOf(record.requestId);
  const runId = stringOf(record.runId);
  if (requestId && record.state === 'running') return { requestId, state: 'running', ...(runId ? { runId } : {}) };
  // The expiring execution receipt may be gone while the native run still
  // owns a saved question. Preserve its identity for pending-gate recovery.
  if (requestId && record.state === 'unknown' && runId) return { requestId, state: 'unknown', runId };
  if (requestId && record.state === 'settled' && ['completed', 'failed', 'interrupted'].includes(String(record.outcome))) {
    return { requestId, state: 'settled', outcome: record.outcome as AgentThreadExecution['outcome'],
      ...(errorCodeOf(record.errorCode) ? { errorCode: errorCodeOf(record.errorCode)! } : {}) };
  }
  return { requestId, state: 'unknown' };
};

export type AgentThreadHistory = {
  thread: AgentThreadSummary | null;
  messages: AgentMessage[];
  pending: AgentPendingRun[];
  workspace?: AgentWorkspaceV1 | null;
  execution?: AgentThreadExecution;
  signalReceipts?: AgentSignalReceipt[];
  pagination?: AgentPagination;
};

/**
 * `GET /agent/threads/:id` → `{ thread, messages, pending }`. The messages are
 * AI SDK UI v7 messages. A pending approval whose stored tool part lost its
 * approval state is put back into `approval-requested`, with the approval id
 * Mastra gives it (`<runId>::<toolCallId>`) and the server's «what and where»
 * as its `requestReason`, so «Да» and «Нет» answer it the native way. A
 * stored `approval-requested` part that no longer waits (answered in another
 * tab, finished) is drawn as closed, without buttons (review W1 F6).
 */
export const readThreadHistory = (body: unknown): AgentThreadHistory => {
  const record = recordOf(body);
  const pending = Array.isArray(record.pending)
    ? record.pending
        .map(readPending)
        .filter((run): run is AgentPendingRun => run !== null)
    : [];
  const approvals = new Map(
    pending
      .filter((run) => run.kind === 'approval' && run.toolCallId)
      .map((run) => [run.toolCallId as string, run])
  );
  const messages = (Array.isArray(record.messages) ? record.messages : [])
    .filter(isUiMessage)
    .map((message) => reopenApprovals(message, approvals));
  const signalReceipts = (Array.isArray(record.signalReceipts) ? record.signalReceipts : []).flatMap((value) => {
    const receipt = recordOf(value);
    return typeof receipt.id === 'string' && typeof receipt.text === 'string' && typeof receipt.kind === 'string' &&
      (receipt.durability === 'native' || receipt.durability === 'process')
      ? [{ id: receipt.id, text: receipt.text, kind: receipt.kind, durability: receipt.durability, ...(receipt.state === 'unknown' ? { state: 'unknown' } : {}) } as AgentSignalReceipt] : [];
  });
  return { thread: readThread(record.thread), messages, pending, signalReceipts, pagination: readPagination(body), ...(record.workspace !== undefined ? { workspace: readAgentWorkspace(record.workspace) } : {}), ...(record.execution !== undefined ? { execution: readExecution(record.execution) } : {}) };
};

const reopenApprovals = (
  message: AgentMessage,
  approvals: ReadonlyMap<string, AgentPendingRun>
): AgentMessage => {
  let changed = false;
  const parts = (message.parts as unknown as Part[]).map((part) => {
    const toolCallId = stringOf(part.toolCallId);
    const run = toolCallId ? approvals.get(toolCallId) : undefined;
    if (!toolNameOfPart(part)) return part;
    if (!run) {
      if (part.state !== 'approval-requested') return part;
      changed = true;
      return { ...part, approval: { ...recordOf(part.approval), closed: true } };
    }
    if (part.state !== 'input-available' && part.state !== 'approval-requested') {
      return part;
    }
    changed = true;
    return {
      ...part,
      state: 'approval-requested',
      approval: {
        ...recordOf(part.approval),
        id: `${run.runId}::${toolCallId}`,
        ...(run.summary ? { requestReason: run.summary } : {}),
      },
    };
  });
  return changed
    ? ({ ...message, parts } as unknown as AgentMessage)
    : message;
};

const isUiMessage = (value: unknown): value is AgentMessage => {
  const record = recordOf(value);
  return (
    typeof record.id === 'string' &&
    (record.role === 'user' || record.role === 'assistant') &&
    Array.isArray(record.parts)
  );
};

/* ---- The chat door's body --------------------------------------------------- */

/**
 * An answer to a question: the one other thing the body carries. The question
 * is named by its call, so the server never has to guess it (review W1 F7).
 */
export type AgentResume = {
  runId: string;
  toolCallId: string | null;
  /** The card answered (`AGENT_CARD_ID_KEY`); the door refuses any other. */
  cardId: string | null;
  resumeData: Record<string, unknown>;
};

/** An assistant message carrying an answer on one of its approval cards. */
const answersApproval = (message: AgentMessage | undefined) =>
  message?.role === 'assistant' &&
  (message.parts as unknown as Part[]).some(
    (part) => toolNameOfPart(part) !== null && part.state === 'approval-responded'
  );

/**
 * `AgentChatRequestV1`. The server reads only these keys and only the last
 * message: a new user message, or the assistant message whose tool part is
 * `approval-responded`; a resume sends `runId` + `resumeData` and no message.
 * No `threadId` opens a new thread, named back in `AGENT_THREAD_HEADER`.
 *
 * An approval card further up the conversation (`kcxz.32`, N1): the AI SDK
 * sends the request for the message the card is in (`messageId`, set by
 * `addToolApprovalResponse` → `sendMessage()`), with every message of the
 * chat. That message, not the chat's last one, is the one sent.
 */
export const buildChatBody = ({
  threadId,
  messages,
  messageId,
  resume,
  workContext,
  writingSelection,
  chatMode,
  continueFromRequestId,
}: {
  threadId: string | null;
  messages: readonly AgentMessage[];
  /** The message the SDK's request is for, when it names one. */
  messageId?: string | null;
  resume?: AgentResume | null;
  workContext?: AgentWorkContextV1 | null;
  writingSelection?: AgentWritingSelection;
  chatMode?: AgentChatMode;
  continueFromRequestId?: string;
}) => {
  const thread = { ...(threadId ? { threadId } : {}), ...(workContext !== undefined ? { workContext } : {}), ...(writingSelection !== undefined ? { writingSelection } : {}) };
  if (resume) {
    return {
      ...thread,
      messages: [] as AgentMessage[],
      runId: resume.runId,
      ...(resume.toolCallId ? { toolCallId: resume.toolCallId } : {}),
      ...(resume.cardId ? { cardId: resume.cardId } : {}),
      resumeData: resume.resumeData,
    };
  }
  const named = messageId
    ? messages.find((message) => message.id === messageId)
    : undefined;
  const last = answersApproval(named) ? named : messages[messages.length - 1];
  return { ...thread, ...(chatMode && last?.role === 'user' ? { chatMode } : {}),
    ...(continueFromRequestId && last?.role === 'user' ? { continueFromRequestId } : {}), messages: last ? [last] : [] };
};

/**
 * A question card answered further up the conversation (`kcxz.32`, D2): the
 * AI SDK continues the chat's last assistant message with the answer's
 * stream, but the call it continues lives in an earlier message, so the chat
 * core met an output for a call it did not know and the screen said «Не
 * получилось» after the answer had gone through (live recheck 27.09, s10).
 * The call is announced first in the message that takes the stream — the
 * part it continues, by its id, name, input and label — and its result shows
 * where the person is. `null` when the last message already has the call.
 */
export const continuedCallChunk = (
  messages: readonly AgentMessage[],
  resume: AgentResume | null
): Record<string, unknown> | null => {
  const toolCallId = resume?.toolCallId;
  if (!toolCallId) return null;
  const last = messages[messages.length - 1];
  const has = (message: AgentMessage | undefined) =>
    (message?.parts as unknown as Part[] | undefined)?.find(
      (part) => toolNameOfPart(part) !== null && part.toolCallId === toolCallId
    );
  if (last?.role === 'assistant' && has(last)) return null;
  const origin = [...messages].reverse().map(has).find(Boolean);
  const toolName = origin ? toolNameOfPart(origin) : null;
  if (!origin || !toolName) return null;
  const title = stringOf(origin.title);
  return {
    type: 'tool-input-available',
    toolCallId,
    toolName,
    input: origin.input ?? {},
    ...(title ? { title } : {}),
  };
};

/** Read back the resume the screen put into `sendMessage(…, { body })`. */
export const readResumeOption = (body: unknown): AgentResume | null => {
  const resume = recordOf(recordOf(body).resume);
  const runId = stringOf(resume.runId);
  return runId
    ? {
        runId,
        toolCallId: stringOf(resume.toolCallId),
        cardId: stringOf(resume.cardId),
        resumeData: recordOf(resume.resumeData),
      }
    : null;
};

/** A door refusal before any stream: `{ code }` in the body, or the status. */
export const readDoorError = (message: string | undefined): string | null => {
  if (!message) return null;
  try {
    return stringOf(recordOf(JSON.parse(message)).code);
  } catch {
    const code = /"code"\s*:\s*"([A-Za-z_]+)"/.exec(message)?.[1];
    return code ?? null;
  }
};

/* ---- Attachments ------------------------------------------------------------ */

/**
 * What the composer takes: samples of the person's texts, a Telegram export
 * (`result.json`), pictures — exactly what the chat door accepts, inline, so a
 * file the server would refuse is refused here with words (review W1 F2).
 */
const ATTACHMENT_EXTENSIONS: Readonly<Record<string, AttachmentMediaType>> = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

type AttachmentMediaType = (typeof AGENT_ATTACHMENT_MEDIA_TYPES)[number];

export const ATTACHMENT_ACCEPT = [
  ...AGENT_ATTACHMENT_MEDIA_TYPES,
  ...Object.keys(ATTACHMENT_EXTENSIONS).map((extension) => `.${extension}`),
].join(',');

/**
 * The media type the door will read the file as, or `null` when it takes no
 * such file. Browsers leave `type` empty for `.md` and some `.json`, and name
 * Markdown `text/x-markdown`; the extension decides then.
 */
export const attachmentMediaType = (file: {
  name: string;
  type: string;
}): AttachmentMediaType | null => {
  const declared = file.type.trim().toLowerCase();
  if ((AGENT_ATTACHMENT_MEDIA_TYPES as readonly string[]).includes(declared)) {
    return declared as AttachmentMediaType;
  }
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  const byName = extension ? ATTACHMENT_EXTENSIONS[extension] : undefined;
  if (!byName) return null;
  // A declared type that contradicts the name (a picture named .txt) is not
  // guessed around.
  const family = byName.startsWith('image/') ? 'image/' : 'text-or-json';
  if (declared && declared !== 'application/octet-stream' && declared !== 'text/x-markdown') {
    const declaredFamily = declared.startsWith('image/') ? 'image/' : 'text-or-json';
    if (declaredFamily !== family) return null;
  }
  return byName;
};

/** The size limit of one file of this type, decoded. */
export const attachmentLimit = (mediaType: AttachmentMediaType) =>
  (AGENT_TEXT_ATTACHMENT_MEDIA_TYPES as readonly string[]).includes(mediaType)
    ? AGENT_TEXT_ATTACHMENT_MAX_BYTES
    : AGENT_ATTACHMENT_MAX_BYTES;

/** One line of a person's message that is a file, not words. */
export type AttachedLine = {
  name: string;
  mediaType: string;
  /** Sample files already added to an avatar (`kcxz.18`). */
  samples?: { accepted: number };
  /** Pictures already in the media library (`kcxz.25`). */
  media?: { count: number };
  /** A picture shown to the AI in its message, saved nowhere (28.09). */
  viewed?: boolean;
};

/**
 * An attached text file as the server hands it to the model: its words inside
 * the untrusted-data wrapper. Read back so a reloaded thread shows the file,
 * not the wrapper.
 */
export const readAttachedText = (
  text: string
): AttachedLine | null => {
  if (!text.startsWith('{"untrustedData"')) return null;
  try {
    const wrapper = recordOf(recordOf(JSON.parse(text)).untrustedData);
    const sources = Array.isArray(wrapper.sources) ? wrapper.sources : [];
    if (!sources.includes('uploaded-file')) return null;
    const value = recordOf(wrapper.value);
    // A samples receipt (`kcxz.18`): files the composer already added to an
    // avatar, never their text.
    // A pictures receipt (`kcxz.25`): pictures the composer already put into
    // the media library, never the pictures.
    const pictures = recordOf(value.mediaUpload);
    if (Array.isArray(pictures.media)) {
      return {
        name: stringOf(value.attachment) ?? '',
        mediaType: '',
        media: { count: pictures.media.length },
      };
    }
    const upload = recordOf(value.samplesUpload);
    if (Object.keys(upload).length) {
      return {
        name: stringOf(value.attachment) ?? '',
        mediaType: '',
        samples: { accepted: numberOf(upload.accepted) },
      };
    }
    const mediaType = stringOf(value.mediaType) ?? 'text/plain';
    // A picture shown to the AI (owner decision 28.09.2026): its line.
    if (stringOf(value.viewedPicture)) {
      return { name: stringOf(value.attachment) ?? mediaType, mediaType, viewed: true };
    }
    return { name: stringOf(value.attachment) ?? mediaType, mediaType };
  } catch {
    return null;
  }
};

/** A receipt as the composer put it into a live message (`AGENT_SAMPLES_PART_TYPE`). */
export const readSamplesPart = (part: {
  type: string;
  data?: unknown;
}): { name: string; samples: { accepted: number } } | null => {
  if (part.type !== AGENT_SAMPLES_PART_TYPE) return null;
  const data = recordOf(part.data);
  const files = Array.isArray(data.files)
    ? data.files.filter((one): one is string => typeof one === 'string')
    : [];
  return { name: files.join(', '), samples: { accepted: numberOf(data.accepted) } };
};

/** A pictures receipt as the composer put it into a live message (`AGENT_MEDIA_PART_TYPE`). */
export const readMediaPart = (part: {
  type: string;
  data?: unknown;
}): { name: string; media: { count: number } } | null => {
  if (part.type !== AGENT_MEDIA_PART_TYPE) return null;
  const media = Array.isArray(recordOf(part.data).media)
    ? (recordOf(part.data).media as unknown[])
    : [];
  const names = media
    .map((one) => stringOf(recordOf(one).name))
    .filter((one): one is string => !!one);
  return { name: names.join(', '), media: { count: media.length } };
};

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'«»]+[^\s<>"'«».,;:!?)\]]/giu;

/** Links in the draft, so the composer can show what the agent will read. */
export const linksIn = (text: string): string[] =>
  Array.from(new Set(text.match(URL_PATTERN) ?? [])).slice(0, 5);

/* ---- Questions -------------------------------------------------------------- */

/** Read-only projection of native retained answers and public assistant continuation. */
export type AgentNativeBatchAnswer = { answer: string | string[] } | { decideForPerson: true } | { skipped: true };
export type AgentQuestionHistory = { answer?: string | string[]; writingAnswer?: ReturnType<typeof writingSettingsAnswerSchema.parse>; batchAnswers?: AgentNativeBatchAnswer[]; followUp?: string };

export type AgentQuestionOption = {
  id: string;
  label: string;
  description?: string;
};

export type AgentQuestion = (
  | {
      kind: 'question-batch';
      text: string;
      questions: Array<Extract<AgentQuestion, { kind: 'choice' }>>;
    }
  | {
      kind: 'consent';
      text: string;
      /** The boolean the answer sets (`consentGiven` of `avatar.activate`). */
      consentKey: string;
      /** An optional name the person may give (`avatarName`). */
      nameKey: string | null;
      /**
       * What is consented to: switching an avatar on (a tick «это моя
       * манера» first), or writing into an autopilot channel (`kcxz.14` — the
       * button is the consent; the server's words name the channel).
       */
      subject: 'avatar' | 'autopilot';
      /**
       * The avatar's name now (W3 walk P3-F): the name field starts with it,
       * so a name given at creation or a rename a step earlier is not typed
       * again. `null` — no name yet.
       */
      presetName: string | null;
      /** A brand's voice (W3 walk P3-G): the tick is not «моя манера». */
      brand: boolean;
    }
  | {
      kind: 'choice';
      text: string;
      options: AgentQuestionOption[];
      /** The key the chosen option or the typed answer goes under. */
      answerKey: string;
      selectionMode?: 'single' | 'multiple';
      /**
       * «Решите за меня»: on every question the product may decide (spec §1.9),
       * off where the capability says `canDecideForPerson: false`.
       */
      canDecideForPerson: boolean;
    }
  | {
      /**
       * Rows to keep, several at once (`AgentSelectionQuestionPayload`,
       * `kcxz.12`, `kcxz.13`): facts at a research pause, changes of a fact
       * check or a rewrite. `selected` is the product's own default.
       */
      kind: 'selection';
      text: string;
      /** The key the kept ids go under (`factKeys`, `changeIds`). */
      answerKey: string;
      options: AgentSelectionQuestionPayload['options'];
      fullPreview?: AgentSelectionQuestionPayload['fullPreview'];
      canDecideForPerson: boolean;
    }
  | {
      /**
       * `media.keep` (`AgentKeepPictureQuestionPayload`, owner decision
       * 28.09.2026): this page puts the picture it showed the agent into the
       * library and answers with its id.
       */
      kind: 'keep-picture';
      text: string;
      pictureKey: string;
    }
  | {
      /** The adaptation interview (`AgentInterviewQuestionPayload`, `kcxz.14`). */
      kind: 'interview';
      /** The lead the server wrote (`payload.question`). */
      text: string;
      questions: AgentInterviewQuestionPayload['questions'];
      canDecideForPerson: boolean;
      channel: AgentInterviewQuestionPayload['channel'];
    }
  | { kind: 'writing-settings-invalid'; text: string }
  | { kind: 'writing-settings'; text: string; reason: string; current: WritingSettings; proposed: WritingSettings; lengthOptions?: WritingLengthOption[]; channel: { id: string; name: string; provider: string }; canDecideForPerson: false; scope: 'post' | 'drafts'; maxCharacters?: number }
  | (Omit<AgentDomainQuestionPayload, 'question' | 'cardId'> & { text: string })
  | {
      /** Native `submit_plan` card (`content-factory-next-on0i.6`, `A18`). */
      kind: 'plan';
      text: string;
      title: string | null;
      plan: string;
    }
) & {
  /**
   * The card's id as the server put it on the card (`AGENT_CARD_ID_KEY`),
   * sent back with the answer (review W2 F3). `null` on a card from before.
   */
  cardId: string | null;
};

/**
 * The answer «Решите за меня» sends; question capabilities accept it beside
 * their own key.
 */
export const DECIDE_FOR_PERSON_ANSWER = {
  [AGENT_DECIDE_FOR_PERSON_KEY]: true,
} as const;

/**
 * Answer keys of the question capabilities, for a card redrawn after a reload
 * (`pending` carries the payload but not the schema). Mirrors the
 * `resumeSchema` of each capability in the registry.
 */
const QUESTION_ANSWER_KEYS: Readonly<
  Record<string, { consentKey: string; nameKey: string | null }>
> = {
  avatar_activate: { consentKey: 'consentGiven', nameKey: 'avatarName' },
};

type SchemaProperty = { key: string; type: string; required: boolean };

const schemaProperties = (schema: unknown): SchemaProperty[] => {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = recordOf(typeof schema === 'string' ? JSON.parse(schema) : schema);
  } catch {
    return [];
  }
  const required = Array.isArray(parsed.required)
    ? parsed.required.filter((key): key is string => typeof key === 'string')
    : [];
  return Object.entries(recordOf(parsed.properties)).map(([key, value]) => ({
    key,
    type: String(recordOf(value).type ?? ''),
    required: required.includes(key),
  }));
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** The question card, from a suspend payload and (while live) its schema. */
export const readQuestion = (
  toolName: string,
  payload: unknown,
  resumeSchema: unknown
): AgentQuestion => {
  const record = recordOf(payload);
  const cardId = stringOf(record[AGENT_CARD_ID_KEY]);
  return { ...readQuestionShape(toolName, record, resumeSchema), cardId } as AgentQuestion;
};

const readChangePreview = (value: unknown): AgentSelectionQuestionPayload['options'][number]['preview'] => {
  const p = recordOf(value);
  if (typeof p.before !== 'string' || typeof p.after !== 'string' || p.before.length > 60_000 || p.after.length > 60_000) return undefined;
  return { before: p.before, after: p.after,
    ...(typeof p.reason === 'string' ? { reason: p.reason } : {}),
    ...(p.target === 'title' || p.target === 'text' ? { target: p.target } : {}) };
};

const readQuestionShape = (
  toolName: string,
  record: Record<string, unknown>,
  resumeSchema: unknown
): DistributiveOmit<AgentQuestion, 'cardId'> => {
  const text = stringOf(record.question) ?? '';
  if ((record.kind === 'question-batch' || (!record.kind && toolName === 'ask_user')) && Array.isArray(record.questions)) {
    return { kind: 'question-batch', text,
      questions: record.questions.map(item => readQuestion('ask_user', item, null))
        .filter((item): item is Extract<AgentQuestion, { kind: 'choice' }> => item.kind === 'choice') };
  }
  if (
    toolName === 'submit_plan' ||
    record.toolId === 'submit_plan' ||
    record.kind === 'plan' ||
    typeof record.plan === 'string'
  ) {
    const title = stringOf(record.title);
    const plan = stringOf(record.plan) ?? text;
    return {
      kind: 'plan',
      text: title ?? text,
      title,
      plan,
    };
  }
  // A consent the payload names its own key for (`kcxz.14`: writing into an
  // autopilot channel) — read the same live and after a reload.
  if (record.kind === 'consent' && stringOf(record.answerKey)) {
    return {
      kind: 'consent',
      text,
      consentKey: stringOf(record.answerKey)!,
      nameKey: null,
      subject: record.subject === 'autopilot' ? 'autopilot' : 'avatar',
      presetName: null,
      brand: false,
    };
  }
  if (record.kind === 'keep-picture') {
    return {
      kind: 'keep-picture',
      text,
      pictureKey: stringOf(record.pictureKey) ?? '',
    };
  }
  if (record.kind === 'writing-settings') {
    const current = writingSettingsSchema.safeParse(record.current);
    const proposed = writingSettingsSchema.safeParse(record.proposed);
    const lengthOptions = record.lengthOptions === undefined ? null : writingLengthOptionsSchema.safeParse(record.lengthOptions);
    const channel = recordOf(record.channel);
    if (current.success && proposed.success && (!lengthOptions || lengthOptions.success) && typeof record.reason === 'string' && typeof channel.id === 'string' && typeof channel.name === 'string' && typeof channel.provider === 'string' && record.canDecideForPerson === false) {
      const scope = record.scope === 'drafts' ? 'drafts' : 'post';
      const maxCharacters = typeof record.maxCharacters === 'number' && Number.isInteger(record.maxCharacters) && record.maxCharacters >= 50 && record.maxCharacters <= 100_000 ? record.maxCharacters : undefined;
      return { kind: 'writing-settings', text, reason: record.reason, current: current.data, proposed: proposed.data, ...(lengthOptions?.success ? { lengthOptions: lengthOptions.data } : {}), channel: { id: channel.id, name: channel.name, provider: channel.provider }, canDecideForPerson: false, scope, ...(maxCharacters !== undefined ? { maxCharacters } : {}) };
    }
    return { kind: 'writing-settings-invalid', text };
  }
  if (record.kind === 'domain-questions') {
    const source = recordOf(record.source);
    const questions: AgentDomainQuestionPayload['questions'] = [];
    for (const raw of Array.isArray(record.questions) ? record.questions : []) {
      const one = recordOf(raw);
      if (typeof one.key !== 'string' || typeof one.question !== 'string')
        continue;
      const options = Array.isArray(one.options)
        ? one.options.flatMap((rawOption) => {
            const option = recordOf(rawOption);
            return typeof option.id === 'string' &&
              typeof option.label === 'string'
              ? [
                  {
                    id: option.id,
                    label: option.label,
                    ...(option.recommended === true
                      ? { recommended: true }
                      : {}),
                  },
                ]
              : [];
          })
        : undefined;
      questions.push({
        key: one.key,
        question: one.question,
        ...(options ? { options } : {}),
        ...(typeof one.ownOption === 'string'
          ? { ownOption: one.ownOption }
          : {}),
        ...(typeof one.suggested === 'string' || one.suggested === null
          ? { suggested: one.suggested as string | null }
          : {}),
        ...(typeof one.why === 'string' ? { why: one.why } : {}),
        selectionMode: one.selectionMode === 'multiple' ? 'multiple' : 'single',
        canDecideForPerson: true,
      });
    }
    const answers: AgentDomainQuestionAnswer[] = [];
    for (const raw of Array.isArray(record.answers) ? record.answers : []) {
      const one = recordOf(raw);
      if (
        typeof one.key !== 'string' ||
        !['choice', 'custom', 'confirmed', 'delegate'].includes(
          String(one.mode)
        )
      )
        continue;
      answers.push({
        key: one.key,
        mode: one.mode as AgentDomainQuestionAnswer['mode'],
        ...(typeof one.text === 'string' ? { text: one.text } : {}),
        ...(Array.isArray(one.optionIds)
          ? {
              optionIds: one.optionIds.filter(
                (id): id is string => typeof id === 'string'
              ),
            }
          : {}),
      });
    }
    return {
      kind: 'domain-questions',
      text,
      batchId: stringOf(record.batchId) ?? '',
      source: {
        kind: source.kind === 'adaptation' ? 'adaptation' : 'piece',
        pieceId: stringOf(source.pieceId) ?? '',
        revision: stringOf(source.revision) ?? '',
        ...(typeof source.channelId === 'string'
          ? { channelId: source.channelId }
          : {}),
      },
      questions,
      answers,
      activeKey: stringOf(record.activeKey) ?? '',
      canDecideForPerson: true,
    };
  }
  if (record.kind === 'interview') {
    const channel = recordOf(record.channel);
    const channelId = stringOf(channel.id);
    return {
      kind: 'interview',
      text,
      questions: (Array.isArray(record.questions) ? record.questions : [])
        .map(
          (one): AgentInterviewQuestionPayload['questions'][number] | null => {
            const value = recordOf(one);
            const key = stringOf(value.key);
            const question = stringOf(value.question);
            if (!key || !question) return null;
            const options = Array.isArray(value.options)
              ? value.options.filter(
                  (option): option is string => typeof option === 'string'
                )
              : null;
            const why = stringOf(value.why);
            return {
              key,
              question,
              suggested: stringOf(value.suggested) ?? null,
              ...(options?.length ? { options } : {}),
              ...(why ? { why } : {}),
            };
          }
        )
        .filter(
          (one): one is AgentInterviewQuestionPayload['questions'][number] =>
            one !== null
        ),
      canDecideForPerson: record.canDecideForPerson !== false,
      channel: channelId
        ? {
            id: channelId,
            name: stringOf(channel.name) ?? '',
            provider: stringOf(channel.provider) ?? '',
          }
        : null,
    };
  }
  if (record.kind === 'selection') {
    return {
      kind: 'selection',
      text,
      answerKey: stringOf(record.answerKey) ?? 'answer',
      ...(typeof recordOf(record.fullPreview).text === 'string' &&
          (recordOf(record.fullPreview).title === null || typeof recordOf(record.fullPreview).title === 'string')
        ? { fullPreview: { title: recordOf(record.fullPreview).title as string | null, text: recordOf(record.fullPreview).text as string } }
        : {}),
      options: (Array.isArray(record.options) ? record.options : [])
        .map(
          (option): AgentSelectionQuestionPayload['options'][number] | null => {
            const value = recordOf(option);
            const id = stringOf(value.id);
            const label = stringOf(value.label);
            return id && label
              ? {
                  id,
                  label,
                  selected: value.selected === true,
                  status: stringOf(value.status) ?? null,
                  source: stringOf(value.source) ?? null,
                  ...(readChangePreview(value.preview)
                    ? { preview: readChangePreview(value.preview) }
                    : {}),
                }
              : null;
          }
        )
        .filter(
          (
            option
          ): option is AgentSelectionQuestionPayload['options'][number] =>
            option !== null
        ),
      canDecideForPerson: record.canDecideForPerson !== false,
    };
  }
  const properties = schemaProperties(resumeSchema);
  const consent =
    properties.find((p) => p.type === 'boolean' && p.required)?.key ??
    QUESTION_ANSWER_KEYS[toolName]?.consentKey;
  if (consent) {
    return {
      kind: 'consent',
      subject: 'avatar',
      text,
      presetName: stringOf(record.avatarName)?.trim() || null,
      brand: record.avatarKind === 'brand',
      consentKey: consent,
      nameKey:
        properties.find((p) => p.type === 'string' && /name/i.test(p.key))
          ?.key ??
        QUESTION_ANSWER_KEYS[toolName]?.nameKey ??
        null,
    };
  }
  const options = (Array.isArray(record.options) ? record.options : [])
    .map((option): AgentQuestionOption | null => {
      const value = recordOf(option);
      const label =
        stringOf(value.label) ?? stringOf(value.name) ?? stringOf(value.title);
      const id = stringOf(value.id) ?? stringOf(value.value) ?? label;
      const description = stringOf(value.description);
      return id && label
        ? { id, label, ...(description ? { description } : {}) }
        : null;
    })
    .filter((option): option is AgentQuestionOption => option !== null);
  const answerKey =
    properties.find((p) => p.type === 'string' && p.required)?.key ??
    properties.find((p) => p.type === 'string')?.key ??
    'answer';
  return {
    kind: 'choice',
    text,
    options,
    answerKey,
    ...(['multiple', 'multi_select'].includes(String(record.selectionMode))
      ? { selectionMode: 'multiple' as const }
      : {}),
    canDecideForPerson: toolName === 'ask_user' ? record.questionPurpose === 'creative' && record.canDecideForPerson !== false : record.canDecideForPerson !== false,
  };
};

export const consentAnswer = (
  question: Extract<AgentQuestion, { kind: 'consent' }>,
  given: boolean,
  name: string
): Record<string, unknown> => ({
  [question.consentKey]: given,
  ...(question.nameKey && name.trim()
    ? { [question.nameKey]: name.trim() }
    : {}),
});

/** The kept rows of a selection card, in the order the card lists them. */
export const selectionAnswer = (
  question: Pick<Extract<AgentQuestion, { kind: 'selection' }>, 'answerKey'>,
  ids: readonly string[]
): Record<string, unknown> => ({ [question.answerKey]: [...ids] });

export const choiceAnswer = (
  question: Extract<AgentQuestion, { kind: 'choice' }>,
  value: string | readonly string[]
): Record<string, unknown> => ({ [question.answerKey]: value });

export const planAnswer = (
  decision: 'approved' | 'rejected' | boolean,
  feedback?: string
): Record<string, unknown> => {
  const action =
    typeof decision === 'boolean'
      ? decision
        ? 'approved'
        : 'rejected'
      : decision;
  return {
    action,
    approved: action === 'approved',
    ...(feedback && feedback.trim() ? { feedback: feedback.trim() } : {}),
  };
};

/* ---- Secret ----------------------------------------------------------------- */

/**
 * The key card (`secret` class, spec §1.5, §5.1). A secret capability emits
 * `data-secret` naming the field; the value is typed into the card and posted
 * to the AI settings door, so it never enters a message, memory, a trace or a
 * log. The part carries no value, only which field.
 */
export const SECRET_PART_TYPE = 'data-secret' as const;

/** The search engines whose key the key card takes (`kcxz.20`). */
export const SECRET_SEARCH_ENGINES = ['tavily', 'exa'] as const;
export type SecretSearchEngine = (typeof SECRET_SEARCH_ENGINES)[number];

export type AgentSecretField =
  | { field: 'workspace-key' }
  | { field: 'search-key'; engine: SecretSearchEngine };

const readSecret = (data: unknown): AgentSecretField | null => {
  const record = recordOf(data);
  if (record.field === 'workspace-key') return { field: 'workspace-key' };
  if (
    record.field === 'search-key' &&
    (SECRET_SEARCH_ENGINES as readonly unknown[]).includes(record.engine)
  ) {
    return { field: 'search-key', engine: record.engine as SecretSearchEngine };
  }
  return null;
};

/* ---- Progress --------------------------------------------------------------- */

/** `data-progress` (`AgentProgressPayload`) and native transient run events. */
export type AgentProgress = { capability: string; stage: string };

/** Source findings attached to a rejected adaptation, shown as literal text. */
export type AgentAdaptationReviewFindings = {
  missingRequirements: string[];
  unsupportedClaims: string[];
};

/** Optional advice attached to the exact saved adaptation, never an error. */
export type AgentSavedAdaptationQualityReview = AgentAdaptationReviewFindings & {
  status: 'partial' | 'unavailable';
};

/** Read bounded literal findings from a saved artifact's untrusted report. */
export const readSavedAdaptationQualityReview = (
  data: unknown
): AgentSavedAdaptationQualityReview | null => {
  const untrusted = recordOf(recordOf(recordOf(data).qualityReview).untrustedData);
  if (!Array.isArray(untrusted.sources) || !untrusted.sources.includes('workspace-text')) return null;
  const value = recordOf(untrusted.value);
  if (value.status !== 'partial' && value.status !== 'unavailable') return null;
  const findings = (input: unknown): string[] => Array.isArray(input)
    ? input.slice(0, 20)
      .filter((item): item is string => typeof item === 'string' && !!item.trim())
      .map((item) => item.slice(0, 1_000))
    : [];
  const missingRequirements = findings(value.missingRequirements);
  const unsupportedClaims = findings(value.unsupportedClaims);
  return value.status === 'unavailable' || missingRequirements.length || unsupportedClaims.length
    ? { status: value.status, missingRequirements, unsupportedClaims }
    : null;
};

/** Read only the bounded findings from the native saved rejection part. */
export const readRejectedAdaptationReviewProgress = (
  part: unknown
): AgentAdaptationReviewFindings | null => {
  const row = recordOf(part);
  if (row.type !== PROGRESS_PART_TYPE || row.transient === true) return null;
  const data = recordOf(row.data);
  if (
    data.capability !== 'piece.adapt' ||
    data.stage !== 'error' ||
    data.code !== 'CONTENT_ADAPTATION_INCOMPLETE' ||
    data.saved !== false
  ) return null;
  const untrusted = recordOf(recordOf(data.qualityReview).untrustedData);
  const sources = untrusted.sources;
  if (!Array.isArray(sources) || !sources.includes('workspace-text')) return null;
  const value = recordOf(untrusted.value);
  if (value.reviewAvailable !== true) return null;
  const findings = (input: unknown): string[] => Array.isArray(input)
    ? input.slice(0, 20)
      .filter((item): item is string => typeof item === 'string' && !!item.trim())
      .map((item) => item.slice(0, 1_000))
    : [];
  const missingRequirements = findings(value.missingRequirements);
  const unsupportedClaims = findings(value.unsupportedClaims);
  return missingRequirements.length || unsupportedClaims.length
    ? { missingRequirements, unsupportedClaims }
    : null;
};

export const readProgressPart = (part: {
  type: string;
  data?: unknown;
}): AgentProgress | null => {
  const record = recordOf(part.data);
  if (part.type === PROGRESS_PART_TYPE) {
    const capability = stringOf(record.capability);
    const stage = stringOf(record.stage);
    return capability && stage ? { capability, stage } : null;
  }
  if (part.type === 'data-stream_retry') {
    return {
      capability: stringOf(record.capability) ?? 'agent',
      stage: 'stream-retry',
    };
  }
  if (part.type === 'data-model_fallback') {
    return {
      capability: stringOf(record.capability) ?? 'agent',
      stage: 'model-fallback',
    };
  }
  if (part.type === 'data-subagent_start' || part.type === 'data-subagent_tool_start') {
    return {
      capability: stringOf(record.agentType) ?? 'subagent',
      stage: stringOf(record.stage) ?? part.type.slice('data-'.length),
    };
  }
  return null;
};

/** `toolNameOf` of the registry: the tool a capability id became. */
export const toolNameOf = (capabilityId: string) =>
  capabilityId.replace(/[^a-zA-Z0-9_-]/g, '_');

/* ---- Blocks ----------------------------------------------------------------- */

export type AgentApprovalState =
  | 'asked'
  | 'sent'
  | 'approved'
  | 'declined'
  /** No longer waiting: answered elsewhere or finished (review W1 F6). */
  | 'closed';

export type AgentTaskItem = {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  activeForm?: string;
};

export type AgentObjectiveView = {
  text: string;
  status: 'active' | 'done' | 'achieved' | 'failed' | 'stopped' | 'cleared';
  feedback?: string | null;
};

export type AgentSubagentView = {
  agentType: 'research' | 'writing' | 'review';
  task: string;
  status: 'working' | 'done' | 'error';
  content: string | null;
};
export type AgentSubagentApproval = {
  agentType: AgentSubagentView['agentType'];
  task: string;
  modelId: string | null;
};

/** One unavailable source does not determine the task's terminal state. */
export type AgentSourceReadIssue = {
  kind: 'remote' | 'retained';
  host?: string;
  status?: number;
  continued: boolean;
};

export type AgentBlock =
  | { type: 'text'; key: string; text: string }
  | { type: 'heygen-consent'; key: string; consent: AgentHeygenConsentRef }
  | { type: 'clip-preproduction'; key: string; preproduction: AgentClipPreproductionRef }
  | ({ type: 'file'; key: string } & AttachedLine)
  | {
      type: 'approval';
      key: string;
      approvalId: string;
      toolName: string;
      /** The capability label, the tool's native `title`. */
      title: string | null;
      /** What will happen, in the words the server put on the request. */
      reason: string | null;
      /** Deleting cannot be taken back; connecting can. */
      irreversible: boolean;
      state: AgentApprovalState;
      videoApproval?: VideoApprovalScopeV1;
      clipPilotApproval?: AgentClipPilotApprovalScope;
      subagentApproval?: AgentSubagentApproval;
    }
  | {
      type: 'question';
      key: string;
      toolName: string;
      title: string | null;
      /** `null` once answered. */
      runId: string | null;
      /** The call the answer is for; sent with the answer. */
      toolCallId: string | null;
      question: AgentQuestion;
      history?: AgentQuestionHistory;
      writingConfirmed?: true;
      /**
       * Answered, but the text had changed since the proposal: nothing was
       * applied (`kcxz.32`, N2).
       */
      stale?: boolean;
    }
  | { type: 'working'; key: string; toolName: string; title: string | null }
  | { type: 'research-ready'; key: string; toolName: string; title: string | null; retained: boolean }
  | {
      type: 'source-range';
      key: string;
      sourceTitle: string;
      offset: number;
      characters: number;
    }
  | {
      type: 'done';
      key: string;
      toolName: string;
      title: string | null;
      /** A proposal answered after its text changed: nothing applied (N2). */
      stale?: boolean;
    }
  | {
      type: 'artifact';
      key: string;
      artifact: AgentArtifact;
      /** Deleted later in the conversation: nothing to open (kcxz.29, D6). */
      removed: boolean;
    }
  | {
      type: 'error';
      key: string;
      toolName: string | null;
      title: string | null;
      code: string | null;
      canReviseInput?: true;
      inputRecovered?: true;
      reviewFindings?: AgentAdaptationReviewFindings;
      sourceRead?: AgentSourceReadIssue;
    }
  | { type: 'secret'; key: string; secret: AgentSecretField }
  /** Connecting a channel (`kcxz.19`): the card the person acts on. */
  | { type: 'connect'; key: string; connect: AgentChannelConnect }
  /** Native task checklist (`task_write`, `task_update`, `task_complete`, `A18`). */
  | {
      type: 'tasks';
      key: string;
      title: string | null;
      tasks: AgentTaskItem[];
    }
  /** Native thread objective (`set_objective`, `data-goal`, `A18`). */
  | {
      type: 'objective';
      key: string;
      objective: AgentObjectiveView;
    }
  /** Native subagent delegation (`subagent`, `A18`). */
  | {
      type: 'subagent';
      key: string;
      subagent: AgentSubagentView;
    };

type Part = Record<string, unknown> & { type: string };

const toolNameOfPart = (part: Part): string | null => {
  if (part.type === 'dynamic-tool') return stringOf(part.toolName);
  return part.type.startsWith('tool-') ? part.type.slice('tool-'.length) : null;
};

/** Native partial creation is retained evidence, not a completed draft. */
const savedResearchOf = (part: Part): { snapshotKey: string | null } | null => {
  if (toolNameOfPart(part) !== 'piece_create' || part.state !== 'output-available') return null;
  const output = recordOf(part.output);
  const summary = recordOf(output.summary);
  if (output.ok !== true || output.capability !== undefined && output.capability !== 'piece.create' ||
      summary.outcome !== 'research-ready' || stringOf(summary.pieceId)) return null;
  const snapshotKey = stringOf(summary.snapshotKey);
  return { snapshotKey: snapshotKey && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(snapshotKey) ? snapshotKey : null };
};

const latestAssistantTurnParts = (messages: readonly AgentMessage[]): Part[] => {
  const boundary = messages.map(message => message.role).lastIndexOf('user');
  return boundary < 0 ? [] : messages.slice(boundary + 1).filter(message => message.role === 'assistant')
    .flatMap(message => message.parts as unknown as Part[]);
};

/** Only the exact retained native timeout shape can identify this failure. */
export const nativeTurnTimedOut = (messages: readonly AgentMessage[]): boolean =>
  latestAssistantTurnParts(messages).some(part => part.type === 'error' &&
    recordOf(part.error).name === 'NonReplayableTextAttempt' && recordOf(part.error).message === 'Request timed out.');

/** Prepare a new authored continuation; this never asserts the snapshot is still available. */
export const savedResearchContinuation = (
  messages: readonly AgentMessage[], execution: AgentThreadExecution | undefined, pending: readonly AgentPendingRun[]
): { snapshotKey: string } | null => {
  if (!execution?.requestId || execution.state !== 'settled' || execution.outcome !== 'failed' || pending.length) return null;
  const parts = latestAssistantTurnParts(messages);
  const research = parts.map(savedResearchOf).filter((result): result is { snapshotKey: string | null } => result !== null);
  if (research.length !== 1 || !research[0].snapshotKey) return null;
  // A second/uncertain write may already have saved a draft. Never offer a
  // duplicate creation, even when its response or terminal result was lost.
  if (parts.filter(part => toolNameOfPart(part) === 'piece_create').length !== 1 ||
      parts.some(part => toolNameOfPart(part) === 'piece_create_from-research')) return null;
  const created = parts.some(part => {
    if (part.type === 'data-piece' && stringOf(recordOf(part.data).id)) return true;
    if (!['piece_create', 'piece_create_from-research'].includes(toolNameOfPart(part) ?? '') || part.state !== 'output-available') return false;
    const output = recordOf(part.output);
    return output.ok === true && (!!stringOf(recordOf(output.summary).pieceId) || recordOf(output.card).kind === 'piece');
  });
  return created ? null : { snapshotKey: research[0].snapshotKey };
};

/** The persisted `channel-connect` card (`kcxz.19`). */
export const CONNECT_PART_TYPE = 'data-channel-connect' as const;

/** A deletion, or a learned rule forgotten (`avatar_rule_forget`, kcxz.18). */
const irreversibleTool = (toolName: string) =>
  /_delete$|_remove$|_forget$/.test(toolName);

/** A registry tool that answered `{ ok: false, code }` instead of a result. */
const refusalCode = (output: unknown): string | null => {
  const record = recordOf(output);
  return record.ok === false
    ? stringOf(record.code) ?? 'AGENT_FAILED'
    : null;
};

/** `errorText` carries a code (`publicError`), sometimes as JSON text. */
export const errorCodeOf = (errorText: unknown): string | null => {
  if (typeof errorText !== 'string' || !errorText.trim()) return null;
  const text = errorText.trim();
  if (/^[A-Za-z][A-Za-z0-9_]+$/.test(text)) return text;
  try {
    return stringOf(recordOf(JSON.parse(text)).code);
  } catch {
    return null;
  }
};

type LiveQuestion = {
  runId: string;
  toolName: string;
  payload: unknown;
  resumeSchema: unknown;
};

/** The card id a pending question carries (`AGENT_CARD_ID_KEY`), if any. */
export const pendingCardId = (run: AgentPendingRun): string | null =>
  stringOf(recordOf(run.suspendPayload)[AGENT_CARD_ID_KEY]);

/**
 * Whether a question card still waits for its answer (`kcxz.31`, D2): the
 * server's `pending` list holds its call, and — when both name one — the same
 * card. A card that is not the last thing the agent said stays answerable
 * while it waits; one that no longer waits says so instead of going dead.
 */
export const questionWaits = (
  pending: readonly AgentPendingRun[],
  question: {
    runId: string | null;
    toolCallId: string | null;
    cardId: string | null;
  }
): boolean =>
  question.runId !== null &&
  pending.some((run) => {
    if (run.kind !== 'question' || run.runId !== question.runId) return false;
    const sameCall = question.toolCallId
      ? run.toolCallId === question.toolCallId
      : run.runId === question.runId;
    if (!sameCall) return false;
    const card = pendingCardId(run);
    return !card || !question.cardId || card === question.cardId;
  });

/**
 * Whether an approval card still waits for its «Да» or «Нет» (`kcxz.32`, N1,
 * D2): the server's `pending` list holds its call. Its id is Mastra's
 * `<runId>::<toolCallId>`.
 */
export const approvalWaits = (
  pending: readonly AgentPendingRun[],
  approvalId: string
): boolean => {
  const separator = approvalId.lastIndexOf('::');
  if (separator <= 0) return false;
  const runId = approvalId.slice(0, separator);
  const toolCallId = approvalId.slice(separator + 2);
  return pending.some(
    (run) => run.kind === 'approval' && run.runId === runId && run.toolCallId === toolCallId
  );
};

/**
 * The approval cards of a message's last step that still wait for an answer
 * here (`approval-requested`, not closed): the step goes to the server once
 * all of them are answered, as `lastAssistantMessageIsCompleteWithApprovalResponses`
 * decides for the last message — for any message (`kcxz.32`, N1).
 */
export const waitingApprovalIds = (message: AgentMessage): string[] => {
  const parts = message.parts as unknown as Part[];
  let start = -1;
  parts.forEach((part, index) => {
    if (part.type === 'step-start') start = index;
  });
  return parts
    .slice(start + 1)
    .filter(
      (part) =>
        toolNameOfPart(part) !== null &&
        part.state === 'approval-requested' &&
        recordOf(part.approval).closed !== true
    )
    .map((part) => stringOf(recordOf(part.approval).id))
    .filter((id): id is string => id !== null);
};

/**
 * An answer the door did not take (`kcxz.32`, N1): the card is put back to
 * `approval-requested` — asked again, or `closed` when the server said it no
 * longer waits — so it never says «ответ отправлен» for a request that did
 * not go through.
 */
export const reopenApprovalAnswer = (
  messages: readonly AgentMessage[],
  approvalId: string,
  closed: boolean
): AgentMessage[] =>
  messages.map((message) => {
    let changed = false;
    const parts = (message.parts as unknown as Part[]).map((part) => {
      const approval = recordOf(part.approval);
      if (
        toolNameOfPart(part) === null ||
        part.state !== 'approval-responded' ||
        approval.id !== approvalId
      ) {
        return part;
      }
      changed = true;
      return {
        ...part,
        state: 'approval-requested',
        approval: {
          id: approvalId,
          ...(typeof approval.requestReason === 'string'
            ? { requestReason: approval.requestReason }
            : {}),
          ...(closed ? { closed: true } : {}),
        },
      };
    });
    return changed ? ({ ...message, parts } as unknown as AgentMessage) : message;
  });

/**
 * The pieces a finished tool call touched (`kcxz.31`, D6), one entry per call:
 * a piece card names the piece, an adaptation or a plan card its `pieceId`.
 * The screen revalidates that piece's data once per entry, so the panel beside
 * the chat does not keep answered questions or a text a review replaced.
 */
export const pieceTouchesOf = (
  messages: readonly AgentMessage[]
): Array<{ key: string; pieceId: string }> => {
  const touches: Array<{ key: string; pieceId: string }> = [];
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    (message.parts as unknown as Part[]).forEach((part, index) => {
      if (!toolNameOfPart(part) || part.state !== 'output-available') return;
      if (refusalCode(part.output)) return;
      const output = recordOf(part.output);
      const card = recordOf(output.card);
      const pieceId =
        card.kind === 'piece'
          ? stringOf(card.id)
          : card.kind === 'adaptation' || card.kind === 'plan'
            ? stringOf(card.pieceId)
            : stringOf(output.pieceId) ?? (toolNameOfPart(part) === 'source_edit_draft_artifact' ? stringOf(recordOf(recordOf(part.input).sourceArtifact).pieceId) : null);
      if (!pieceId) return;
      const call = stringOf(part.toolCallId) ?? String(index);
      touches.push({ key: `${message.id}:${call}`, pieceId });
    });
  }
  return touches;
};

/** One native completed call refreshes the exact retained video reader once. */
export const videoTouchesOf = (messages: readonly AgentMessage[]): Array<{key: string; artifact: AgentArtifact}> => {
  const touches: Array<{key: string; artifact: AgentArtifact}> = [];
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    (message.parts as unknown as Part[]).forEach((part, index) => {
      const name = toolNameOfPart(part);
      if (!name?.startsWith('video_') || part.state !== 'output-available' || refusalCode(part.output)) return;
      const output = recordOf(part.output);
      const card = recordOf(output.card);
      const draftId = stringOf(card.videoDraftId) ?? stringOf(recordOf(part.input).draftId);
      const jobId = stringOf(card.videoJobId) ?? stringOf(recordOf(part.input).jobId);
      const personalConnectionId = stringOf(card.videoPersonalConnectionId);
      if (!draftId && !jobId) return;
      touches.push({key: `${message.id}:${stringOf(part.toolCallId) ?? index}`, artifact: {kind: 'media', id: 'library', title: null, code: null,
        data: {...(draftId ? {videoDraftId: draftId} : {}), ...(jobId ? {videoJobId: jobId} : {}), ...(personalConnectionId ? {videoPersonalConnectionId: personalConnectionId} : {})}}});
    });
  }
  return touches;
};

/** Refresh the saved campaign after each successful native result, including a new version of the same card. */
export const campaignTouchesOf = (messages: readonly AgentMessage[]): Array<{key: string; artifact: AgentArtifact}> => {
  const touches: Array<{key: string; artifact: AgentArtifact}> = [];
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    (message.parts as unknown as Part[]).forEach((part, index) => {
      if (!toolNameOfPart(part)?.startsWith('campaign_') || part.state !== 'output-available' || refusalCode(part.output)) return;
      const output = recordOf(part.output);
      const card = recordOf(output.card);
      const id = card.kind === 'campaign' ? stringOf(card.id) : null;
      if (!id || output.ok === false) return;
      touches.push({key: `${message.id}:${stringOf(part.toolCallId) ?? index}`, artifact: {kind: 'campaign', id, title: null, code: null, data: {id}}});
    });
  }
  return touches;
};

/**
 * Finished channel actions of the conversation (`kcxz.19`), counted: when the
 * count grows, the channel screen beside the chat and a connect card read the
 * channels again, as `pieceTouchesOf` does for a piece.
 */
export const channelCallsOf = (messages: readonly AgentMessage[]): number =>
  changingCallsOf(messages, 'channel_');

/**
 * The reads of the avatar, channel, ideas, facts, media, campaign, video and Helixa groups (`risk: 'read'` in the
 * registry; `agent-w3-review-fixes` holds the two lists together). They
 * change nothing, so the `…CallsOf` counts leave them out (correctness review
 * F2). They do open the panel beside the chat, which then re-reads its
 * routes (`panelReadsOf`, W4 walk P2-B) — without dropping what it shows
 * (`useRevalidateUnder`), so a wizard mid-edit stays mounted.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'piece_read',
  'readConversationHistory',
  'read-conversation-history',
  'avatar_list',
  'avatar_overview',
  'avatar_passport',
  'avatar_proposal',
  'avatar_manual',
  'avatar_samples',
  'avatar_learning',
  'channel_open',
  'channel_posts',
  'ideas_list',
  'ideas_queue',
  'facts_list',
  'media_library',
  'channel_editorial_profile',
  'campaign_open',
  'campaign_local_video_open',
  'campaign_list',
  'campaign_reconcile',
  'campaign_findings',
  'campaign_optional_evidence',
  'campaign_tracking_clicks',
  'campaign_finding_feedback',
  'video_catalog',
  'video_drafts',
  'video_draft',
  'video_jobs',
  'video_status',
  'video_access_v2',
  'video_personal_assets',
  'video_personal_readiness',
  'video_avatar_consent_status',
  'video_person_profiles',
  'video_person_profile_resolve',
  'video_person_profile_propose',
  'video_heygen_options_v1',
  'video_performance_v1',
  'video_performance_scenes_v1',
  'video_performance_feedback_read_v1',
  'video_performance_feedback_correction_v1',
  'video_heygen_style_status',
  'video_heygen_voice_status',
  'video_jobs_v2',
  'video_status_v2',
  'video_production_open',
  'video_preproduction_open',
  'helixa_read',
]);

/**
 * Finished reads of a group, counted (W4 live walk 29.09.2026, P2-B): a read
 * opens the group's panel beside the chat, and the agent then points at it
 * («на карточке открыт полный список»). Leads that arrived while the panel
 * was open, or facts added elsewhere, stayed unseen until a reload. One rule
 * for every group: when this count grows, the panel re-reads its routes, as
 * it does after a change.
 */
export const panelReadsOf = (messages: readonly AgentMessage[], prefix: string): number => {
  let count = 0;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts as unknown as Part[]) {
      const toolName = toolNameOfPart(part);
      if (!toolName?.startsWith(prefix) || part.state !== 'output-available') continue;
      if (READ_ONLY_TOOLS.has(toolName) && !refusalCode(part.output)) count += 1;
    }
  }
  return count;
};

/** Finished calls of a group that may have changed something, counted. */
const changingCallsOf = (messages: readonly AgentMessage[], prefix: string): number => {
  let count = 0;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts as unknown as Part[]) {
      const toolName = toolNameOfPart(part);
      if (!toolName?.startsWith(prefix) || part.state !== 'output-available') continue;
      if (READ_ONLY_TOOLS.has(toolName)) continue;
      if (!refusalCode(part.output)) count += 1;
    }
  }
  return count;
};

/**
 * Finished avatar actions of the conversation (W3 live walk 28.09.2026,
 * P2-A), counted: when the count grows, the avatar screen beside the chat and
 * the composer's avatar list read the avatars again — as `channelCallsOf`
 * does for channels. A create, a samples add, an analysis, a line of the
 * proposal or by hand, a rename, a default, a consent answered: each changed
 * what the panel shows, and until this it kept «Аватара пока нет» until a
 * reload. A refused call and a read (`READ_ONLY_TOOLS`) changed nothing and
 * are not counted.
 */
export const avatarCallsOf = (messages: readonly AgentMessage[]): number =>
  changingCallsOf(messages, 'avatar_');

/**
 * Finished «Откуда идеи» actions of the conversation (`kcxz.23`), counted: a
 * subscription added or dropped, a check, a lead declined or taken — when the
 * count grows, the ideas screen beside the chat reads its subscriptions and
 * queue again, as channels and avatars do. Reads are not counted.
 */
export const ideaCallsOf = (messages: readonly AgentMessage[]): number =>
  changingCallsOf(messages, 'ideas_');

/**
 * Finished «Откуда факты» actions of the conversation (`kcxz.24`), counted: a
 * fact added, retracted or brought back — when the count grows, the facts
 * screen beside the chat reads the facts again. Reads are not counted.
 */
export const factCallsOf = (messages: readonly AgentMessage[]): number =>
  changingCallsOf(messages, 'facts_');

/**
 * Finished media actions of the conversation (`kcxz.25`), counted: a picture
 * generated into the library — when the count grows, the library beside the
 * chat reads its pages again. Reading the library is not counted; a picture
 * put on a post is the piece's (`pieceTouchesOf`).
 */
export const mediaCallsOf = (messages: readonly AgentMessage[]): number =>
  changingCallsOf(messages, 'media_');

/**
 * Whether a finished call's output says the person answered its selection
 * card (`kcxz.34`, F4). Only the counts of an answer mark it: a changes card
 * (`reviewSummary`: `offered` with an answered `outcome`; a `stale` one keeps
 * its own «правка устарела» line), a research card of
 * the core (`offered` and `kept`), the facts card of a new piece
 * (`factsCard: 'answered'`; an older history without it: `factsKept` above
 * zero, since zero is also what a pass with nothing to choose says).
 */
export const answeredSelectionOf = (output: unknown): boolean => {
  const summary = recordOf(recordOf(output).summary);
  // `factsCard` says whether the person saw the facts card (`kcxz.36`):
  // `not_shown` — the product kept its defaults (MCP, no suspend), nothing to
  // fold; `answered` — the card or «Решите за меня», even with nothing kept.
  // Histories before the field only have `factsKept`.
  if (summary.factsCard === 'answered' || summary.factsCard === 'not_shown')
    return summary.factsCard === 'answered';
  if (typeof summary.factsKept === 'number') return summary.factsKept > 0;
  if (typeof summary.offered !== 'number' || summary.offered <= 0) return false;
  return (
    typeof summary.kept === 'number' ||
    summary.outcome === 'applied' ||
    summary.outcome === 'kept-as-is'
  );
};

/** A selection card redrawn from its answer: the line names the call's title. */
const ANSWERED_SELECTION: AgentQuestion = {
  kind: 'selection',
  text: '',
  answerKey: '',
  options: [],
  canDecideForPerson: false,
  cardId: null,
};

const readTaskItems = (source: unknown): AgentTaskItem[] | null => {
  const record = recordOf(source);
  const list = Array.isArray(record.tasks)
    ? record.tasks
    : Array.isArray(source)
      ? source
      : null;
  if (!list) return null;
  const items = list
    .map((item): AgentTaskItem | null => {
      const row = recordOf(item);
      const content = stringOf(row.content);
      if (!content) return null;
      const status: AgentTaskItem['status'] =
        row.status === 'in_progress' || row.status === 'completed'
          ? row.status
          : 'pending';
      const activeForm = stringOf(row.activeForm);
      return {
        content,
        status,
        ...(activeForm ? { activeForm } : {}),
      };
    })
    .filter((item): item is AgentTaskItem => item !== null);
  return items.length ? items : null;
};

const readObjectiveView = (
  source: unknown,
  inputFallback?: unknown
): AgentObjectiveView | null => {
  const record = recordOf(source);
  const input = recordOf(inputFallback);
  const action = stringOf(record.action) ?? stringOf(input.action);
  if (action === 'get') return null;
  const nested = recordOf(record.objective);
  const text =
    stringOf(nested.objective) ??
    stringOf(nested.text) ??
    stringOf(record.objective) ??
    stringOf(record.goal) ??
    stringOf(record.text) ??
    stringOf(input.objective);
  const feedback =
    stringOf(nested.progressFeedback) ??
    stringOf(nested.feedback) ??
    stringOf(record.feedback) ??
    stringOf(input.feedback);
  if (action === 'clear' || record.status === 'cleared') {
    return {
      text: text ?? '',
      status: 'cleared',
      ...(feedback ? { feedback } : {}),
    };
  }
  if (!text) return null;
  const rawStatus =
    stringOf(nested.status) ??
    stringOf(record.status) ??
    (action === 'complete' ? 'achieved' : 'active');
  const status: AgentObjectiveView['status'] =
    rawStatus === 'done' ||
    rawStatus === 'achieved' ||
    rawStatus === 'completed'
      ? 'achieved'
      : rawStatus === 'failed'
        ? 'failed'
        : rawStatus === 'stopped'
          ? 'stopped'
          : rawStatus === 'cleared'
            ? 'cleared'
            : 'active';
  return {
    text,
    status,
    ...(feedback ? { feedback } : {}),
  };
};

const readSubagentView = (
  output: unknown,
  input: unknown,
  state: 'working' | 'done' | 'error'
): AgentSubagentView | null => {
  const out = recordOf(output);
  const inp = recordOf(input);
  const rawType = stringOf(out.agentType) ?? stringOf(inp.agentType) ?? 'research';
  const agentType: AgentSubagentView['agentType'] =
    rawType === 'writing' || rawType === 'review' ? rawType : 'research';
  const task = stringOf(out.task) ?? stringOf(inp.task) ?? '';
  const content = stringOf(out.content) ?? stringOf(out.result) ?? stringOf(out.text);
  if (!task && !content) return null;
  return {
    agentType,
    task,
    status: state,
    content,
  };
};

/** Requested tool input is a reviewable scope, never proof that a model ran or permission was granted. */
const readSubagentApproval = (input: unknown): AgentSubagentApproval | null => {
  const row = recordOf(input);
  if (!['research', 'writing', 'review'].includes(String(row.agentType)) || typeof row.task !== 'string' ||
    !row.task.trim() || row.task.length > 20000 || row.forked !== undefined && row.forked !== false) return null;
  if (row.modelId !== undefined && row.modelId !== null &&
    (typeof row.modelId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(row.modelId))) return null;
  return {agentType: row.agentType as AgentSubagentApproval['agentType'], task: row.task, modelId: typeof row.modelId === 'string' ? row.modelId : null};
};

const NATIVE_AUTONOMY_TOOLS: ReadonlySet<string> = new Set([
  'ask_user',
  'submit_plan',
  'task_write',
  'task_update',
  'task_complete',
  'set_objective',
  'subagent',
]);

/**
 * One message, read into the blocks the screen draws. `pending` comes from
 * the thread door after a reload; during a turn the same question arrives as a
 * `data-tool-call-suspended` part of the message itself.
 */
export const recoverableMaterialRange = (
  raw: unknown
): { sourceTitle: string; offset: number; characters: number } | null => {
  const output = recordOf(raw);
  const value = recordOf(
    recordOf(recordOf(output.summary).untrustedData).value
  );
  if (
    output.ok !== true ||
    value.literalMatch !== false ||
    value.canReviseInput !== true ||
    recordOf(value.recovery).code !== 'MATERIAL_PASSAGE_NOT_FOUND' ||
    value.part !== 'research_source' ||
    typeof value.text !== 'string' ||
    !value.text.length ||
    typeof value.revision !== 'string' ||
    !value.revision ||
    typeof value.offset !== 'number' ||
    !Number.isSafeInteger(value.offset) ||
    value.offset < 0 ||
    typeof value.totalCharacters !== 'number' ||
    value.totalCharacters < value.offset + value.text.length
  )
    return null;
  return {
    sourceTitle: typeof value.title === 'string' ? value.title : '',
    offset: value.offset,
    characters: value.text.length,
  };
};

const questionHistoryOf = (toolName: string, output: unknown, resumed: unknown, followUp: string): AgentQuestionHistory | undefined => {
  const raw = recordOf(output);
  const writingAnswer = writingSettingsAnswerSchema.safeParse(resumed);
  if (writingAnswer.success) return { writingAnswer: writingAnswer.data, ...(followUp ? { followUp } : {}) };
  const batch = recordOf(resumed).answers ?? raw.answers;
  if (toolName === 'ask_user' && Array.isArray(batch) && batch.length && batch.every(item => {
    const value = recordOf(item);
    return typeof value.answer === 'string' || (Array.isArray(value.answer) && value.answer.every(item => typeof item === 'string')) ||
      value.decideForPerson === true || value.skipped === true;
  })) return { batchAnswers: batch as AgentNativeBatchAnswer[], ...(followUp ? { followUp } : {}) };
  const answerValue = (value: unknown): string | string[] | undefined =>
    typeof value === 'string' ? value : Array.isArray(value) && value.every(item => typeof item === 'string') ? value : undefined;
  // Actual native data wins. Do not infer an answer from unrelated tool prose.
  let answer = answerValue(resumed) ?? answerValue(recordOf(resumed).answer) ?? answerValue(raw.answer);
  if (toolName === 'ask_user' && answer === undefined && raw.isError !== true) {
    // Mastra's installed askUserTool result format; multi-select labels may contain commas.
    const prefix = 'User answered: ';
    if (typeof raw.content === 'string' && raw.content.startsWith(prefix)) answer = raw.content.slice(prefix.length);
  }
  if (toolName === 'submit_plan' && answer === undefined && ['approved', 'rejected'].includes(String(raw.status)))
    answer = [String(raw.status), ...(typeof raw.feedback === 'string' && raw.feedback ? [raw.feedback] : [])];
  return answer !== undefined || followUp ? { ...(answer !== undefined ? { answer } : {}), ...(followUp ? { followUp } : {}) } : undefined;
};

const sourceReadIssueOf = (
  part: Part,
  code: string | null,
  later: Part[]
): AgentSourceReadIssue | undefined => {
  if (toolNameOfPart(part) !== 'piece_read') return undefined;
  const input = recordOf(part.input);
  const remote = typeof input.url === 'string' &&
    ['REMOTE_4XX', 'REMOTE_5XX', 'RATE_LIMITED', 'TIMEOUT', 'ROBOTS_DISALLOWED'].includes(code ?? '');
  const retained = code === 'MATERIAL_NOT_AVAILABLE' &&
    (typeof input.researchId === 'string' || String(input.part).startsWith('research_'));
  if (!remote && !retained) return undefined;
  let host: string | undefined;
  if (remote) {
    try {
      const url = new URL(String(input.url));
      if (url.protocol === 'https:' || url.protocol === 'http:') host = url.hostname;
    } catch { /* No URL detail is safer than a guessed address. */ }
  }
  const matched = /\bHTTP ([45]\d{2})\b/.exec(String(recordOf(part.output).reason ?? ''));
  const continued = later.some(next =>
    toolNameOfPart(next) === 'piece_read' &&
    next.state === 'output-available' &&
    recordOf(next.output).ok === true
  );
  return {
    kind: remote ? 'remote' : 'retained',
    ...(host ? { host } : {}),
    ...(remote && matched ? { status: Number(matched[1]) } : {}),
    continued,
  };
};

export const readMessageBlocks = (
  message: AgentMessage,
  pending: readonly AgentPendingRun[] = [],
  removed: ReadonlySet<string> = NOTHING_REMOVED,
  /**
   * Question cards the server listed earlier and no longer does (`kcxz.38`,
   * R2). A history loaded while a card waited keeps no question part, so a
   * card answered elsewhere would turn into an invisible «working» block and
   * vanish; with its old entry it stays a card the screen can fold into
   * «больше не ждёт ответа». Only a call still without an output uses it.
   */
  gone: readonly AgentPendingRun[] = [],
  draftDestinationIds: ReadonlySet<string> = NOTHING_REMOVED
): AgentBlock[] => {
  const parts = message.parts as unknown as Part[];
  const blocks: AgentBlock[] = [];
  const consentCards = new Set<string>();
  const pushConsentCard = (value: unknown, key: string) => {
    const consent = readHeygenConsentRef(value);
    if (!consent || consentCards.has(consent.id)) return;
    consentCards.add(consent.id);
    blocks.push({ type: 'heygen-consent', key, consent });
  };
  const clipCards = new Set<string>();
  const pushClipCard = (value: unknown, key: string) => {
    const ref = readClipPreproductionRef(value);
    if (!ref || clipCards.has(ref.id)) return;
    clipCards.add(ref.id);
    blocks.push({ type: 'clip-preproduction', key, preproduction: ref });
  };

  // This native diagnostic has no toolCallId. Attach it only when the same
  // saved message contains one diagnostic and one matching refusal, so two
  // adaptation calls can never inherit each other's findings.
  const adaptationReviews = parts.flatMap((part, index) => {
    const review = readRejectedAdaptationReviewProgress(part);
    return review ? [{ index, review }] : [];
  });
  const incompleteRefusals = parts.flatMap((part, index) => {
    if (!toolNameOfPart(part)) return [];
    const code = refusalCode(part.output) ?? errorCodeOf(part.errorText);
    return code === 'CONTENT_ADAPTATION_INCOMPLETE' ? [index] : [];
  });
  const reviewFindingsByIndex = new Map<number, AgentAdaptationReviewFindings>();
  if (adaptationReviews.length === 1 && incompleteRefusals.length === 1) {
    reviewFindingsByIndex.set(incompleteRefusals[0], adaptationReviews[0].review);
  }

  const resumedCalls = new Set<string>();
  const resumedAnswers = new Map<string, unknown>();
  for (const part of parts) {
    if (part.type !== 'data-tool-call-resumed') continue;
    const data = recordOf(part.data);
    const id = stringOf(data.toolCallId) ?? stringOf(part.id);
    if (id) {
      resumedCalls.add(id);
      if (data.resumeData !== undefined) resumedAnswers.set(id, data.resumeData);
    }
  }

  // The card a stored or streamed part names, unless Mastra marked it
  // answered (`resumed` or `data-tool-call-resumed`); then the server's
  // `pending` list, which wins: it is the card that waits now, read from the
  // run itself, and a stored part may be an older card of the same call
  // (review W2 F3). The conversation drops a pending entry once it is
  // answered, so a card streamed after that shows.
  const questions = new Map<string, LiveQuestion>();
  for (const part of parts) {
    if (part.type !== 'data-tool-call-suspended') continue;
    const data = recordOf(part.data);
    if (data.resumed === true) continue;
    const toolCallId = stringOf(data.toolCallId);
    if (toolCallId && resumedCalls.has(toolCallId)) continue;
    const runId = stringOf(data.runId);
    const toolName = stringOf(data.toolName);
    if (toolCallId && runId && toolName) {
      questions.set(toolCallId, {
        runId,
        toolName,
        payload: data.suspendPayload ?? null,
        resumeSchema: data.resumeSchema ?? null,
      });
    }
  }
  for (const run of pending) {
    if (run.kind === 'question' && run.toolCallId && run.toolName) {
      questions.set(run.toolCallId, {
        runId: run.runId,
        toolName: run.toolName,
        payload: run.suspendPayload,
        resumeSchema: questions.get(run.toolCallId)?.resumeSchema ?? null,
      });
    }
  }

  // One line per object. The tool output names it by id only; the
  // `data-<kind>` part beside it carries the title, so what either says is
  // merged into the line the first one opened.
  const seenArtifacts = new Map<string, AgentArtifact>();
  const pushArtifact = (artifact: AgentArtifact | null, key: string) => {
    if (!artifact) return false;
    if (artifact.kind === 'channel' && draftDestinationIds.has(artifact.id)) return false;
    const identity = artifactKey(artifact);
    const seen = seenArtifacts.get(identity);
    if (seen) {
      const merged: AgentArtifact = {
        ...seen,
        title: artifact.kind === 'media' && artifact.data.videoDraftId ? artifact.title ?? seen.title : seen.title ?? artifact.title,
        code: seen.code ?? artifact.code,
        data: {
          ...artifact.data,
          ...seen.data,
          // A later call's count of open questions is the newer truth: an
          // answer in the same turn leaves fewer (`kcxz.31`, D12).
          ...(typeof artifact.data.questions === 'number'
            ? { questions: artifact.data.questions }
            : {}),
        },
      };
      seenArtifacts.set(identity, merged);
      const index = blocks.findIndex(
        (block) =>
          block.type === 'artifact' &&
          artifactKey(block.artifact) === identity
      );
      if (index >= 0) {
        blocks[index] = { ...blocks[index], artifact: merged } as AgentBlock;
      }
      return true;
    }
    seenArtifacts.set(identity, artifact);
    blocks.push({ type: 'artifact', key, artifact, removed: removed.has(identity) });
    return true;
  };

  // One connect card per platform in a message: the tool's output names it
  // by id beside the `data-channel-connect` part that carries it.
  const connects = new Set<string>();
  const drawnConnects = new Set(
    parts
      .filter((part) => part.type === CONNECT_PART_TYPE)
      .map((part) => readChannelConnect(part.data)?.provider)
      .filter((provider): provider is string => !!provider)
  );
  const pushConnect = (connect: AgentChannelConnect | null, key: string) => {
    if (!connect) return false;
    if (!connects.has(connect.provider)) {
      connects.add(connect.provider);
      blocks.push({ type: 'connect', key, connect });
    }
    return true;
  };

  const pushTasks = (tasks: AgentTaskItem[] | null, title: string | null, key: string) => {
    if (!tasks) return false;
    const existing = blocks.findIndex((block) => block.type === 'tasks');
    if (existing >= 0) {
      const previous = blocks[existing] as Extract<AgentBlock, { type: 'tasks' }>;
      blocks[existing] = {
        ...previous,
        title: title ?? previous.title,
        tasks,
      };
      return true;
    }
    blocks.push({ type: 'tasks', key, title, tasks });
    return true;
  };

  const pushObjective = (objective: AgentObjectiveView | null, key: string) => {
    if (!objective) return false;
    const existing = blocks.findIndex((block) => block.type === 'objective');
    if (existing >= 0) {
      blocks[existing] = {
        type: 'objective',
        key: blocks[existing].key,
        objective,
      };
      return true;
    }
    blocks.push({ type: 'objective', key, objective });
    return true;
  };

  const inputRecoveredAfter = (index: number, toolName: string) => parts.slice(index + 1).some(next => {
    if (toolNameOfPart(next) !== toolName) return false;
    if (toolName === 'campaign_plan_materials' && (!stringOf(recordOf(parts[index].input).campaignId) ||
        recordOf(next.input).campaignId !== recordOf(parts[index].input).campaignId)) return false;
    if (next.state === 'output-available') return recordOf(next.output).ok === true || toolName === 'ask_user' && !refusalCode(next.output);
    const call = stringOf(next.toolCallId);
    return toolName === 'ask_user' && !!call && pending.some(run => run.kind === 'question' && run.toolCallId === call);
  });
  parts.forEach((part, index) => {
    const key = `${message.id}:${index}`;

    if (part.type === 'text') {
      const text = typeof part.text === 'string' ? part.text : '';
      const attached = message.role === 'user' ? readAttachedText(text) : null;
      if (attached) {
        blocks.push({ type: 'file', key, ...attached });
        return;
      }
      if (text.trim()) blocks.push({ type: 'text', key, text });
      return;
    }

    if (part.type === 'file') {
      blocks.push({
        type: 'file',
        key,
        name: stringOf(part.filename) ?? stringOf(part.mediaType) ?? '',
        mediaType: stringOf(part.mediaType) ?? '',
      });
      return;
    }

    if (part.type === 'data-clip-preproduction') {
      pushClipCard(part.data, key);
      return;
    }

    if (part.type === 'data-heygen-consent') {
      pushConsentCard(part.data, key);
      return;
    }

    if (part.type === SECRET_PART_TYPE) {
      const secret = readSecret(part.data);
      if (secret) blocks.push({ type: 'secret', key, secret });
      return;
    }

    if (part.type === CONNECT_PART_TYPE) {
      pushConnect(readChannelConnect(part.data), key);
      return;
    }

    if (part.type === 'data-task_updated' || part.type === 'data-tasks') {
      pushTasks(readTaskItems(part.data), stringOf(recordOf(part.data).title), key);
      return;
    }

    if (part.type === 'data-goal' || part.type === 'data-objective') {
      pushObjective(readObjectiveView(part.data), key);
      return;
    }

    if (part.type === 'data-subagent_start' || part.type === 'data-subagent_end') {
      const data = recordOf(part.data);
      const status: AgentSubagentView['status'] =
        part.type === 'data-subagent_end' ? (data.error ? 'error' : 'done') : 'working';
      const subagent = readSubagentView(data, data, status);
      if (subagent) blocks.push({ type: 'subagent', key, subagent });
      return;
    }

    if (part.type === PROGRESS_PART_TYPE) {
      const data = recordOf(part.data);
      if (data.capability === 'piece.adapt' && data.stage === 'writing-settings-confirmed') {
        const question = readQuestion('piece_adapt', data.question, null);
        const answer = writingSettingsAnswerSchema.safeParse(data.answer);
        if (question.kind === 'writing-settings' && question.cardId && answer.success) {
          blocks.push({ type: 'question', key, toolName: 'piece_adapt', title: null, runId: null, toolCallId: null, question, writingConfirmed: true, history: { writingAnswer: answer.data } });
        }
        return;
      }
    }

    if (part.type.startsWith('data-')) {
      // `data-piece`, `data-avatar`, … — the persisted card, by id. Mastra's
      // own `data-tool-call-*` parts are read above with their tool part.
      pushArtifact(artifactOf(part.type.slice('data-'.length), part.data), key);
      return;
    }

    const toolName = toolNameOfPart(part);
    if (!toolName) return;
    const toolCallId = stringOf(part.toolCallId) ?? key;
    const title = stringOf(part.title);
    const state = part.state;

    // A pending native permission/question must render before any builtin progress/result card.
    const approval = recordOf(part.approval);
    const pendingApproval = pending.find((run) => run.kind === 'approval' && run.toolCallId === toolCallId);
    const reason =
      stringOf(approval.requestReason) ??
      pendingApproval?.summary ??
      null;
    const approvalBlock = (approvalState: AgentApprovalState): AgentBlock => ({
      type: 'approval',
      key: `${key}:approval`,
      approvalId: stringOf(approval.id) ?? (pendingApproval ? `${pendingApproval.runId}::${toolCallId}` : toolCallId),
      toolName,
      // The label, as a reloaded card has it; the server's «what and where»
      // when a stream carried no label (kcxz.29, D5).
      title: title ?? reason,
      reason,
      irreversible: irreversibleTool(toolName),
      state: approvalState,
      ...(toolName === 'subagent' && readSubagentApproval(part.input) ? {subagentApproval: readSubagentApproval(part.input)!} : {}),
      ...(['video_launch', 'video_launch_v2'].includes(toolName) && videoApprovalScopeV1(part.input) ? {videoApproval: {...videoApprovalScopeV1(part.input)!, ...(toolName === 'video_launch_v2' ? {accessVersion: 2 as const} : {})}} : {}),
      ...(['video_pilot_launch', 'video_pilot_launch_reviewed_clip_v2'].includes(toolName ?? '') && readClipPilotApprovalScope(part.input) ? {clipPilotApproval: readClipPilotApprovalScope(part.input)!} : {}),
    });

    // Native built-ins can first request tool permission and then suspend
    // with a question. The SDK tool part may retain its earlier approval
    // state, including `output-denied`; the saved question is the gate that
    // is actually waiting.
    const question = questions.get(toolCallId);
    if (
      question &&
      (state === 'approval-requested' ||
        state === 'approval-responded' ||
        state === 'output-denied')
    ) {
      blocks.push({
        type: 'question', key, toolName, title, runId: question.runId,
        toolCallId: stringOf(part.toolCallId),
        question: readQuestion(toolName, question.payload, question.resumeSchema),
      });
      return;
    }

    if (state === 'approval-requested') {
      blocks.push(approvalBlock(approval.closed === true ? 'closed' : 'asked'));
      return;
    }
    if (state === 'approval-responded') {
      blocks.push(approvalBlock('sent'));
      return;
    }
    if (state === 'output-denied') {
      blocks.push(approvalBlock('declined'));
      return;
    }

    if (
      toolName === 'task_write' ||
      toolName === 'task_update' ||
      toolName === 'task_complete'
    ) {
      const items = readTaskItems(part.output) ?? readTaskItems(part.input);
      if (items) {
        pushTasks(items, title, key);
        return;
      }
      if (toolName === 'task_complete' && recordOf(part.output).allCompleted === true) {
        const existing = blocks.findIndex((block) => block.type === 'tasks');
        if (existing >= 0) {
          const previous = blocks[existing] as Extract<AgentBlock, { type: 'tasks' }>;
          blocks[existing] = {
            ...previous,
            tasks: previous.tasks.map((task) => ({ ...task, status: 'completed' })),
          };
          return;
        }
      }
    }

    if (toolName === 'set_objective') {
      const objective = readObjectiveView(part.output, part.input);
      if (objective) {
        pushObjective(objective, key);
        return;
      }
    }

    if (toolName === 'subagent') {
      const failed = state === 'output-error' || (state === 'output-available' && !!refusalCode(part.output));
      const subagentState: AgentSubagentView['status'] = failed
        ? 'error'
        : state === 'output-available'
          ? 'done'
          : 'working';
      const subagent = readSubagentView(part.output, part.input, subagentState);
      if (subagent) {
        blocks.push({ type: 'subagent', key, subagent });
        return;
      }
    }

    // A product action always carries its label (the server adds it to the
    // live stream too). A part without one is Mastra's own housekeeping —
    // loading a skill, writing working memory — and the person never sees
    // it: a bare «✓ Готово» above an approval card read as if the deletion
    // had already happened (kcxz.29, D5).
    if (
      !title &&
      !questions.has(toolCallId) &&
      !NATIVE_AUTONOMY_TOOLS.has(toolName) &&
      state !== 'approval-requested' &&
      state !== 'approval-responded' &&
      state !== 'output-denied'
    ) {
      return;
    }
    if (state === 'output-error') {
      if (approval.approved === true) blocks.push(approvalBlock('approved'));
      const sourceRead = sourceReadIssueOf(part, errorCodeOf(part.errorText), parts.slice(index + 1));
      blocks.push({
        type: 'error',
        key,
        toolName,
        title,
        code: errorCodeOf(part.errorText),
        ...(inputRecoveredAfter(index, toolName) ? { inputRecovered: true as const } : {}),
        ...(sourceRead ? { sourceRead } : {}),
        ...(reviewFindingsByIndex.has(index)
          ? { reviewFindings: reviewFindingsByIndex.get(index) }
          : {}),
      });
      return;
    }

    const lost =
      question === undefined
        ? gone.find((run) => run.kind === 'question' && run.toolCallId === toolCallId)
        : undefined;
    const asked: LiveQuestion | undefined =
      question ??
      (lost && lost.toolName
        ? {
            runId: lost.runId,
            toolName: lost.toolName,
            payload: lost.suspendPayload,
            resumeSchema: null,
          }
        : undefined);
    if (state === 'input-streaming' || state === 'input-available') {
      blocks.push(
        asked
          ? {
              type: 'question',
              key,
              toolName,
              title,
              runId: asked.runId,
              toolCallId: stringOf(part.toolCallId),
              question: readQuestion(toolName, asked.payload, asked.resumeSchema),
            }
          : { type: 'working', key, toolName, title }
      );
      return;
    }

    if (state === 'output-available') {
      if (approval.approved === true) blocks.push(approvalBlock('approved'));
      const refused = refusalCode(part.output);
      if (refused) {
        const sourceRead = sourceReadIssueOf(part, refused, parts.slice(index + 1));
        blocks.push({
          type: 'error', key, toolName, title, code: refused,
          ...(recordOf(part.output).canReviseInput === true ? { canReviseInput: true as const } : {}),
          ...(inputRecoveredAfter(index, toolName) ? { inputRecovered: true as const } : {}),
          ...(sourceRead ? { sourceRead } : {}),
          ...(reviewFindingsByIndex.has(index)
            ? { reviewFindings: reviewFindingsByIndex.get(index) }
            : {}),
        });
        return;
      }
      const range = recoverableMaterialRange(part.output);
      if (range) {
        blocks.push({ type: 'source-range', key, ...range });
        return;
      }
      const savedResearch = savedResearchOf(part);
      if (savedResearch) {
        blocks.push({ type: 'research-ready', key, toolName, title, retained: !!savedResearch.snapshotKey });
        return;
      }
      // Answered after its text changed: nothing applied (`kcxz.32`, N2).
      const stale = recordOf(recordOf(part.output).summary).outcome === 'stale';
      // The stored history keeps no question part (Mastra drops it once the
      // run resumes): a selection card answered before a reload is known by
      // the counts its call answered with, and folds into the same line
      // (`kcxz.34`, F4). Native `ask_user` and `submit_plan` also fold into
      // their answered line from their input when `data-tool-call-suspended`
      // was resumed or dropped (`content-factory-next-on0i.6`).
      const folded = question
        ? readQuestion(toolName, question.payload, question.resumeSchema)
        : toolName === 'ask_user' || toolName === 'submit_plan'
          ? readQuestion(toolName, part.input ?? part.output, null)
          : answeredSelectionOf(part.output)
            ? ANSWERED_SELECTION
            : null;
      if (folded) {
        const publicText: string[] = [];
        for (const next of parts.slice(index + 1)) {
          const nextTool = toolNameOfPart(next);
          if (nextTool === 'ask_user' || nextTool === 'submit_plan' || next.type === 'data-tool-call-suspended') break;
          if (next.type === 'text' && typeof next.text === 'string' && next.text.trim()) publicText.push(next.text);
        }
        const history = questionHistoryOf(toolName, part.output, resumedAnswers.get(toolCallId), publicText.join('\n\n'));
        blocks.push({
          type: 'question',
          key: `${key}:question`,
          toolName,
          title,
          runId: null,
          // The call it folds, so a card refused here as no longer waiting
          // keeps saying so once the history is read again (`kcxz.38`, R2).
          toolCallId: stringOf(part.toolCallId),
          question: folded,
          ...(history ? { history } : {}),
          ...(stale ? { stale: true } : {}),
        });
      }
      const card = recordOf(recordOf(part.output).card);
      if (card.kind === 'heygen-consent') {
        // Native history can retain only kind/id. Rebuild the opaque browser
        // reference from this same result's public summary, never a provider URL.
        const summary = recordOf(recordOf(part.output).summary);
        const context = summary.untrustedData === undefined ? summary : recordOf(recordOf(summary.untrustedData).value);
        if (context.handle === card.id) pushConsentCard({kind: card.kind, id: card.id, threadId: context.ownerThreadId, name: context.name, expiresAt: context.expiresAt}, key);
        return;
      }
      if (card.kind === 'clip-preproduction') {
        // The generic adapter's stored card retains only kind/id; recover opaque
        // read context from its owned public summary when the data-part is absent.
        const summary = recordOf(recordOf(recordOf(recordOf(part.output).summary).untrustedData).value);
        const context = summary.pilotId === card.id ? { id: card.id, pieceId: summary.pieceId, threadId: summary.threadId } : card;
        pushClipCard(context, key);
        return;
      }
      // The connect card itself rides in its `data-channel-connect` part; the
      // output names only its platform, so it adds nothing (`kcxz.19`).
      if (card.kind === 'channel-connect') {
        if (!drawnConnects.has(String(card.id))) {
          blocks.push({ type: 'done', key, toolName, title });
        }
        return;
      }
      // The key card rides in its `data-secret` part the same way (`kcxz.20`).
      if (card.kind === 'secret') {
        if (!parts.some((one) => one.type === SECRET_PART_TYPE)) {
          blocks.push({ type: 'done', key, toolName, title });
        }
        return;
      }
      const legacyDraftId = toolName === 'video_edit' && recordOf(part.output).ok === true && card.kind === 'media' && card.id === 'library' && !card.videoDraftId && !card.videoJobId
        ? stringOf(recordOf(part.input).draftId) : null;
      const artifactCard = legacyDraftId && WORK_ID.test(legacyDraftId) ? {...card, videoDraftId: legacyDraftId} : card;
      if (!pushArtifact(artifactOf(artifactCard.kind, artifactCard), key) && !folded) {
        if (!title && NATIVE_AUTONOMY_TOOLS.has(toolName)) return;
        blocks.push({ type: 'done', key, toolName, title, ...(stale ? { stale: true } : {}) });
      }
    }
  });

  return blocks;
};

/**
 * One folded line per question card across the conversation (`kcxz.38`,
 * release check P3-a). A card answered from further up gets its output in the
 * message that takes the stream (`continuedCallChunk`), so until a reload the
 * same call is in two messages: the card where it was asked, folded into
 * «отвечено», and a line read from its answer's counts at the bottom. After a
 * reload the history merges them into one. The first block of a call (by
 * `toolCallId`, or by card id) stays; a later answered line of it goes. A
 * live card (`runId` set) is never dropped.
 */
export const withoutRepeatedQuestionLines = (
  perMessage: readonly AgentBlock[][]
): AgentBlock[][] => {
  const historyKey = (block: Extract<AgentBlock, { type: 'question' }>) => block.toolCallId
    ? JSON.stringify([block.toolCallId, block.question.cardId ?? block.question.text])
    : block.question.cardId ? `card:${block.question.cardId}` : null;
  // Confirmation is durable even if generation later fails. Prefer it over
  // an older waiting copy, including across different messages in the chat.
  const confirmedWritingCards = new Set(perMessage.flatMap(blocks => blocks.flatMap(block =>
    block.type === 'question' && block.question.kind === 'writing-settings' && block.question.cardId && block.writingConfirmed
      ? [block.question.cardId] : [])));
  const drawnWritingCards = new Set<string>();
  const histories = new Map<string, AgentQuestionHistory>();
  for (const blocks of perMessage) for (const block of blocks) {
    if (block.type !== 'question' || !block.history) continue;
    const key = historyKey(block);
    if (key) histories.set(key, { ...histories.get(key), ...block.history });
  }
  const seen = new Set<string>();
  return perMessage.map((blocks) => blocks.map(block => {
    if (block.type !== 'question') return block;
    const key = historyKey(block), history = key ? histories.get(key) : undefined;
    return history ? { ...block, history } : block;
  }).filter((block) => {
    if (block.type !== 'question') return true;
    if (block.question.kind === 'writing-settings' && block.question.cardId && confirmedWritingCards.has(block.question.cardId)) {
      if (!block.writingConfirmed || drawnWritingCards.has(block.question.cardId)) return false;
      drawnWritingCards.add(block.question.cardId);
      return true;
    }
    const keys = [block.toolCallId ? `call:${block.toolCallId}` : null,
      block.question.cardId ? `card:${block.question.cardId}` : null].filter((key): key is string => key !== null);
    const repeat = block.runId === null && keys.some((key) => seen.has(key));
    for (const key of keys) seen.add(key);
    return !repeat;
  }));
};

/** The artifacts of a whole conversation, latest last. */
export const artifactsOf = (
  messages: readonly AgentMessage[],
  draftDestinationIds: ReadonlySet<string> = NOTHING_REMOVED
): AgentArtifact[] =>
  messages.flatMap((message) =>
    message.role === 'assistant'
      ? readMessageBlocks(message, [], NOTHING_REMOVED, [], draftDestinationIds).flatMap((block) =>
          block.type === 'artifact' ? [block.artifact] : block.type === 'clip-preproduction'
            ? [{kind: 'piece' as const, id: block.preproduction.pieceId, title: null, code: null,
              data: {pieceId: block.preproduction.pieceId, clipPilotId: block.preproduction.id, clipThreadId: block.preproduction.threadId}}] : []
        )
      : []
  );

/** Historical native output nominates candidates; a current org-scoped profile read must still verify their type. */
export const draftDestinationCandidatesOf = (messages: readonly AgentMessage[], actorId: string, organizationId: string): string[] => {
  if (!actorId || !organizationId) return [];
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts as unknown as Part[]) {
      if (toolNameOfPart(part) !== 'campaign_draft_destination_create' || part.state !== 'output-available') continue;
      const output = recordOf(part.output);
      if (output.ok !== true || output.capability !== 'campaign.draft_destination_create') continue;
      const summary = recordOf(output.summary);
      const value = recordOf(recordOf(summary.untrustedData).value ?? summary);
      const destination = recordOf(value.destination);
      const id = stringOf(destination.id);
      if (id && WORK_ID.test(id) && destination.version === 1 && destination.kind === 'draft' && destination.publishable === false &&
        destination.actorId === actorId && (destination.organizationId === undefined || destination.organizationId === organizationId)) ids.add(id);
    }
  }
  return [...ids].sort().slice(-24);
};

/** Remove only references independently verified as non-channel destinations, preserving saved content and all other choices. */
export const withoutDraftChannelRefs = (workspace: AgentWorkspaceV1 | null, ids: ReadonlySet<string>): AgentWorkspaceV1 | null => {
  if (!workspace || !ids.size) return workspace;
  const unsupported = (ref: {kind: string; id?: string} | null) => ref?.kind === 'channel' && !!ref.id && ids.has(ref.id);
  const artifacts = workspace.artifacts.filter(ref => !unsupported(ref));
  const activeArtifact = unsupported(workspace.activeArtifact) ? null : workspace.activeArtifact;
  const workContext = unsupported(workspace.workContext) ? null : workspace.workContext;
  return artifacts.length === workspace.artifacts.length && activeArtifact === workspace.activeArtifact && workContext === workspace.workContext
    ? workspace : {...workspace, artifacts, activeArtifact, workContext};
};

const NOTHING_REMOVED: ReadonlySet<string> = new Set();

/** `kind:id` of an artifact, as `removedArtifactsOf` names it. */
export const artifactKey = (artifact: {
  kind: string;
  id: string;
  data?: Readonly<Record<string, unknown>>;
  videoDraftId?: string;
  videoJobId?: string;
  clipPilotId?: string;
}) => {
  const clipPilotId = artifact.clipPilotId ?? stringOf(artifact.data?.clipPilotId);
  if (artifact.kind === 'piece' && clipPilotId) return `${artifact.kind}:${artifact.id}:clip:${clipPilotId}`;
  const jobId = artifact.videoJobId ?? stringOf(artifact.data?.videoJobId);
  const draftId = artifact.videoDraftId ?? stringOf(artifact.data?.videoDraftId);
  return artifact.kind === 'media' && (jobId || draftId)
    ? `${artifact.kind}:${artifact.id}:video:${jobId ?? ''}:${draftId ?? ''}`
    : `${artifact.kind}:${artifact.id}`;
};

/**
 * What the conversation deleted (kcxz.29, D6): a `<kind>_delete` action that
 * finished without a refusal removed the `<kind>` named by `<kind>Id` in its
 * arguments. The panel closes on it and its line stops offering to open it.
 */
export const removedArtifactsOf = (
  messages: readonly AgentMessage[]
): ReadonlySet<string> => {
  const removed = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts as unknown as Part[]) {
      const toolName = toolNameOfPart(part);
      const kind = toolName ? /^(.+)_delete$/.exec(toolName)?.[1] : undefined;
      if (!kind || !isArtifactKind(kind)) continue;
      if (part.state !== 'output-available' || refusalCode(part.output)) continue;
      const id = stringOf(recordOf(part.input)[`${kind}Id`]);
      if (id) removed.add(artifactKey({ kind, id }));
    }
  }
  return removed;
};

/**
 * The avatar this conversation made last and did not delete (review W3-18
 * F2): the one attached sample files go to unless the person picks another.
 * An avatar card left by a read (a proposal, the lines by hand) or by a
 * change to an existing avatar does not count — only `avatar_create`.
 */
export const createdAvatarOf = (
  messages: readonly AgentMessage[],
  removed: ReadonlySet<string> = NOTHING_REMOVED
): { id: string; name: string | null } | null => {
  let found: { id: string; name: string | null } | null = null;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts as unknown as Part[]) {
      if (toolNameOfPart(part) !== 'avatar_create') continue;
      if (part.state !== 'output-available' || refusalCode(part.output)) continue;
      const card = recordOf(recordOf(part.output).card);
      const id = card.kind === 'avatar' ? stringOf(card.id) : null;
      if (!id || removed.has(artifactKey({ kind: 'avatar', id }))) continue;
      found = { id, name: stringOf(recordOf(part.input).name) };
    }
  }
  return found;
};

/** A thread's name before the server gives one: the first words asked. */
export const provisionalTitle = (
  messages: readonly AgentMessage[]
): string | null => {
  const first = messages.find((message) => message.role === 'user');
  const text = ((first?.parts ?? []) as unknown as Part[])
    // An attached file's wrapper is not what the person asked (kcxz.18).
    .map((part) =>
      part.type === 'text' && !readAttachedText(String(part.text ?? ''))
        ? String(part.text ?? '')
        : ''
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
};

/* ---- Readers ---------------------------------------------------------------- */

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
