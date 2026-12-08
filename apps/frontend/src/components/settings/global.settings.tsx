'use client';

import React, { useState } from 'react';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { useVariables } from '@contentfactory/react/helpers/variable.context';
import dynamic from 'next/dynamic';
import EmailNotificationsComponent from '@contentfactory/frontend/components/settings/email-notifications.component';
import ShortlinkPreferenceComponent from '@contentfactory/frontend/components/settings/shortlink-preference.component';
import AiProviderComponent from '@contentfactory/frontend/components/settings/ai-provider.component';
import { settingsWordsFor } from '@contentfactory/frontend/components/settings/settings.copy';
import { useUser } from '@contentfactory/frontend/components/layout/user.context';
import { isOrganizationAdmin } from '@contentfactory/nestjs-libraries/user/organization.roles';
import { isHiddenSettingsRow } from '../layout/hidden-upstream-surfaces';
import { Segmented } from '../ui/segmented';
import { SuperadminOnly } from '@contentfactory/frontend/components/ui/superadmin-mark';

type GlobalSettingsFilter = 'all' | 'ai' | 'media' | 'general';

const MetricComponent = dynamic(
  () => import('@contentfactory/frontend/components/settings/metric.component'),
  {
    ssr: false,
  }
);

export const GlobalSettings = () => {
  const t = useT();
  const user = useUser();
  const { language } = useVariables();
  const words = settingsWordsFor(language).global;
  const [section, setSection] = useState<GlobalSettingsFilter>('all');

  // `/settings/ai` and `/settings/ai/models` are both behind the ADMIN policy,
  // and this tab opens by default. Rendering the section for a member fired
  // both requests on open and answered a role refusal, so the refusal was the
  // first thing Settings did. The gate is the one Teams and Billing use.
  const isAdmin = isOrganizationAdmin(user?.role);
  const canSeeAiOrMedia = isAdmin || Boolean(user?.isSuperAdmin);
  const showGeneral =
    !canSeeAiOrMedia || section === 'all' || section === 'general';
  const showAiOrMedia =
    canSeeAiOrMedia &&
    (section === 'all' || section === 'ai' || section === 'media');
  const aiFilter =
    section === 'ai' ? 'ai' : section === 'media' ? 'media' : 'all';

  return (
    <div className="flex w-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-[12px] pb-[12px]">
        <h2 className="cf-heading-md text-cf-ink [text-wrap:balance]">
          {t('global_settings', 'Global Settings')}
        </h2>
        {canSeeAiOrMedia && (
          <Segmented
            wrap
            label={words.filterLabel}
            value={section}
            onChange={setSection}
            options={[
              { value: 'all', label: words.filters.all },
              { value: 'ai', label: words.filters.ai },
              { value: 'media', label: words.filters.media },
              { value: 'general', label: words.filters.general },
            ]}
          />
        )}
      </div>
      {showGeneral && (
        <>
          <MetricComponent />
          <EmailNotificationsComponent />
          {isAdmin && !isHiddenSettingsRow('shortlink_preference') && (
            <ShortlinkPreferenceComponent />
          )}
        </>
      )}
      {showAiOrMedia && isAdmin && (
        <AiProviderComponent sectionFilter={aiFilter} />
      )}
      {showGeneral &&
        user?.isSuperAdmin &&
        (!isAdmin || isHiddenSettingsRow('shortlink_preference')) && (
          <SuperadminOnly>
            <ShortlinkPreferenceComponent />
          </SuperadminOnly>
        )}
      {showAiOrMedia && !isAdmin && user?.isSuperAdmin && (
        <SuperadminOnly>
          <AiProviderComponent sectionFilter={aiFilter} />
        </SuperadminOnly>
      )}
    </div>
  );
};
