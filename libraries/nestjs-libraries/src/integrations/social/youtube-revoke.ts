import { BadGatewayException } from '@nestjs/common';

/** Google OAuth's project-wide revocation endpoint. Only explicit removal uses it. */
export async function revokeYouTubeToken(token: string): Promise<void> {
  try {
    // Keep credentials in the request body and bound the wait for Google. The
    // installed SDK's revokeToken puts the token in the URL.
    const response = await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 200) return;
  } catch {
    // Provider errors can contain credentials. Never return the raw error.
  }
  throw new BadGatewayException('Google access revocation could not be confirmed. Retry removal.');
}

// Only the OAuth server's structured response is evidence. A timeout, API
// quota error, disabled project or a string in a diagnostic is not revocation.
export function isInvalidGoogleGrant(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: { error?: string } } })?.response;
  return response?.status === 400 && response.data?.error === 'invalid_grant';
}
