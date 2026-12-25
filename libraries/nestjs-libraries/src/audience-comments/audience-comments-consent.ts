export interface CommentConsent {
  ai: boolean;
  aiGrantedAt?: Date | null;
}

export function isCurrentGrant(createdAt: Date | null | undefined, grantedAt: Date | null | undefined): boolean {
  return !!createdAt && !!grantedAt && createdAt.getTime() >= grantedAt.getTime();
}

export function commentDraftAllowed(draft: { source: string; createdAt?: Date }, consent: CommentConsent): boolean {
  return draft.source === 'MANUAL_OWNER' || (
    ['AI_ON_DEMAND', 'AI_SEMI_AUTO'].includes(draft.source) && consent.ai && isCurrentGrant(draft.createdAt, consent.aiGrantedAt)
  );
}

export function commentViaAllowed(via: string | null | undefined): boolean {
  return via === 'WEB_UI';
}
