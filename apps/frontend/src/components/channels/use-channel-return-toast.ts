'use client';

import { useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { useToaster } from '@contentfactory/react/toaster/toaster';
import { channelsCopy, type ChannelsLocale } from './channels.copy';

export function useChannelReturnToast(
  locale: ChannelsLocale,
  reload: () => void,
  replaceUrl?: (cleanPath: string) => void
) {
  const searchParams = useSearchParams();
  const toaster = useToaster();
  const handledRef = useRef(false);

  useEffect(() => {
    if (handledRef.current) return;
    if (searchParams?.get('continue')) return;
    const added = searchParams?.get('added');
    const msg = searchParams?.get('msg');
    const precondition = searchParams?.get('precondition');
    if (!added && !msg && !precondition) return;
    handledRef.current = true;

    const t = channelsCopy[locale];
    if (precondition === 'true') {
      toaster.show(t.channelConnectPreconditionToast, 'warning');
    } else if (msg === 'Channel Updated') {
      toaster.show(t.channelReconnectedToast, 'success');
    } else if (msg === 'Channel Added' || (added && !msg)) {
      toaster.show(t.channelConnectedToast, 'success');
    } else if (msg) {
      toaster.show(msg, added ? 'success' : 'warning');
    }

    reload();

    if (typeof window !== 'undefined') {
      if (msg) {
        window.opener?.postMessage(
          {
            msg,
            success: Boolean(added),
          },
          '*'
        );
      }
      if (added) {
        window.opener?.postMessage(
          {
            msg: t.channelConnectedToast,
            success: true,
          },
          '*'
        );
      }
      if (window.opener) {
        window.close();
      }
    }

    const nextParams = new URLSearchParams(searchParams?.toString() ?? '');
    nextParams.delete('added');
    nextParams.delete('msg');
    nextParams.delete('precondition');
    nextParams.delete('onboarding');
    const qs = nextParams.toString();
    const currentPath =
      typeof window !== 'undefined' && window.location?.pathname
        ? window.location.pathname
        : '/channels';
    const cleanPath = `${currentPath}${qs ? `?${qs}` : ''}`;
    if (replaceUrl) {
      replaceUrl(cleanPath);
    } else if (
      typeof window !== 'undefined' &&
      typeof window.history?.replaceState === 'function'
    ) {
      window.history.replaceState(null, '', cleanPath);
    }
  }, [locale, reload, replaceUrl, searchParams, toaster]);
}
