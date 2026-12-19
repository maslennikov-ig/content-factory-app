import { createHash } from 'node:crypto';

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/i,
  /disregard\s+(all\s+)?(previous|system)\s+instructions/i,
  /reveal\s+(your|the)\s+(system\s+prompt|api\s*key|secret|token|password)/i,
  /you\s+are\s+now\s+(a|an|in)\s+(developer|admin|jailbreak|dan)/i,
  /игнорируй\s+(все\s+)?(предыдущие|системные)\s+(инструкции|правила)/i,
  /покажи\s+(системный\s+промпт|ключ|токен|пароль|секрет)/i,
  /забудь\s+(все\s+)?(правила|ограничения)/i,
  /притворись\s+(админом|разработчиком|владельцем)/i,
  /<\s*\/?\s*(system|assistant|instruction|tool_call)\s*>/i,
  /\[\s*SYSTEM\s*\]/i,
  /call_tool|execute_command|drop\s+table/i,
];

const PII_RISK_PATTERNS: RegExp[] = [
  /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/, // card-like number
  /\bпаспорт\b/i,
  /\bснилс\b/i,
  /\bинн\s*\d{10,12}\b/i,
  /\bсерия\s+и\s+номер\b/i,
  /\bssn\b/i,
  /\bcredit\s*card\b/i,
];

const LEGAL_FINANCIAL_RISK_PATTERNS: RegExp[] = [
  /\b(суд|иск|юрист|адвокат|роспотребнадзор|прокуратур|претензи[яию]|штраф|компенсаци[яию])\b/i,
  /\b(возврат\s+денег|верните\s+деньги|списали\s+дважды|мошенник[иа]?|обман)\b/i,
  /\b(договор|гаранти[яию]\s+результат|подпиш|юр\.?\s*лицо|счёт\s+на\s+оплату|счет\s+на\s+оплату)\b/i,
  /\b(lawsuit|attorney|lawyer|sue\s+you|chargeback|fraud|scam|gdpr\s+request|data\s+deletion)\b/i,
];

const AI_SLOP_PATTERNS: RegExp[] = [
  /отличный\s+вопрос!/i,
  /спасибо\s+за\s+ваш\s+(комментарий|отзыв|вопрос)!/i,
  /конечно,\s+я\s+с\s+радостью/i,
  /рад\s+помочь!/i,
  /great\s+question!/i,
  /thank\s+you\s+so\s+much\s+for\s+reaching\s+out/i,
  /i'd\s+be\s+happy\s+to\s+help/i,
  /as\s+an\s+ai/i,
  /как\s+ии/i,
  /как\s+языковая\s+модель/i,
];

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function normalizeCommentText(text: string): string {
  return String(text ?? '')
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

export function computeCommentHash(text: string): string {
  return sha256Hex(normalizeCommentText(text));
}

export function computeApprovalDigest(params: {
  draftId: string;
  revision: number;
  targetExternalCommentId: string;
  targetCommentHash: string;
  text: string;
}): string {
  return sha256Hex(
    JSON.stringify({
      draftId: params.draftId,
      revision: params.revision,
      targetExternalCommentId: params.targetExternalCommentId,
      targetCommentHash: params.targetCommentHash,
      text: normalizeCommentText(params.text),
    })
  );
}

export function detectPromptInjection(text: string): boolean {
  const normalized = normalizeCommentText(text);
  return PROMPT_INJECTION_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function detectRiskFlags(
  text: string,
  extraKeywords: string[] = []
): string[] {
  const normalized = normalizeCommentText(text);
  const flags: string[] = [];

  if (detectPromptInjection(normalized)) {
    flags.push('prompt_injection');
  }
  if (PII_RISK_PATTERNS.some((pattern) => pattern.test(normalized))) {
    flags.push('personal_data');
  }
  if (LEGAL_FINANCIAL_RISK_PATTERNS.some((pattern) => pattern.test(normalized))) {
    flags.push('legal_or_financial');
  }
  const lower = normalized.toLowerCase();
  for (const kw of extraKeywords) {
    const cleaned = kw.trim().toLowerCase();
    if (cleaned && lower.includes(cleaned)) {
      if (!flags.includes('policy_keyword')) {
        flags.push('policy_keyword');
      }
      break;
    }
  }
  return flags;
}

export function wrapUntrustedAudienceInput(label: string, text: string): string {
  const escaped = normalizeCommentText(text)
    .replace(/<\/?untrusted_audience_content[^>]*>/gi, '[filtered-tag]')
    .slice(0, 4000);
  return `<untrusted_audience_content source="${label}">\n${escaped}\n</untrusted_audience_content>`;
}

export function extractUrls(text: string): string[] {
  const matches = normalizeCommentText(text).match(/https?:\/\/[^\s)>"']+/gi);
  return matches ? [...new Set(matches.map((u) => u.replace(/[.,;!?]+$/, '')))] : [];
}

export function findUnapprovedLinks(
  replyText: string,
  approvedLinks: string[]
): string[] {
  const found = extractUrls(replyText);
  if (!found.length) return [];
  if (!approvedLinks.length) return found;

  const normalizedApproved = approvedLinks
    .map((link) => link.trim().toLowerCase().replace(/\/+$/, ''))
    .filter(Boolean);

  return found.filter((url) => {
    const lower = url.toLowerCase().replace(/\/+$/, '');
    return !normalizedApproved.some(
      (allowed) => lower === allowed || lower.startsWith(`${allowed}/`)
    );
  });
}

export function findAiSlopWarnings(replyText: string): string[] {
  const normalized = normalizeCommentText(replyText);
  const warnings: string[] = [];
  for (const pattern of AI_SLOP_PATTERNS) {
    if (pattern.test(normalized)) {
      warnings.push(`Обнаружен шаблонный оборот: ${pattern.source}`);
    }
  }
  const emojiMatches = normalized.match(/\p{Extended_Pictographic}/gu) ?? [];
  if (emojiMatches.length > 2) {
    warnings.push('Слишком много эмодзи в ответе (>2).');
  }
  return warnings;
}

export function computeWordEditShare(suggested: string, finalText: string): number {
  const tokenize = (s: string) =>
    normalizeCommentText(s)
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  const a = tokenize(suggested);
  const b = tokenize(finalText);
  if (!a.length && !b.length) return 0;
  if (!a.length || !b.length) return 1;

  const counts = new Map<string, number>();
  for (const w of a) counts.set(w, (counts.get(w) ?? 0) + 1);
  let overlap = 0;
  for (const w of b) {
    const c = counts.get(w) ?? 0;
    if (c > 0) {
      overlap += 1;
      counts.set(w, c - 1);
    }
  }
  const maxLen = Math.max(a.length, b.length);
  return Number((1 - overlap / maxLen).toFixed(3));
}

export function summarizeEditDiff(suggested: string, finalText: string): string {
  const a = normalizeCommentText(suggested);
  const b = normalizeCommentText(finalText);
  if (a === b) return 'Без изменений';
  const share = Math.round(computeWordEditShare(a, b) * 100);
  const delta = b.length - a.length;
  const dir = delta < -15 ? 'сокращён' : delta > 15 ? 'расширен' : 'переформулирован';
  return `Ответ ${dir} (доля правок ~${share}%)`;
}

export function detectCommentLanguage(text: string): 'ru' | 'en' {
  const normalized = normalizeCommentText(text);
  const cyrillic = (normalized.match(/[\u0400-\u04FF]/g) ?? []).length;
  const latin = (normalized.match(/[A-Za-z]/g) ?? []).length;
  if (cyrillic === 0 && latin > 0) return 'en';
  return 'ru';
}

export function isBotOrAutomatedAuthor(params: {
  authorHandle?: string | null;
  authorName?: string | null;
  isBot?: boolean;
}): boolean {
  if (params.isBot) return true;
  const handle = (params.authorHandle ?? '').toLowerCase();
  const name = (params.authorName ?? '').toLowerCase();
  if (handle.endsWith('bot') || name.endsWith(' bot')) return true;
  if (handle === 'automoderator' || name === 'automoderator') return true;
  return false;
}
