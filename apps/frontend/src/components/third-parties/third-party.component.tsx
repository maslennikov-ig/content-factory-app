'use client';

import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import type { ThirdPartyHubV1 } from '@contentfactory/nestjs-libraries/3rdparties/thirdparty-hub.v1';
import { Button } from '@contentfactory/react/form/button';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { useUser } from '../layout/user.context';
import { ErrorState, SkeletonRows } from '../ui/surface';
import { useVideoAccessWords } from '../videos/video-access.copy';
import { videoHubReturnPathV1 } from '../videos/video-integration-hub.v1';
import { useIntegrationHubWords } from './integration-hub.copy';
import { ThirdPartyListComponent } from './third-party.list.component';

export const ThirdPartyComponent = () => {
  const t = useT();
  const fetch = useFetch();
  const user = useUser();
  const words = useIntegrationHubWords();
  const access = useVideoAccessWords();
  const [returnPath, setReturnPath] = useState<string | null>();
  const [connectionError, setConnectionError] = useState(false);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setReturnPath(
      query.getAll('videoReturn').length > 1
        ? null
        : videoHubReturnPathV1(query.get('videoReturn') ?? '/third-party')
    );
    setConnectionError(query.has('connectionError'));
  }, []);

  const { data: hub, error, isLoading, mutate } = useSWR<ThirdPartyHubV1>(
    user ? ['third-party-hub', user.orgId, user.id] : null,
    async () => {
      const response = await fetch('/third-party/hub');
      if (!response.ok) throw new Error('INTEGRATIONS_UNAVAILABLE');
      return response.json();
    },
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      revalidateIfStale: false,
      revalidateOnMount: true,
    }
  );

  const reload = () => { void mutate(); };

  return (
    <div className="flex w-full min-w-0 flex-col gap-[16px] p-[16px] text-cf-ink md:p-[24px]">
      {connectionError && (
        <p role="alert" className="cf-body-sm text-cf-danger">{access.loginFailed}</p>
      )}
      {returnPath === null && !isLoading && (
        <p role="alert" className="cf-body-sm text-cf-danger">{words.invalidReturn}</p>
      )}
      {returnPath && returnPath !== '/third-party' && (
        <a href={returnPath} className="self-start cf-body-sm text-cf-accent underline">
          {words.returnSaved}
        </a>
      )}
      {error ? (
        <ErrorState
          title={t('error', 'Error')}
          action={<Button variant="secondary" onClick={reload}>{t('refresh', 'Refresh')}</Button>}
        />
      ) : hub ? (
        <ThirdPartyListComponent hub={hub} returnPath={returnPath ?? null} reload={reload} />
      ) : (
        <SkeletonRows rows={2} label={t('loading', 'Loading')} />
      )}
    </div>
  );
};
