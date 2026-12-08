'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import useSWR from 'swr';
import { Toggle } from '@contentfactory/react/form/toggle';
import { Hint } from '@contentfactory/react/layout/hint';
import { useToaster } from '@contentfactory/react/toaster/toaster';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { Progress } from '../ui/progress';
import { SettingsSection } from '@contentfactory/frontend/components/settings/settings-section';
import { settingsWordsFor } from '@contentfactory/frontend/components/settings/settings.copy';
import { useVariables } from '@contentfactory/react/helpers/variable.context';
import { isHiddenSettingsRow } from '../layout/hidden-upstream-surfaces';

interface EmailNotifications {
  sendSuccessEmails: boolean;
  sendFailureEmails: boolean;
  sendStreakEmails: boolean;
}

export const useEmailNotifications = () => {
  const fetch = useFetch();

  const load = useCallback(async () => {
    return (await fetch('/user/email-notifications')).json();
  }, []);

  return useSWR<EmailNotifications>('email-notifications', load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    revalidateOnMount: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
  });
};

const EmailNotificationsComponent = () => {
  const t = useT();
  const words = settingsWordsFor(useVariables().language).global;
  const fetch = useFetch();
  const toaster = useToaster();
  const { data, isLoading } = useEmailNotifications();

  const [localSettings, setLocalSettings] = useState<EmailNotifications>({
    sendSuccessEmails: true,
    sendFailureEmails: true,
    sendStreakEmails: true,
  });

  // Keep a ref to always have the latest state
  const settingsRef = useRef(localSettings);
  settingsRef.current = localSettings;

  // Sync local state with fetched data
  useEffect(() => {
    if (data) {
      setLocalSettings(data);
    }
  }, [data]);

  const updateSetting = useCallback(
    async (key: keyof EmailNotifications, value: boolean) => {
      // Use ref to get the latest state
      const currentSettings = settingsRef.current;
      const newData = {
        ...currentSettings,
        [key]: value,
      };

      // Update local state immediately
      setLocalSettings(newData);

      await fetch('/user/email-notifications', {
        method: 'POST',
        body: JSON.stringify(newData),
      });

      toaster.show(t('settings_updated', 'Settings updated'), 'success');
    },
    []
  );

  const handleSuccessEmailsChange = useCallback(
    (value: 'on' | 'off') => {
      updateSetting('sendSuccessEmails', value === 'on');
    },
    [updateSetting]
  );

  const handleFailureEmailsChange = useCallback(
    (value: 'on' | 'off') => {
      updateSetting('sendFailureEmails', value === 'on');
    },
    [updateSetting]
  );

  const handleStreakEmailsChange = useCallback(
    (value: 'on' | 'off') => {
      updateSetting('sendStreakEmails', value === 'on');
    },
    [updateSetting]
  );

  if (isLoading) {
    return (
      <SettingsSection layout="row">
        <Progress mode="indeterminate" label={t('loading', 'Loading...')} />
      </SettingsSection>
    );
  }

  const sectionTitle = t('email_notifications', 'Email Notifications');
  const successLabel = t('success_emails', 'Success Emails');
  const failureLabel = t('failure_emails', 'Failure Emails');
  const streakLabel = t('streak_emails', 'Streak Reminder Emails');

  return (
    <SettingsSection
      layout="row"
      title={sectionTitle}
      hintLabel={words.hintFor(sectionTitle)}
      hint={words.email}
    >
      <div className="flex flex-col gap-[12px]">
        <div className="flex flex-wrap items-center gap-[8px]">
          <Toggle
            checked={localSettings.sendSuccessEmails}
            label={successLabel}
            onChange={(checked) => updateSetting('sendSuccessEmails', checked)}
          />
          <Hint label={words.hintFor(successLabel)}>
            {t(
              'success_emails_description',
              'Receive email notifications when posts are published successfully'
            )}
          </Hint>
        </div>
        <div className="flex flex-wrap items-center gap-[8px]">
          <Toggle
            checked={localSettings.sendFailureEmails}
            label={failureLabel}
            onChange={(checked) => updateSetting('sendFailureEmails', checked)}
          />
          <Hint label={words.hintFor(failureLabel)}>
            {t(
              'failure_emails_description',
              'Receive email notifications when posts fail to publish'
            )}
          </Hint>
        </div>
        {!isHiddenSettingsRow('streak_emails') && (
          <div className="flex flex-wrap items-center gap-[8px]">
            <Toggle
              checked={localSettings.sendStreakEmails}
              label={streakLabel}
              onChange={(checked) => updateSetting('sendStreakEmails', checked)}
            />
            <Hint label={words.hintFor(streakLabel)}>
              {t(
                'streak_emails_description',
                'Receive email reminders when your posting streak is about to end'
              )}
            </Hint>
          </div>
        )}
      </div>
    </SettingsSection>
  );
};

export default EmailNotificationsComponent;
