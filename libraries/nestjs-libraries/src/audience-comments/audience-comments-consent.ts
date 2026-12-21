export interface CommentConsent {
  ai: boolean;
  telegram: boolean;
  agents: boolean;
  aiGrantedAt?: Date | null;
  telegramGrantedAt?: Date | null;
  agentsGrantedAt?: Date | null;
}

export function isCurrentGrant(createdAt: Date | null | undefined, grantedAt: Date | null | undefined): boolean {
  return !!createdAt && !!grantedAt && createdAt.getTime() >= grantedAt.getTime();
}

export function commentDraftAllowed(draft: { source: string; createdAt?: Date }, consent: CommentConsent): boolean {
  return draft.source === 'MANUAL_OWNER' || (
    ['AI_ON_DEMAND', 'AI_SEMI_AUTO'].includes(draft.source) && consent.ai && isCurrentGrant(draft.createdAt, consent.aiGrantedAt)
  );
}

export function commentViaAllowed(via: string | null | undefined, consent: CommentConsent): boolean {
  if (via === 'WEB_UI') return true;
  if (via === 'TELEGRAM') return consent.telegram;
  return false;
}

export function commentApprovalAllowed(draft: { approvedVia?: string | null; approvedAt?: Date | null }, consent: CommentConsent): boolean {
  if (draft.approvedVia === 'TELEGRAM') return consent.telegram && isCurrentGrant(draft.approvedAt, consent.telegramGrantedAt);
  return draft.approvedVia === 'WEB_UI';
}
