/**
 * The wire contract of the agent chat (`content-factory-next-kcxz.7`,
 * `kcxz.8`; spec §4.4, §6.2; ADR-0012 amendment §2).
 *
 * One file, importless on purpose: the screen (`apps/frontend`, `kcxz.10`)
 * cannot import a backend module, so it mirrors this file, and a guard in
 * `tests/` holds the mirror to it once the mirror exists. Everything the
 * browser reads from `POST /agent/chat` and the `/agent/threads` doors is
 * named here: the stream version, the part names, the card payloads, the
 * tool output, the refusal and error codes, the thread and history shapes.
 *
 * What is native and what is ours:
 *
 * - the stream is AI SDK UI v7 (`@mastra/ai-sdk` `handleChatStream`); tool
 *   parts `tool-<toolName>`, the approval request (`tool-approval-request`,
 *   UI state `approval-requested`) and `data-tool-call-suspended` for a
 *   question are Mastra's own;
 * - a card is a persisted `data-<kind>` part whose `data` carries the entity
 *   id, so a reloaded thread draws the same card and the panel beside the chat
 *   opens the product object itself; progress is `data-progress`, transient —
 *   streamed, never stored.
 */

/** The AI SDK UI stream contract. Pinned, never the library default. */
/** Video access V2 keeps media entity IDs and adds a versioned launch tool.
 * video_launch remains API V1; video_launch_v2 approval input binds
 * draftId/version/preflightId. The full snapshot is read through the actor door. */
export const AGENT_STREAM_VERSION = 'v7' as const;

/**
 * What the chat draws for a result, and the suffix of its `data-*` part.
 * `channel-connect` (`kcxz.19`) is drawn in the conversation itself — the
 * Telegram steps or the platform's button, which the person acts on — and
 * never opens beside the chat; so is `secret` (`kcxz.20`), the key field the
 * browser posts straight to the AI settings door. Every other kind is a thing
 * the panel opens.
 */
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

/** Validated selection scope only. Titles, prompts and content are read server-side. */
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

/** Per-chat writing defaults; they never change a channel or avatar. */
export type AgentWritingSelection = { channelId?: string; avatarId?: string };

/** Persistent references never copy product text, secrets or another user's history. */
export type AgentArtifactRef = {
  kind: Exclude<CardKind, 'channel-connect' | 'secret' | 'clip-preproduction' | 'heygen-consent'>;
  id: string;
  pieceId?: string;
  channelId?: string;
  adaptationId?: string;
  videoJobId?: string;
  videoDraftId?: string;
  videoPersonalConnectionId?: string;
  clipPilotId?: string;
};

export type AgentWorkspaceV1 = {
  version: 'assistant-workspace/v1';
  workContext: AgentWorkContextV1 | null;
  writingSelection?: AgentWritingSelection;
  artifacts: AgentArtifactRef[];
  activeArtifact: AgentArtifactRef | null;
};

/** The part name of a persisted card. */
export type CardPartType<K extends CardKind = CardKind> = `data-${K}`;
export const cardPartType = <K extends CardKind>(kind: K): CardPartType<K> =>
  `data-${kind}` as CardPartType<K>;

/** The transient progress part of a running capability. */
export const PROGRESS_PART_TYPE = 'data-progress' as const;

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

/**
 * Card payloads, by kind. `id` is always there: the card and the panel open
 * the object by it. Anything else is what the capability wrote in this call —
 * long texts are never repeated here, the screen reads them by id.
 */
export type AgentCardPayloads = {
  /** Only an opaque browser read handle; the one-use provider URL never enters model context. */
  'heygen-consent': {kind: 'heygen-consent'; id: string; threadId: string; name: string; expiresAt: string};
  campaign: {kind: 'campaign'; id: string};
  'clip-preproduction': {
    kind: 'clip-preproduction';
    id: string;
    pieceId: string;
    threadId: string;
  };
  workspace: { kind: 'workspace'; id: string };
  channels: { kind: 'channels'; id: string };
  piece: {
    kind: 'piece';
    id: string;
    title?: string;
    code?: string | null;
    /** Open questions the person answers on the piece (kcxz.29, D4). */
    questions?: number;
    voiceScoreSummary?: BrandVoiceFactScoreSummary | null;
  };
  /** `name`: what the person called it on the consent card (kcxz.29, D12). */
  avatar: { kind: 'avatar'; id: string; name?: string | null };
  /**
   * One adaptation (`kcxz.14`): `id` is the adaptation, `pieceId` its piece;
   * the panel draws the channel preview by these ids. `channel` and `variant`
   * come with a text written in this call (`variant` 1 is the first for the
   * channel, a repeat adaptation the next); no text rides here.
   */
  adaptation: {
    series?: { id: string; index: number; total: number };
    kind: 'adaptation';
    id: string;
    pieceId: string;
    channel?: { id: string; name: string; provider: string };
    variant?: number;
    voiceScoreSummary?: BrandVoiceFactScoreSummary | null;
  };
  /**
   * A plan slot (`kcxz.15`, spec §6.2 «Plan slot»): `id` is the adaptation,
   * `pieceId` its piece; `at` the ISO time it stands at (`null` — none), and
   * `state` where it stands. What the card shows beyond these (the local time,
   * «Отменить бронь») the screen reads by id; no text rides here.
   */
  plan: {
    kind: 'plan';
    id: string;
    pieceId: string;
    channel?: { id: string; name: string; provider: string };
    at?: string | null;
    state: PlanSlotState;
    voiceScoreSummary?: BrandVoiceFactScoreSummary | null;
  };
  /**
   * One channel (`kcxz.19`): the panel opens the channel's own screen by id
   * — its writing card, plan mode, posting times and recent posts.
   */
  channel: { kind: 'channel'; id: string; name?: string; provider?: string };
  /**
   * «Откуда идеи» (`kcxz.23`): the panel opens the subscriptions and the
   * leads' queue — the screen's own tab — so what the chat added, checked,
   * declined or took is seen there. `id` is always `leads`: there is one.
   */
  ideas: { kind: 'ideas'; id: string };
  /**
   * «Откуда факты» (`kcxz.24`): the panel opens the facts the product holds
   * true — the screen's own tab — so a fact the chat added, retracted or
   * brought back is seen there. `id` is always `facts`: there is one.
   */
  facts: { kind: 'facts'; id: string };
  /**
   * «Медиатека» (`kcxz.25`): the panel opens the workspace's media library —
   * the screen's own — newest first, so a picture the chat generated is the
   * first one there. `id` is always `library`: there is one.
   */
  media: { kind: 'media'; id: string; videoJobId?: string; videoDraftId?: string; pieceId?: string; videoPersonalConnectionId?: string };
  /**
   * Connecting a channel (`kcxz.19`, spec §6.2 «Channel connect»): `id` is
   * the platform (`telegram`, `linkedin`…). `flow` says what the card draws:
   * `telegram` — the onboarding's three steps (the bot as an admin,
   * `/connect <word>`, the channel appearing by itself), `oauth` — a button
   * that opens the platform's window, as «Каналы» does. The word, the nonce
   * and every token stay in the browser and the platform: none rides here.
   * `known` are the channels of that platform already there when the card was
   * made, so the card can tell the one that arrived; `since` (ISO) is when
   * it was made: only a channel created after it, within the card's window,
   * is credited (review W3-19 P3-3).
   */
  'channel-connect': {
    kind: 'channel-connect';
    id: string;
    provider: string;
    name: string;
    flow: ChannelConnectFlow;
    known: string[];
    since: string;
  };
  /**
   * The key card (`kcxz.20`, spec §1.5, §6.2 «Secret»): which field, never a
   * value. `id` is `workspace-key` or `search-key:<engine>`. The person types
   * the key into the card and the browser posts it to `POST /settings/ai`
   * itself; nothing about the key comes back into the conversation.
   */
  secret:
    | { kind: 'secret'; id: 'workspace-key'; field: 'workspace-key' }
    | {
        kind: 'secret';
        id: `search-key:${SecretSearchEngine}`;
        field: 'search-key';
        engine: SecretSearchEngine;
      };
};
/** The search engines whose key the key card takes (`kcxz.20`). */
export const SECRET_SEARCH_ENGINES = ['tavily', 'exa'] as const;
export type SecretSearchEngine = (typeof SECRET_SEARCH_ENGINES)[number];
/** How a platform is connected from the chat (`kcxz.19`). */
export const CHANNEL_CONNECT_FLOWS = ['telegram', 'oauth'] as const;
export type ChannelConnectFlow = (typeof CHANNEL_CONNECT_FLOWS)[number];
/**
 * Where a post stands in the plan: `reserve` — holds a time and goes out only
 * once confirmed; `scheduled` — queued, goes out by itself; `draft` — a draft
 * of a channel without a plan; `published` — already out; `error` — it was
 * sent and did not go out (the calendar's ERROR; review W2 F14).
 */
export const PLAN_SLOT_STATES = ['reserve', 'scheduled', 'draft', 'published', 'error'] as const;
export type PlanSlotState = (typeof PLAN_SLOT_STATES)[number];
export type AgentCardPayload<K extends CardKind = CardKind> =
  AgentCardPayloads[K];

/** `data-progress`: which capability runs and which stage it reached. */
export type AgentProgressPayload = {
  capability: string;
  /** The service event name, e.g. `intake-started`, `piece`, `done`. */
  stage: string;
};

/**
 * Question cards are `data-tool-call-suspended` parts (Mastra's own); their
 * `suspendPayload` is what the card draws. Every card the product can decide
 * for carries `canDecideForPerson: true`, and «Решите за меня» answers with
 * `{ [AGENT_DECIDE_FOR_PERSON_KEY]: true }` instead of the card's own key.
 */
export const AGENT_DECIDE_FOR_PERSON_KEY = 'decideForPerson' as const;

/**
 * The key a question card's id rides under (review W2 F3). The server adds it
 * to every question card it shows — the live `data-tool-call-suspended` part,
 * the stored transcript and the thread's `pending` list — as the fingerprint
 * of the card the call stopped on; the answer sends it back as
 * `AgentChatRequestV1.cardId`. The door recomputes the fingerprint of the
 * card that waits now from the payload Mastra keeps on the server and refuses
 * any other (`AGENT_RUN_NOT_PENDING`): an answer lands only on the card it
 * answers, never on a later card of the same call.
 */
export const AGENT_CARD_ID_KEY = 'cardId' as const;

/**
 * A selection card (`kcxz.12`): rows to keep, several at once — the facts at
 * the research pause of «Новый материал». `selected` is what the product
 * would keep by itself (the screen's defaults); the answer names the kept
 * rows by id under `answerKey`, or decides for the person.
 */
export type AgentSelectionQuestionPayload = {
  kind: 'selection';
  question: string;
  answerKey: string;
  options: Array<{
    id: string;
    label: string;
    selected: boolean;
    /** `confirmed`, `conflicting`, `unverified`… as the screen marks a row. */
    status?: string | null;
    /** The host of the row's source, when it has one. */
    source?: string | null;
    /** Complete proposal text; private signed continuation stays server-side. */
    preview?: { before: string; after: string; reason?: string; target?: 'title' | 'text' };
  }>;
  canDecideForPerson: boolean;
  /** Complete candidate; accept all options or decline them together. */
  fullPreview?: { title: string | null; text: string };
  /** `AGENT_CARD_ID_KEY`: added by the server to the card it shows. */
  cardId?: string;
};

/**
 * A consent card that names its answer key (`kcxz.14`): writing into a
 * channel on autopilot, where the post would go out by itself (spec §1.4).
 * Answer `{ [answerKey]: true | false }`; no «Решите за меня».
 */
export type AgentConsentQuestionPayload = {
  kind: 'consent';
  /** What is consented to; `autopilot` — writing into an autopilot channel. */
  subject: 'autopilot';
  question: string;
  answerKey: string;
  canDecideForPerson: false;
  channel: { id: string; name: string; provider: string } | null;
  /** `AGENT_CARD_ID_KEY`: added by the server to the card it shows. */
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
 * The adaptation interview card (`kcxz.14`): questions for one channel, each
 * with the suggested answer (`null` — we ask for the person's words), finite
 * options and why it is asked. The answer is
 * `{ answers: [{ key, text, origin: 'person' | 'confirmed' }], decideKeys }`
 * — «Так и есть» is `confirmed` with the suggested text, a question given to
 * us goes in `decideKeys` — or `{ [AGENT_DECIDE_FOR_PERSON_KEY]: true }` for
 * all of them.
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
  /** `AGENT_CARD_ID_KEY`: added by the server to the card it shows. */
  cardId?: string;
};

/** Exact domain-owned questions. Partial answers live in the native tool checkpoint. */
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
 * Codes a capability or the per-call hooks answer with instead of a result.
 * The model reads them as the tool's output and tells the person; the screen
 * may draw the Error card from the same code.
 */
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
  /**
   * The person said «Да» to a post whose text (or picture, or the number of
   * posts a mode applies to) is no longer what the card showed; nothing ran
   * (review W2 F4). The model shows the card again.
   */
  'APPROVAL_CONTENT_CHANGED',
  /**
   * A check or a rewrite of a text whose card of proposed changes still
   * waits in the conversation; nothing ran or was spent (`kcxz.32`, N2). The
   * model points the person at the open card.
   */
  'PROPOSAL_CARD_OPEN',
  /**
   * MCP only (`kcxz.49`): the confirmation code of a «Да» asked in the
   * conversation does not fit this call (used, expired, other arguments, a
   * changed post), or its store did not answer; nothing ran. The web chat
   * never sees them: it asks on cards.
   */
  'CONFIRMATION_INVALID',
  'CONFIRMATION_UNAVAILABLE',
] as const;
export type CapabilityRefusalCode = (typeof CAPABILITY_REFUSAL_CODES)[number];

/**
 * The output of every registry tool (`tool-<name>` part, `output`). A service
 * refusal keeps the service's own code (`PIECE_ERROR_CODES`,
 * `VOICE_ERROR_CODES`), so `code` is wider than the list above.
 */
export type AgentToolOutput =
  | {
      ok: true;
      capability: string;
      summary: unknown;
      card?: { kind: CardKind; id: string };
    }
  | { ok: false; code: string; reason: string };

/**
 * What the stream's `error` part carries in `errorText`: one of these codes,
 * never a message, a stack or a path (premortem S6).
 */
export const AGENT_ERROR_CODES = [
  /** Anything not named below. */
  'AGENT_FAILED',
  /** A native step ended without a complete executable tool call. */
  'AGENT_TASK_OPERATION_FAILED',
  /** The workspace has no model key in the chosen mode. */
  'AI_PROVIDER_UNAVAILABLE',
  /** The model provider requires available credits or a higher key limit. */
  'AI_PROVIDER_PAYMENT_REQUIRED',
  /** The included allowance of the month is spent. */
  'AI_ALLOWANCE_EXHAUSTED',
  /** The provider refused for load or rate; trying later helps. */
  'AI_PROVIDER_BUSY',
  /** The provider did not answer in time. */
  'AI_PROVIDER_TIMEOUT',
  /**
   * The provider refused the request itself — unknown model, invalid key, a
   * setting it does not take; trying again changes nothing (kcxz.29, D9).
   */
  'AI_PROVIDER_REJECTED',
  /**
   * The provider refused the step that carried the message's pictures: the
   * model does not take pictures, or not this one (review W4-25 vision F5).
   * Sending the message without the picture works.
   */
  'AGENT_PICTURE_NOT_SEEN',
  /** A safety processor stopped the turn (e.g. a key shape in the input). */
  'AGENT_BLOCKED',
  /**
   * The answer was for an approval or a question that is no longer open —
   * already answered (another tab), finished, or being answered right now.
   * Also a door refusal (HTTP 409) before any stream.
   */
  'AGENT_RUN_NOT_PENDING',
  /** The saved domain object changed after its questions were shown. */
  'AGENT_QUESTION_STALE',
] as const;
export type AgentErrorCode = (typeof AGENT_ERROR_CODES)[number];

/** Codes the `/agent` doors answer as HTTP errors, before any stream. */
export const AGENT_DOOR_ERROR_CODES = [
  /** The body is not one message, one approval answer or one resume. */
  'AGENT_BAD_REQUEST',
  /** The thread, the run or the tool call belongs to somebody else. */
  'AGENT_NOT_YOURS',
  /** `ai_rate_limited` is the throttler's own code, shared with `/copilot`. */
  'ai_rate_limited',
] as const;
export type AgentDoorErrorCode = (typeof AGENT_DOOR_ERROR_CODES)[number];

/*
 * Attachments of a message (`POST /agent/chat` file parts; correctness review
 * W1 F2). The server takes a file only inline — a `data:` URL of one of these
 * media types within these sizes — and never a link it would have to fetch.
 * Text files are decoded, key shapes redacted, and handed to the model as
 * untrusted data (`uploaded-file`); pictures go to the model as they are.
 */
export const AGENT_ATTACHMENT_MEDIA_TYPES = [
  'text/plain',
  'text/markdown',
  'application/json',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;
export type AgentAttachmentMediaType =
  (typeof AGENT_ATTACHMENT_MEDIA_TYPES)[number];
/** The text half: decoded and read as words, never as a picture. */
export const AGENT_TEXT_ATTACHMENT_MEDIA_TYPES = [
  'text/plain',
  'text/markdown',
  'application/json',
] as const;
export const AGENT_ATTACHMENT_MAX_FILES = 5;
/** One picture, decoded: 5 MB. */
export const AGENT_ATTACHMENT_MAX_BYTES = 5242880;
/**
 * One text file, decoded: 256 KB — about 60 thousand tokens, already more than
 * one turn should read. A bigger export is cut down before it is attached.
 */
export const AGENT_TEXT_ATTACHMENT_MAX_BYTES = 262144;
/** Every attachment of one message together, decoded: 10 MB. */
export const AGENT_ATTACHMENTS_TOTAL_MAX_BYTES = 10485760;

/*
 * Samples attached in the chat (`kcxz.18`). A sample file or a Telegram
 * `result.json` never passes through the model: the composer uploads it from
 * the browser straight to the avatar screen's door (`POST
 * /content-intelligence/voice/samples/files`, the same request the samples
 * screen sends) and the message carries only this receipt — what went to which
 * avatar and how many texts were accepted. The door turns it into a text part
 * the model reads as untrusted data (file names are the person's), and a
 * reloaded thread shows it as the files' line.
 */
export const AGENT_SAMPLES_PART_TYPE = 'data-avatar-samples' as const;
/** Files of one upload: `VOICE_SAMPLE_FILE_LIMITS.maxFilesPerBatch`. */
export const AGENT_SAMPLES_MAX_FILES = 10;
/** Distinct refusal reasons a receipt names, each with its count. */
export const AGENT_SAMPLES_MAX_REASONS = 20;
export type AgentSamplesUploadV1 = {
  /** The avatar the texts went to; `null` — the workspace default (or none yet). */
  avatarId: string | null;
  /** The file names, as the person's browser named them. */
  files: string[];
  /** Texts added to the avatar's samples. */
  accepted: number;
  /** Texts or files not taken, by the door's reason (`DUPLICATE`, `TOO_SHORT`…). */
  refused: Array<{ reason: string; count: number }>;
  /** A Telegram export: posts taken of those that could be. */
  telegram: Array<{ name: string; selected: number; eligible: number }>;
};

/*
 * Pictures attached in the chat (`kcxz.25`). A picture never passes through
 * the chat door or the model: the composer uploads it from the browser to the
 * media library itself (`POST /media/upload-simple`, the request the library
 * screen sends) and the message carries only this receipt — the library ids,
 * the names and the types. The door checks every id is a live item of the
 * caller's workspace and that the role may upload, then hands the receipt to
 * the model as untrusted data (the names are the person's); the agent puts a
 * picture on a post with `adaptation.image` by its id.
 */
export const AGENT_MEDIA_PART_TYPE = 'data-media-upload' as const;
/** Pictures of one message: the chat's own attachment count. */
export const AGENT_MEDIA_MAX_FILES = 5;
/** The pictures the composer sends to the library: the chat's own image types. */
export const AGENT_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;
export type ChatPictureType = (typeof AGENT_MEDIA_TYPES)[number];
export type LibraryUploadReceiptV1 = {
  media: Array<{
    /** The library item's id (`Media.id`). */
    id: string;
    /** The file name, as the person's browser named it. */
    name: string;
    type: ChatPictureType;
  }>;
};

/**
 * Answers one approval request may carry (correctness review W1 F4). Mastra
 * resumes each answer as its own leg; the door splits the turn's step cap
 * between them, so one billed `agent` operation never runs more than
 * `CONDUCTOR_MAX_STEPS` model steps however many cards it answers. All
 * answers of one request belong to one run — the cards of one step.
 */
export const AGENT_APPROVALS_PER_REQUEST = 3;

/**
 * `POST /agent/chat`. Only these keys are read; everything else the agent
 * runs with is built by the server (premortem S5).
 *
 * - a message: `messages` ends with the new user message;
 * - an approval answer: `messages` ends with the assistant message whose tool
 *   part is `approval-responded` (what `addToolApprovalResponse` produces);
 * - a question answer: `runId` + `toolCallId` + `cardId` + `resumeData`
 *   (from `data-tool-call-suspended` or the thread's `pending` list). Without
 *   `toolCallId` the run must have exactly one open question; `cardId` is the
 *   card's `AGENT_CARD_ID_KEY` and is required (review W2 F3).
 *
 * Only the last message is used: the thread's history is the server's. A user
 * message carries text parts and inline file parts (see the attachment limits
 * above); an approval message at most `AGENT_APPROVALS_PER_REQUEST` answers.
 */
export type AgentChatRequestV1 = {
  /** Absent: the server opens a new thread and names it in the response. */
  threadId?: string;
  /** Absent preserves the saved selection; null explicitly clears it. */
  workContext?: AgentWorkContextV1 | null;
  messages: unknown[];
  runId?: string;
  toolCallId?: string;
  /** The answered card's `AGENT_CARD_ID_KEY`, as the card carried it. */
  cardId?: string;
  resumeData?: Record<string, unknown>;
};

/**
 * The approval request on the stream (`tool-approval-request`) carries
 * `reason`: what will happen and to what, written by the server from the
 * stored call and the workspace (e.g. «Удалить заготовку cnt-03 «Про
 * созвоны» вместе с её адаптациями»). AI SDK UI puts it on the tool part as
 * `approval.requestReason`. It reaches the browser only, never the model.
 */
/** 700 since kcxz.45: a «Не надо» card names each of up to ten leads. */
export const AGENT_APPROVAL_SUMMARY_MAX = 700;

/**
 * Request header of every `/agent` door: the browser's IANA time zone
 * (`Intl.DateTimeFormat().resolvedOptions().timeZone`), the zone the screens
 * read and write times in. Taken only when `Intl` knows it; else the
 * person's saved offset, else UTC.
 */
export const AGENT_TIMEZONE_HEADER = 'x-agent-timezone' as const;

/** Response header of `POST /agent/chat` naming the thread it wrote to. */
export const AGENT_THREAD_HEADER = 'x-agent-thread-id' as const;
/** A refused chat request never reached its native run (`1`); no absence-based inference. */
export const AGENT_NOT_STARTED_HEADER = 'x-agent-not-started' as const;

export type AgentThreadV1 = {
  chatMode?: import('../conductor/chat-mode').AgentChatMode;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  forkedFromThreadId?: string | null;
  forkedFromMessageId?: string | null;
};

/** `GET /agent/threads` — the caller's own threads, newest first. */
export type AgentThreadListV1 = { threads: AgentThreadV1[] };

/**
 * An approval card or a question card still waiting for the person, read from
 * storage (`listSuspendedRuns`), so a reload — even after a restart — redraws
 * it and answers it by `runId`.
 */
export type AgentPendingRunV1 = {
  runId: string;
  toolCallId: string | null;
  toolName: string | null;
  kind: 'approval' | 'question';
  /** Approval only: the arguments that will run on «Да». */
  args?: unknown;
  /**
   * Approval only: what and where, in the caller's language, from the stored
   * arguments — the same words the live card showed as `requestReason`.
   */
  summary?: string | null;
  /**
   * Question only: what the card shows (`suspendSchema` of the capability),
   * without what only the server continues with (a snapshot key, a signed
   * proposal), and with the card's `AGENT_CARD_ID_KEY`.
   */
  suspendPayload?: unknown;
};

/**
 * `GET /agent/threads/:id` — the thread, its messages as AI SDK UI v7
 * messages (the `useChat` initial messages), and what still waits.
 */
export type AgentThreadExecutionV1 = {
  requestId: string | null;
  runId?: string;
  state: 'running' | 'settled' | 'unknown';
  /** Settled means no started work remains; it does not imply a successful write. */
  outcome?: 'completed' | 'failed' | 'interrupted';
  /** Safe product code, preserved after native replay expires. */
  errorCode?: AgentErrorCode;
};

export type AgentThreadHistoryV1 = {
  thread: AgentThreadV1;
  messages: unknown[];
  pending: AgentPendingRunV1[];
  /** Absent in histories produced before assistant-workspace/v1. */
  workspace?: AgentWorkspaceV1;
  /** Absent for threads that have never started a tracked request. */
  execution?: AgentThreadExecutionV1;
  /** UI acceptance receipts; native Session/workflow owns execution. */
  signalReceipts?: Array<{ id: string; text: string; kind: string; durability: 'native' | 'process'; state?: 'unknown' }>;
};

/** `PATCH /agent/threads/:id`. */
export type AgentThreadRenameV1 = { title: string };
export const AGENT_THREAD_TITLE_MAX = 120;

/** Voice dictation in composer (`content-factory-next-bxeb.1`, `@mastra/core/voice`). */
export const AGENT_VOICE_MEDIA_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
] as const;
export type AgentVoiceMediaType = (typeof AGENT_VOICE_MEDIA_TYPES)[number];
/** Maximum single voice note size: 15 MB. */
export const AGENT_VOICE_MAX_BYTES = 15728640;

/** Background task and notification statuses (`content-factory-next-bxeb.4`). */
export const AGENT_NOTIFICATION_STATUSES = [
  'pending',
  'dispatched',
  'seen',
  'dismissed',
] as const;
export type AgentNotificationStatus =
  (typeof AGENT_NOTIFICATION_STATUSES)[number];

export type AgentNotificationItemV1 = {
  id: string;
  threadId: string | null;
  title: string;
  message: string;
  status: AgentNotificationStatus;
  source: string;
  createdAt: string;
};

export type AgentBackgroundTaskItemV1 = {
  taskId: string;
  threadId: string | null;
  description: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out';
  startedAt: string;
  completedAt: string | null;
  error?: string | null;
};
