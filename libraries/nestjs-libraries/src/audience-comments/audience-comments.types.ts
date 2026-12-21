export type CommentOperatingMode = 'MANUAL' | 'SEMI_AUTOMATIC' | 'AUTOMATIC';

export type CommentPolicyScopeType =
  | 'WORKSPACE_DEFAULT'
  | 'CHANNEL'
  | 'PUBLICATION';

export type CommentThreadStatus =
  | 'NEW'
  | 'WAITING_APPROVAL'
  | 'ANSWERED'
  | 'EXTERNALLY_ANSWERED'
  | 'SKIPPED'
  | 'ESCALATED'
  | 'ERROR';

export type CommentPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export type CommentCategory =
  | 'GENUINE_QUESTION'
  | 'APPRECIATION'
  | 'CONSTRUCTIVE_CRITICISM'
  | 'DISAGREEMENT'
  | 'CLARIFICATION_REQUEST'
  | 'CONTENT_SUGGESTION'
  | 'RESOURCE_REQUEST'
  | 'POTENTIAL_CUSTOMER'
  | 'COMPLAINT_REPUTATION'
  | 'SPAM_HARASSMENT'
  | 'AMBIGUOUS';

export type CommentMessageDirection =
  | 'INBOUND_VIEWER'
  | 'OUTBOUND_CF_MANUAL'
  | 'OUTBOUND_CF_ASSISTED'
  | 'OUTBOUND_CF_AUTO'
  | 'OUTBOUND_EXTERNAL_OWNER';

export type CommentRemoteState =
  | 'VISIBLE'
  | 'EDITED'
  | 'HIDDEN'
  | 'DELETED'
  | 'UNAVAILABLE';

export type CommentDraftSource =
  | 'MANUAL_OWNER'
  | 'AI_ON_DEMAND'
  | 'AI_SEMI_AUTO'
  | 'AI_AUTO';

export type CommentDraftStatus =
  | 'PROPOSED'
  | 'EDITED'
  | 'APPROVED'
  | 'SENDING'
  | 'SENT'
  | 'DISMISSED'
  | 'INVALIDATED_STALE'
  | 'FAILED'
  | 'UNCERTAIN';

export type CommentDeliveryStatus =
  | 'CLAIMED'
  | 'SENT'
  | 'FAILED'
  | 'UNCERTAIN'
  | 'RECONCILED_SENT'
  | 'RECONCILED_ABSENT';

export type CommentActionSource =
  | 'WEB_UI'
  | 'MCP'
  | 'TELEGRAM'
  | 'AUTO_WORKER';

export type CommentCapabilityBlockerCode =
  | 'supported'
  | 'unsupported_by_provider_api'
  | 'missing_permissions'
  | 'pending_provider_approval'
  | 'disconnected'
  | 'token_expired'
  | 'rate_limited'
  | 'temporary_failure'
  | 'policy_restricted_auto_reply'
  | 'not_applicable_channel_type';

export type CommentSyncTransport = 'WEBHOOK_AND_POLL' | 'POLL' | 'BOT_UPDATES' | 'MANUAL_ONLY' | 'NONE';

export type TelegramNotificationMode = 'IMMEDIATE' | 'DIGEST' | 'PRIORITY_ONLY' | 'OFF';

export interface CommentOperatingHoursRule {
  enabled: boolean;
  timeZone: string;
  startHour: number; // 0..23
  endHour: number; // 0..23
  daysOfWeek: number[]; // 0=Sun..6=Sat
}

export interface CommentPolicyRules {
  allowedTopics: string[];
  prohibitedTopics: string[];
  approvedLinks: string[];
  escalationKeywords: string[];
  toneInstructions?: string;
  maxReplyLength: number;
  maxAutoRepliesPerHour: number;
  maxAutoRepliesPerDay: number;
  maxAutoRepliesPerThread: number;
  minResponseDelaySeconds: number;
  maxResponseDelaySeconds: number;
  dailyAiBudgetUsd: number;
  monthlyAiBudgetUsd: number;
  replyToCategories: CommentCategory[];
  skipCategories: CommentCategory[];
  escalateCategories: CommentCategory[];
  allowIntentionalSilence: boolean;
  operatingHours?: CommentOperatingHoursRule;
  telegramNotifications: {
    mode: TelegramNotificationMode;
    chatId?: string;
    allowedTelegramUserIds: string[];
    quietHoursEnabled: boolean;
    quietHoursStartHour: number;
    quietHoursEndHour: number;
    digestHourUtc: number;
  };
  learning: {
    captureOwnerEdits: boolean;
    enabledRuleIds: string[];
    stylePreferences: string[];
    confirmedFactCorrections: string[];
  };
}

export const DEFAULT_COMMENT_ESCALATE_CATEGORIES: CommentCategory[] = [
  'COMPLAINT_REPUTATION',
  'POTENTIAL_CUSTOMER',
  'AMBIGUOUS',
];

export const DEFAULT_COMMENT_SKIP_CATEGORIES: CommentCategory[] = [
  'SPAM_HARASSMENT',
];

export const DEFAULT_COMMENT_REPLY_CATEGORIES: CommentCategory[] = [
  'GENUINE_QUESTION',
  'APPRECIATION',
  'CONSTRUCTIVE_CRITICISM',
  'DISAGREEMENT',
  'CLARIFICATION_REQUEST',
  'CONTENT_SUGGESTION',
  'RESOURCE_REQUEST',
];

export const DEFAULT_COMMENT_POLICY_RULES: CommentPolicyRules = {
  allowedTopics: [],
  prohibitedTopics: [],
  approvedLinks: [],
  escalationKeywords: [
    'суд',
    'юрист',
    'претензия',
    'возврат денег',
    'мошенник',
    'персональные данные',
    'gdpr',
    'договор',
    'оплата',
    'счёт',
    'счет',
    'invoice',
    'refund',
    'lawsuit',
    'legal',
    'complaint',
  ],
  toneInstructions: undefined,
  maxReplyLength: 600,
  maxAutoRepliesPerHour: 10,
  maxAutoRepliesPerDay: 40,
  maxAutoRepliesPerThread: 2,
  minResponseDelaySeconds: 120,
  maxResponseDelaySeconds: 900,
  dailyAiBudgetUsd: 5,
  monthlyAiBudgetUsd: 50,
  replyToCategories: DEFAULT_COMMENT_REPLY_CATEGORIES,
  skipCategories: DEFAULT_COMMENT_SKIP_CATEGORIES,
  escalateCategories: DEFAULT_COMMENT_ESCALATE_CATEGORIES,
  allowIntentionalSilence: true,
  operatingHours: {
    enabled: false,
    timeZone: 'Europe/Moscow',
    startHour: 9,
    endHour: 22,
    daysOfWeek: [1, 2, 3, 4, 5, 6, 0],
  },
  telegramNotifications: {
    mode: 'IMMEDIATE',
    allowedTelegramUserIds: [],
    quietHoursEnabled: false,
    quietHoursStartHour: 23,
    quietHoursEndHour: 8,
    digestHourUtc: 9,
  },
  learning: {
    captureOwnerEdits: true,
    enabledRuleIds: [],
    stylePreferences: [],
    confirmedFactCorrections: [],
  },
};

export interface CommentEffectivePolicy {
  organizationId: string;
  integrationId?: string;
  trackedPostId?: string;
  mode: CommentOperatingMode;
  dataRestricted?: boolean;
  aiAllowed?: boolean;
  telegramAllowed?: boolean;
  agentsAllowed?: boolean;
  aiGrantedAt?: Date | null;
  policyRevision: number;
  paused: boolean;
  globalPaused: boolean;
  channelPaused: boolean;
  publicationPaused: boolean;
  pauseReason?: string | null;
  enabledForAutoReply: boolean;
  activatedAt?: Date | null;
  sourceScope: CommentPolicyScopeType | 'DEFAULT';
  rules: CommentPolicyRules;
}

export interface CommentCapabilityMatrixEntry {
  provider: string;
  displayName: string;
  contentFormats: string[];
  applicable: boolean;
  supportsRead: boolean;
  supportsHistoricalBackfill: boolean;
  supportsThreads: boolean;
  supportsReply: boolean;
  supportsEditOwn: boolean;
  supportsDeleteOwn: boolean;
  supportsHideOrModerate: boolean;
  supportsAuthorIdentity: boolean;
  supportsManualMode: boolean;
  supportsSemiAutoMode: boolean;
  supportsAutoMode: boolean;
  autoModePolicyNote?: string;
  syncTransport: CommentSyncTransport;
  requiredPermissions: string[];
  reviewRequirement: string;
  quotaNotes: string;
  limitations: string[];
  fallbackWorkflow: string;
  defaultBlocker: CommentCapabilityBlockerCode;
  statusLabelRu: string;
}

export interface ResolvedChannelCommentCapabilities {
  integrationId: string;
  provider: string;
  dataRestricted?: boolean;
  aiAllowed?: boolean;
  telegramAllowed?: boolean;
  agentsAllowed?: boolean;
  aiGrantedAt?: Date | null;
  displayName: string;
  channelName: string;
  connected: boolean;
  readiness: CommentCapabilityBlockerCode;
  readinessReasonRu: string;
  availableModes: {
    MANUAL: { available: boolean; reasonRu?: string };
    SEMI_AUTOMATIC: { available: boolean; reasonRu?: string };
    AUTOMATIC: { available: boolean; reasonRu?: string };
  };
  matrix: CommentCapabilityMatrixEntry;
  missingPermissions: string[];
}

export interface CommentThreadContextSnapshot {
  version: 1;
  capturedAt: string;
  publication: {
    externalPostId: string;
    trackedPostId?: string | null;
    postId?: string | null;
    campaignId?: string | null;
    contentPieceId?: string | null;
    title?: string | null;
    caption?: string | null;
    transcript?: string | null;
    script?: string | null;
    visualContext?: string | null;
    format?: string | null;
    url?: string | null;
    reusedExistingTranscript: boolean;
  };
  campaign?: {
    id: string;
    name?: string | null;
    topic?: string | null;
    angle?: string | null;
    materialsSummary?: string | null;
  } | null;
  voice: {
    avatarId?: string | null;
    avatarName?: string | null;
    styleSummary?: string | null;
    toneInstructions?: string | null;
    channelWritingProfile?: Record<string, unknown> | null;
    channelEditorialProfile?: Record<string, unknown> | null;
    learnedRules: string[];
  };
  verifiedFacts: Array<{ id: string; statement: string }>;
  threadHistory: Array<{
    externalCommentId: string;
    direction: CommentMessageDirection;
    author: string;
    text: string;
    publishedAt: string;
    remoteState: CommentRemoteState;
  }>;
  previousOwnerReplies: string[];
  sourcesUsed: string[];
}

export interface CommentTriageResult {
  category: CommentCategory;
  secondaryCategories: CommentCategory[];
  priority: CommentPriority;
  sentiment: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | 'MIXED';
  isPotentialLead: boolean;
  leadScore: number;
  leadReason?: string;
  shouldReply: boolean;
  shouldSkip: boolean;
  shouldEscalate: boolean;
  escalationReason?: string;
  confidence: number;
  detectedInjection: boolean;
  detectedRiskFlags: string[];
}

export interface CommentGenerationResult {
  triage: CommentTriageResult;
  suggestedText: string | null;
  intentionalSilence: boolean;
  rationale: string;
  language: string;
  sourcesUsed: string[];
  warnings: string[];
  modelProvider: string;
  modelId: string;
  promptTokens: number | null;
  completionTokens: number | null;
  estimatedCostUsd: number | null;
}

export interface AudienceInsightsReport {
  generatedAt: string;
  totalThreads: number;
  unreadCount: number;
  unansweredCount: number;
  waitingApprovalCount: number;
  escalatedCount: number;
  leadCount: number;
  errorCount: number;
  frequentlyAskedQuestions: Array<{ topic: string; count: number; sampleThreadIds: string[]; sampleUrls: string[] }>;
  recurringProblems: Array<{ topic: string; count: number; sampleThreadIds: string[] }>;
  tutorialRequests: Array<{ topic: string; count: number; sampleThreadIds: string[] }>;
  discussionTopics: Array<{ topic: string; count: number; sampleThreadIds: string[] }>;
  confusingPublications: Array<{ externalPostId: string; postTitle: string | null; postUrl: string | null; count: number; threadIds: string[] }>;
  objectionsAndCriticism: Array<{ topic: string; count: number; sampleThreadIds: string[] }>;
  potentialCustomers: Array<{ threadId: string; integrationId: string; platform: string; author: string; excerpt: string; leadScore: number; reason: string | null; url: string | null }>;
  suggestedContentSubjects: Array<{ title: string; reason: string; sourceThreadIds: string[]; category: CommentCategory }>;
}

export interface CommentCalibrationReport {
  totalEvaluated: number;
  targetWindow: { min: number; max: number };
  readyForBroaderAutomation: boolean;
  approvedUnchanged: number;
  approvedWithEdits: number;
  dismissed: number;
  escalated: number;
  averageEditShare: number | null;
  topCorrectionPatterns: Array<{ pattern: string; count: number }>;
  pendingLearningSuggestions: Array<{
    id: string;
    integrationId: string;
    eventType: string;
    suggestedText: string | null;
    finalText: string | null;
    editShare: number | null;
    reason: string | null;
    createdAt: string;
  }>;
  appliedRules: Array<{
    id: string;
    integrationId: string;
    rule: Record<string, unknown>;
    createdAt: string;
  }>;
}

export const COMMENT_CATEGORY_LABELS_RU: Record<CommentCategory, string> = {
  GENUINE_QUESTION: 'Вопрос по теме',
  APPRECIATION: 'Благодарность и отзыв',
  CONSTRUCTIVE_CRITICISM: 'Конструктивная критика',
  DISAGREEMENT: 'Несогласие и возражение',
  CLARIFICATION_REQUEST: 'Уточнение',
  CONTENT_SUGGESTION: 'Идея для контента',
  RESOURCE_REQUEST: 'Запрос инструкции / ресурса',
  POTENTIAL_CUSTOMER: 'Потенциальный клиент',
  COMPLAINT_REPUTATION: 'Жалоба / риск репутации',
  SPAM_HARASSMENT: 'Спам / токсичность',
  AMBIGUOUS: 'Неоднозначный контекст',
};

export const COMMENT_MODE_LABELS_RU: Record<CommentOperatingMode, string> = {
  MANUAL: 'Ручной',
  SEMI_AUTOMATIC: 'Полуавтоматический',
  AUTOMATIC: 'Автоматический',
};

export const COMMENT_STATUS_LABELS_RU: Record<CommentThreadStatus, string> = {
  NEW: 'Новый',
  WAITING_APPROVAL: 'Ждёт согласования',
  ANSWERED: 'Отвечен',
  EXTERNALLY_ANSWERED: 'Отвечен на платформе',
  SKIPPED: 'Пропущен',
  ESCALATED: 'Эскалирован',
  ERROR: 'Ошибка доставки',
};

export function mergePolicyRules(
  ...layers: Array<Partial<CommentPolicyRules> | null | undefined>
): CommentPolicyRules {
  const base: CommentPolicyRules = {
    ...DEFAULT_COMMENT_POLICY_RULES,
    allowedTopics: [...DEFAULT_COMMENT_POLICY_RULES.allowedTopics],
    prohibitedTopics: [...DEFAULT_COMMENT_POLICY_RULES.prohibitedTopics],
    approvedLinks: [...DEFAULT_COMMENT_POLICY_RULES.approvedLinks],
    escalationKeywords: [...DEFAULT_COMMENT_POLICY_RULES.escalationKeywords],
    replyToCategories: [...DEFAULT_COMMENT_POLICY_RULES.replyToCategories],
    skipCategories: [...DEFAULT_COMMENT_POLICY_RULES.skipCategories],
    escalateCategories: [...DEFAULT_COMMENT_POLICY_RULES.escalateCategories],
    operatingHours: DEFAULT_COMMENT_POLICY_RULES.operatingHours
      ? { ...DEFAULT_COMMENT_POLICY_RULES.operatingHours }
      : undefined,
    telegramNotifications: {
      ...DEFAULT_COMMENT_POLICY_RULES.telegramNotifications,
      allowedTelegramUserIds: [
        ...DEFAULT_COMMENT_POLICY_RULES.telegramNotifications.allowedTelegramUserIds,
      ],
    },
    learning: {
      ...DEFAULT_COMMENT_POLICY_RULES.learning,
      enabledRuleIds: [...DEFAULT_COMMENT_POLICY_RULES.learning.enabledRuleIds],
      stylePreferences: [...DEFAULT_COMMENT_POLICY_RULES.learning.stylePreferences],
      confirmedFactCorrections: [
        ...DEFAULT_COMMENT_POLICY_RULES.learning.confirmedFactCorrections,
      ],
    },
  };

  for (const layer of layers) {
    if (!layer || typeof layer !== 'object') continue;
    if (Array.isArray(layer.allowedTopics)) base.allowedTopics = [...layer.allowedTopics];
    if (Array.isArray(layer.prohibitedTopics)) base.prohibitedTopics = [...layer.prohibitedTopics];
    if (Array.isArray(layer.approvedLinks)) base.approvedLinks = [...layer.approvedLinks];
    if (Array.isArray(layer.escalationKeywords)) base.escalationKeywords = [...layer.escalationKeywords];
    if (typeof layer.toneInstructions === 'string') base.toneInstructions = layer.toneInstructions;
    if (typeof layer.maxReplyLength === 'number') base.maxReplyLength = Math.max(80, Math.min(2000, layer.maxReplyLength));
    if (typeof layer.maxAutoRepliesPerHour === 'number') base.maxAutoRepliesPerHour = Math.max(0, Math.min(200, layer.maxAutoRepliesPerHour));
    if (typeof layer.maxAutoRepliesPerDay === 'number') base.maxAutoRepliesPerDay = Math.max(0, Math.min(1000, layer.maxAutoRepliesPerDay));
    if (typeof layer.maxAutoRepliesPerThread === 'number') base.maxAutoRepliesPerThread = Math.max(1, Math.min(10, layer.maxAutoRepliesPerThread));
    if (typeof layer.minResponseDelaySeconds === 'number') base.minResponseDelaySeconds = Math.max(0, Math.min(86400, layer.minResponseDelaySeconds));
    if (typeof layer.maxResponseDelaySeconds === 'number') base.maxResponseDelaySeconds = Math.max(base.minResponseDelaySeconds, Math.min(86400, layer.maxResponseDelaySeconds));
    if (typeof layer.dailyAiBudgetUsd === 'number') base.dailyAiBudgetUsd = Math.max(0, layer.dailyAiBudgetUsd);
    if (typeof layer.monthlyAiBudgetUsd === 'number') base.monthlyAiBudgetUsd = Math.max(0, layer.monthlyAiBudgetUsd);
    if (Array.isArray(layer.replyToCategories)) base.replyToCategories = [...layer.replyToCategories];
    if (Array.isArray(layer.skipCategories)) base.skipCategories = [...layer.skipCategories];
    if (Array.isArray(layer.escalateCategories)) base.escalateCategories = [...layer.escalateCategories];
    if (typeof layer.allowIntentionalSilence === 'boolean') base.allowIntentionalSilence = layer.allowIntentionalSilence;
    if (layer.operatingHours && typeof layer.operatingHours === 'object') {
      base.operatingHours = {
        ...(base.operatingHours ?? {
          enabled: false,
          timeZone: 'Europe/Moscow',
          startHour: 9,
          endHour: 22,
          daysOfWeek: [1, 2, 3, 4, 5, 6, 0],
        }),
        ...layer.operatingHours,
      };
    }
    if (layer.telegramNotifications && typeof layer.telegramNotifications === 'object') {
      base.telegramNotifications = {
        ...base.telegramNotifications,
        ...layer.telegramNotifications,
        allowedTelegramUserIds: Array.isArray(layer.telegramNotifications.allowedTelegramUserIds)
          ? [...layer.telegramNotifications.allowedTelegramUserIds]
          : base.telegramNotifications.allowedTelegramUserIds,
      };
    }
    if (layer.learning && typeof layer.learning === 'object') {
      base.learning = {
        ...base.learning,
        ...layer.learning,
        enabledRuleIds: Array.isArray(layer.learning.enabledRuleIds)
          ? [...layer.learning.enabledRuleIds]
          : base.learning.enabledRuleIds,
        stylePreferences: Array.isArray(layer.learning.stylePreferences)
          ? [...layer.learning.stylePreferences]
          : base.learning.stylePreferences,
        confirmedFactCorrections: Array.isArray(layer.learning.confirmedFactCorrections)
          ? [...layer.learning.confirmedFactCorrections]
          : base.learning.confirmedFactCorrections,
      };
    }
  }

  return base;
}
