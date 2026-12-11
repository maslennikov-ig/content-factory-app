'use client';

import '@neynar/react/dist/style.css';
import React, { FC, useCallback, useEffect, useState } from 'react';
import { Web3ProviderInterface } from '@contentfactory/frontend/components/launches/web3/web3.provider.interface';
import { useTelegramConnect } from '@contentfactory/frontend/components/launches/web3/providers/use-telegram-connect';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { useModals } from '@contentfactory/frontend/components/layout/new-modal';
import { Input } from '@contentfactory/react/form/input';
import { Button } from '@contentfactory/react/form/button';
import { Tab, TabList, TabPanel, Tabs } from '@contentfactory/react/choice/tabs';
import copy from 'copy-to-clipboard';
import { useToaster } from '@contentfactory/react/toaster/toaster';
import { useVariables } from '@contentfactory/react/helpers/variable.context';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';

type TelegramBusinessConnectionItem = {
  businessConnectionId: string;
  telegramUserId: string;
  telegramUsername: string | null;
  displayName: string;
  canManageStories: boolean;
  canReply: boolean;
  isEnabled: boolean;
  boundIntegrationId: string | null;
};

/**
 * The connect word, the polling and the 15-minute deadline live in
 * `useTelegramConnect` (2q28.6), shared with the channel step of «С чего
 * начать»; this dialog also connects Telegram Business Stories (native bot
 * connection or external Story Relay).
 */
export const TelegramProvider: FC<Web3ProviderInterface> = (props) => {
  const { onComplete, onConnected, nonce } = props;
  const { telegramBotName } = useVariables();
  const fetch = useFetch();
  const modals = useModals();
  const toaster = useToaster();
  const t = useT();

  const [tab, setTab] = useState<'channel' | 'business'>('channel');
  const [connections, setConnections] = useState<TelegramBusinessConnectionItem[]>([]);
  const [loadingConnections, setLoadingConnections] = useState(false);
  const [connectionsError, setConnectionsError] = useState('');
  const [connectingId, setConnectingId] = useState<string | null>(null);

  const [relayOpen, setRelayOpen] = useState(false);
  const [relayUrl, setRelayUrl] = useState('');
  const [relayToken, setRelayToken] = useState('');
  const [relayHandle, setRelayHandle] = useState('');
  const [relayDisplayName, setRelayDisplayName] = useState('');
  const [submittingRelay, setSubmittingRelay] = useState(false);
  const [relayError, setRelayError] = useState('');

  const onChat = useCallback(
    (chatId: string) => onComplete(chatId, nonce),
    [onComplete, nonce]
  );
  const {
    command,
    started: step,
    expired,
    start: loadAll,
    startAgain,
  } = useTelegramConnect(onChat);
  const copyText = useCallback(() => {
    copy(command);
    toaster.show(t('copied_to_clipboard', 'Copied to clipboard'), 'success');
  }, [command, t, toaster]);

  const finishBusinessConnect = useCallback(() => {
    if (onConnected) {
      onConnected();
    } else {
      modals.closeAll();
    }
  }, [modals, onConnected]);

  const loadBusinessConnections = useCallback(async () => {
    setLoadingConnections(true);
    setConnectionsError('');
    try {
      const response = await fetch('/integrations/telegram/business-connections');
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setConnectionsError(
          data?.message ||
            t(
              'telegram_business_load_failed',
              'Could not load Telegram Business connections.'
            )
        );
        return;
      }
      setConnections(Array.isArray(data?.connections) ? data.connections : []);
    } catch {
      setConnectionsError(
        t(
          'telegram_business_load_failed',
          'Could not load Telegram Business connections.'
        )
      );
    } finally {
      setLoadingConnections(false);
    }
  }, [fetch, t]);

  useEffect(() => {
    if (tab === 'business') {
      void loadBusinessConnections();
    }
  }, [tab, loadBusinessConnections]);

  const connectBusiness = useCallback(
    async (businessConnectionId: string) => {
      setConnectingId(businessConnectionId);
      setConnectionsError('');
      try {
        const response = await fetch(
          '/integrations/telegram/business-connections/connect',
          {
            method: 'POST',
            body: JSON.stringify({ businessConnectionId }),
          }
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const message =
            data?.message ||
            t(
              'telegram_business_connect_failed',
              'Could not connect Telegram Business Stories.'
            );
          setConnectionsError(message);
          toaster.show(message, 'warning');
          return;
        }
        toaster.show(
          t(
            'telegram_business_connected',
            'Telegram Business Stories connected.'
          ),
          'success'
        );
        finishBusinessConnect();
      } catch {
        const message = t(
          'telegram_business_connect_failed',
          'Could not connect Telegram Business Stories.'
        );
        setConnectionsError(message);
        toaster.show(message, 'warning');
      } finally {
        setConnectingId(null);
      }
    },
    [fetch, finishBusinessConnect, t, toaster]
  );

  const connectRelay = useCallback(async () => {
    setRelayError('');
    if (!relayUrl.trim() || !relayToken.trim()) {
      setRelayError(
        t(
          'telegram_story_relay_required',
          'Enter both the Story Relay HTTPS URL and bearer token.'
        )
      );
      return;
    }
    setSubmittingRelay(true);
    try {
      const response = await fetch(
        '/integrations/telegram/business-connections/connect-relay',
        {
          method: 'POST',
          body: JSON.stringify({
            relayUrl: relayUrl.trim(),
            relayToken: relayToken.trim(),
            ...(relayHandle.trim() ? { handle: relayHandle.trim() } : {}),
            ...(relayDisplayName.trim()
              ? { displayName: relayDisplayName.trim() }
              : {}),
          }),
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          data?.message ||
          t(
            'telegram_story_relay_failed',
            'Could not verify or connect the Story Relay endpoint.'
          );
        setRelayError(message);
        toaster.show(message, 'warning');
        return;
      }
      setRelayToken('');
      toaster.show(
        t(
          'telegram_business_connected',
          'Telegram Business Stories connected.'
        ),
        'success'
      );
      finishBusinessConnect();
    } catch {
      const message = t(
        'telegram_story_relay_failed',
        'Could not verify or connect the Story Relay endpoint.'
      );
      setRelayError(message);
      toaster.show(message, 'warning');
    } finally {
      setSubmittingRelay(false);
    }
  }, [
    fetch,
    finishBusinessConnect,
    relayDisplayName,
    relayHandle,
    relayToken,
    relayUrl,
    t,
    toaster,
  ]);

  return (
    <div className="flex flex-col gap-[16px] pt-[12px]">
      <Tabs
        value={tab}
        onChange={(next) => setTab(next === 'business' ? 'business' : 'channel')}
      >
        <TabList
          aria-label={t('telegram_connect_mode', 'Telegram connection type')}
          className="flex gap-[8px] border-b border-cf-border pb-[8px]"
        >
          <Tab
            value="channel"
            className={`px-[12px] py-[8px] rounded-[8px] cf-label-md transition-colors ${
              tab === 'channel'
                ? 'bg-cf-canvas text-cf-ink border border-cf-border-strong'
                : 'text-cf-ink-muted hover:text-cf-ink'
            }`}
          >
            {t('telegram_tab_channel', 'Channel / Group')}
          </Tab>
          <Tab
            value="business"
            className={`px-[12px] py-[8px] rounded-[8px] cf-label-md transition-colors ${
              tab === 'business'
                ? 'bg-cf-canvas text-cf-ink border border-cf-border-strong'
                : 'text-cf-ink-muted hover:text-cf-ink'
            }`}
          >
            {t('telegram_tab_business_stories', 'Telegram Business Stories')}
          </Tab>
        </TabList>

        {tab === 'channel' ? (
          <TabPanel value="channel">
            <div className="justify-center items-center flex flex-col pt-[4px]">
              <div>
                {t('please_add', 'Please add')} <strong>@{telegramBotName}</strong>{' '}
                {t(
                  'to_your_telegram_group_channel_and_click_here',
                  'to your\n          telegram group / channel and click here:'
                )}
              </div>
              {!step ? (
                <div className="w-full mt-[16px]" onClick={loadAll}>
                  <div
                    className={`cursor-pointer bg-[#2EA6DD] h-[44px] rounded-[4px] flex justify-center items-center text-white gap-[4px]`}
                  >
                    <svg
                      width="51"
                      height="22"
                      viewBox="0 0 72 63"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <path
                        d="M71.85 3.00001L60.612 60.378C60.612 60.378 60.129 63 56.877 63C55.149 63 54.258 62.178 54.258 62.178L29.916 41.979L18.006 35.976L2.721 31.911C2.721 31.911 0 31.125 0 28.875C0 27 2.799 26.106 2.799 26.106L66.747 0.70201C66.747 0.70201 68.7 -0.00299041 70.125 9.58803e-06C71.001 9.58803e-06 72 0.37501 72 1.50001C72 2.25001 71.85 3.00001 71.85 3.00001Z"
                        fill="white"
                      />
                      <path
                        d="M39.0005 49.5147L28.7225 59.6367C28.7225 59.6367 28.2755 59.9817 27.6785 59.9967C27.4715 60.0027 27.2495 59.9697 27.0215 59.8677L29.9135 41.9727L39.0005 49.5147Z"
                        fill="#B0BEC5"
                      />
                      <path
                        d="M59.691 12.5877C59.184 11.9277 58.248 11.8077 57.588 12.3087L18 35.9997C18 35.9997 24.318 53.6757 25.281 56.7357C26.247 59.7987 27.021 59.8707 27.021 59.8707L29.913 41.9757L59.409 14.6877C60.069 14.1867 60.192 13.2477 59.691 12.5877Z"
                        fill="#CFD8DC"
                      />
                    </svg>
                    <div>{t('connect_telegram', 'Connect Telegram')}</div>
                  </div>
                </div>
              ) : expired ? (
                <div className="w-full mt-[16px] flex flex-col gap-[12px] text-center">
                  <div className="text-cf-ink">
                    {t(
                      'telegram_connect_request_expired',
                      'This connection request expired. Start again to get a new command.'
                    )}
                  </div>
                  <div>
                    <Button onClick={startAgain}>
                      {t('start_again', 'Start again')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="w-full text-center" onClick={copyText}>
                  {t(
                    'please_add_the_following_command_in_your_chat',
                    'Please add the following command in your chat:'
                  )}
                  <div className="mt-[16px] flex">
                    <Input
                      label=""
                      value={command}
                      name=""
                      disableForm={true}
                      readOnly
                      fieldClassName="flex-1"
                    />
                    <Button>{t('copy', 'Copy')}</Button>
                  </div>
                </div>
              )}
            </div>
          </TabPanel>
        ) : (
          <TabPanel value="business">
            <div className="flex flex-col gap-[16px]">
              <div className="rounded-[8px] border border-cf-border bg-cf-canvas p-[12px] flex flex-col gap-[8px]">
                <div className="cf-label-md text-cf-ink">
                  {t(
                    'telegram_business_steps_title',
                    'Connect via @{{bot}} in Telegram Business',
                    { bot: telegramBotName }
                  )}
                </div>
                <ol className="list-decimal ps-[20px] flex flex-col gap-[4px] cf-body-sm text-cf-ink-muted">
                  <li>
                    {t(
                      'telegram_business_step_1',
                      'Open Telegram Settings -> Telegram Business -> Chatbots and add @{{bot}}.',
                      { bot: telegramBotName }
                    )}
                  </li>
                  <li>
                    {t(
                      'telegram_business_step_2',
                      'Enable the "Manage Stories" permission, then click Check below.'
                    )}
                  </li>
                </ol>
              </div>

              <div className="flex items-center justify-between gap-[8px]">
                <span className="cf-label-md text-cf-ink">
                  {t(
                    'telegram_business_detected_title',
                    'Detected Business connections'
                  )}
                </span>
                <Button
                  type="button"
                  secondary={true}
                  loading={loadingConnections}
                  onClick={() => void loadBusinessConnections()}
                >
                  {t('telegram_business_refresh', 'Check')}
                </Button>
              </div>

              {connectionsError ? (
                <p role="alert" className="cf-body-sm text-cf-ink">
                  {connectionsError}
                </p>
              ) : null}

              {connections.length === 0 ? (
                <p className="cf-body-sm text-cf-ink-muted">
                  {loadingConnections
                    ? t('telegram_business_loading', 'Checking Telegram Business connections…')
                    : t(
                        'telegram_business_empty',
                        'No Telegram Business connections detected yet. Add @{{bot}} with "Manage Stories" enabled and click Check.',
                        { bot: telegramBotName }
                      )}
                </p>
              ) : (
                <div className="flex flex-col gap-[8px]">
                  {connections.map((conn) => (
                    <div
                      key={conn.businessConnectionId}
                      className="flex items-center justify-between gap-[12px] rounded-[8px] border border-cf-border-strong bg-cf-canvas p-[12px]"
                    >
                      <div className="min-w-0 flex flex-col gap-[4px]">
                        <span className="cf-label-md text-cf-ink truncate">
                          {conn.displayName}
                        </span>
                        <span className="cf-caption text-cf-ink-muted">
                          {conn.telegramUsername ? `@${conn.telegramUsername}` : conn.telegramUserId}
                          {' · '}
                          {conn.canManageStories && conn.isEnabled
                            ? t('telegram_business_stories_ready', 'Manage Stories enabled')
                            : t('telegram_business_stories_missing', 'Manage Stories disabled')}
                        </span>
                      </div>
                      <Button
                        type="button"
                        disabled={!conn.isEnabled || !conn.canManageStories}
                        loading={connectingId === conn.businessConnectionId}
                        onClick={() => void connectBusiness(conn.businessConnectionId)}
                      >
                        {conn.boundIntegrationId
                          ? t('telegram_business_reconnect', 'Reconnect')
                          : t('telegram_business_connect_button', 'Connect')}
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <div className="border-t border-cf-border pt-[12px] flex flex-col gap-[12px]">
                <div className="self-start">
                  <Button
                    type="button"
                    variant="quiet"
                    onClick={() => setRelayOpen((prev) => !prev)}
                    aria-expanded={relayOpen}
                  >
                    {t('telegram_story_relay_toggle', 'Own Business bot (Relay)')}
                  </Button>
                </div>

                {relayOpen ? (
                  <div className="flex flex-col gap-[12px] rounded-[8px] border border-cf-border bg-cf-canvas p-[12px]">
                    <p className="cf-body-sm text-cf-ink-muted">
                      {t(
                        'telegram_story_relay_hint',
                        'If your Telegram Business bot slot is already occupied by your own bot, connect its HTTPS Story Relay endpoint.'
                      )}
                    </p>
                    <Input
                      label={t('telegram_story_relay_url', 'Story Relay HTTPS URL')}
                      name="relayUrl"
                      value={relayUrl}
                      placeholder="https://example.com/api/personal-dm/story"
                      disableForm={true}
                      onChange={(e) => setRelayUrl(e.target.value)}
                    />
                    <Input
                      label={t('telegram_story_relay_token', 'Bearer token')}
                      name="relayToken"
                      type="password"
                      value={relayToken}
                      placeholder="••••••••••••"
                      disableForm={true}
                      onChange={(e) => setRelayToken(e.target.value)}
                    />
                    <Input
                      label={t('telegram_story_relay_handle', 'Telegram @handle (optional)')}
                      name="relayHandle"
                      value={relayHandle}
                      placeholder="@username"
                      disableForm={true}
                      onChange={(e) => setRelayHandle(e.target.value)}
                    />
                    <Input
                      label={t('telegram_story_relay_name', 'Display name (optional)')}
                      name="relayDisplayName"
                      value={relayDisplayName}
                      placeholder={t(
                        'telegram_story_relay_name_placeholder',
                        'Telegram Business Stories'
                      )}
                      disableForm={true}
                      onChange={(e) => setRelayDisplayName(e.target.value)}
                    />
                    {relayError ? (
                      <p role="alert" className="cf-body-sm text-cf-ink">
                        {relayError}
                      </p>
                    ) : null}
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        loading={submittingRelay}
                        onClick={() => void connectRelay()}
                      >
                        {t('telegram_story_relay_submit', 'Verify & connect relay')}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </TabPanel>
        )}
      </Tabs>
    </div>
  );
};
