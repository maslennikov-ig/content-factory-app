'use client';

import { ReactNode } from 'react';
import clsx from 'clsx';
import {
  Tab,
  TabList,
  TabPanel,
  Tabs,
} from '@contentfactory/react/choice/tabs';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { SuperadminMark } from '@contentfactory/frontend/components/ui/superadmin-mark';

export type SettingsSurfaceTab = Readonly<{
  value: string;
  label: string;
  /** Closed to this role; shown because the instance superadmin looks. */
  superadminOnly?: boolean;
}>;

export function SettingsSurface({
  tabs,
  value,
  onChange,
  navigationFooter,
  children,
}: {
  tabs: readonly SettingsSurfaceTab[];
  value: string;
  onChange: (value: string) => void;
  navigationFooter?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const primaryTabs = tabs.filter((tab) => !tab.superadminOnly);
  const superadminTabs = tabs.filter((tab) => tab.superadminOnly);
  const renderTab = (tab: SettingsSurfaceTab) => (
    <Tab
      key={tab.value}
      value={tab.value}
      className={clsx(
        'cf-control-h flex w-full items-center gap-[8px] rounded-[8px] px-[12px] text-start cf-label-md transition-colors duration-state',
        value === tab.value
          ? 'bg-cf-accent-soft text-cf-accent'
          : 'text-cf-ink-muted hover:bg-cf-surface-subtle hover:text-cf-ink'
      )}
    >
      <span className="block min-w-0 truncate">{tab.label}</span>
      {tab.superadminOnly && <SuperadminMark className="ms-auto" />}
    </Tab>
  );

  return (
    <Tabs value={value} onChange={onChange}>
      <div
        data-production-surface="settings-admin/settings"
        className="flex min-h-0 w-full flex-1 flex-col bg-cf-canvas text-cf-ink md:flex-row"
      >
        <nav
          aria-label={t('settings', 'Settings')}
          className="flex w-full shrink-0 flex-col border-b border-cf-border bg-cf-surface p-[16px] md:w-[240px] md:border-b-0 md:border-e"
        >
          <TabList
            orientation="vertical"
            aria-label={t('settings_sections', 'Settings sections')}
            className="flex flex-1 flex-col gap-[4px]"
          >
            {primaryTabs.map(renderTab)}
            {superadminTabs.length > 0 && (
              <>
                <div
                  className="my-[8px] border-t border-cf-border"
                  role="separator"
                />
                {superadminTabs.map(renderTab)}
              </>
            )}
          </TabList>
          {navigationFooter}
        </nav>
        <TabPanel
          value={value}
          className="flex min-w-0 flex-1 flex-col gap-[16px] overflow-auto bg-cf-canvas cf-page-pad"
        >
          {children}
        </TabPanel>
      </div>
    </Tabs>
  );
}
