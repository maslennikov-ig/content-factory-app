'use client';

import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import React, { FC, useCallback, useState } from 'react';
import { Button } from '@contentfactory/react/form/button';
import { useRouter } from 'next/navigation';
import { useModals } from '@contentfactory/frontend/components/layout/new-modal';
import { FieldValues, FormProvider, useForm } from 'react-hook-form';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { Input } from '@contentfactory/react/form/input';
import { useToaster } from '@contentfactory/react/toaster/toaster';
import { FiAlertCircle, FiCheck, FiInfo, FiMinus, FiPlus, FiSettings } from '@meronex/icons/fi';
import { Table, Th, Td, Tr } from '../ui/table';
import { EmptyState, Status } from '../ui/surface';
import { ConfirmButton } from '../ui/confirm-button';
import styles from './third-party.module.css';
import type { HubProviderV1, ThirdPartyHubV1 } from '@contentfactory/nestjs-libraries/3rdparties/thirdparty-hub.v1';
import { isOrganizationAdmin } from '@contentfactory/nestjs-libraries/user/organization.roles';
import { useUser } from '../layout/user.context';
import { VideoSubscriptions } from '../videos/video-subscriptions';
import { VideoProviderSettings } from '../videos/video-provider-settings';
import { useIntegrationHubWords } from './integration-hub.copy';
import { useVideoAccessWords } from '../videos/video-access.copy';
import { useVideoPersonalWords } from '../videos/video-personal.copy';

export const ApiModal: FC<{
  identifier: string;
  title: string;
  update: () => void;
}> = (props) => {
  const { title, identifier, update } = props;
  const fetch = useFetch();
  const router = useRouter();
  const modal = useModals();
  const toaster = useToaster();
  const t = useT();
  const canAdmin = isOrganizationAdmin(useUser()?.role);
  const [loading, setLoading] = useState(false);
  const closePopup = useCallback(() => {
    modal.closeAll();
  }, []);

  const methods = useForm({
    mode: 'onChange',
  });

  const close = useCallback(() => {
    if (closePopup) {
      return closePopup();
    }
    modal.closeAll();
  }, []);

  const submit = useCallback(
    async (data: FieldValues) => {
      if (!canAdmin) return;
      setLoading(true);
      const add = await fetch(`/third-party/${identifier}`, {
        method: 'POST',
        body: JSON.stringify({
          api: data.api,
        }),
      });

      if (add.ok) {
        toaster.show(
          t('integration_added_successfully', 'Integration added successfully'),
          'success'
        );
        if (closePopup) {
          closePopup();
        } else {
          modal.closeAll();
        }
        router.refresh();
        if (update) update();
        return;
      }

      const { message } = await add.json();

      methods.setError('api', {
        message,
      });

      setLoading(false);
    },
    [props]
  );

  return (
    <div className="relative">
      <FormProvider {...methods}>
        <form
          className="gap-[8px] flex flex-col"
          onSubmit={methods.handleSubmit(submit)}
        >
          <div className="pt-[12px]">
            <Input label={t('label_api_key', 'API Key')} name="api" secret disabled={!canAdmin || loading} />
          </div>
          <div>
            <Button loading={loading} loadingLabel={t('saving', 'Saving')} disabled={!canAdmin} type="submit">
              {t('add_integration', 'Add Integration')}
            </Button>
          </div>
        </form>
      </FormProvider>
    </div>
  );
};

function subscriptionStatus(
  provider: string,
  connections: ThirdPartyHubV1['video']['connections']
) {
  const matching = connections.filter(c => c.provider === provider);
  const signedIn = matching.filter(c => c.state === 'connected' || c.state === 'discovery_required');
  if (signedIn.some(c => c.workspaceGranted === true)) return 'connected';
  if (signedIn.length) return 'grant';
  return matching.some(c => c.state === 'reauth_required') ? 'reauth' : 'disconnected';
}

export const ThirdPartyListComponent: FC<{
  reload: () => void;
  hub: ThirdPartyHubV1;
  returnPath: string | null;
}> = ({ reload, hub, returnPath }) => {
  const modals = useModals();
  const t = useT();
  const words = useIntegrationHubWords();
  const access = useVideoAccessWords();
  const personalWords = useVideoPersonalWords();
  const canAdmin = isOrganizationAdmin(useUser()?.role);
  const fetch = useFetch();
  const toaster = useToaster();
  const [removing, setRemoving] = useState<string | null>(null);

  // The previous API can still return paused accounts during a rolling update.
  const providers = hub.providers.filter(p => p.identifier !== 'reelfarm');
  if (!providers.length) {
    return <EmptyState title={t('no_integrations_yet', 'No Integrations Yet')} />;
  }

  const remove = async (id: string) => {
    if (!canAdmin || removing) return;
    setRemoving(id);
    try {
      const response = await fetch(`/third-party/${id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('INTEGRATION_DELETE_FAILED');
      toaster.show(t('integration_deleted_successfully', 'Integration deleted successfully'), 'success');
      reload();
    } catch {
      toaster.show(words.removalFailed, 'warning');
    } finally {
      setRemoving(null);
    }
  };

  const addApiKey = (provider: HubProviderV1) => {
    modals.openModal({
      title: t('add_api_key_for', 'Add API key for {{name}}', { name: provider.title }),
      size: 480,
      withCloseButton: true,
      children: <ApiModal identifier={provider.identifier} title={provider.title} update={reload} />,
    });
  };

  const personal = (provider: HubProviderV1) => modals.openModal({
    title: [provider.title, words.personal].join(' · '),
    size: 680,
    withCloseButton: true,
    children: (
      <VideoSubscriptions
        providerFilter={provider.identifier as 'heygen' | 'higgsfield'}
        returnPath={returnPath ?? ''}
        canConnect={!!returnPath}
        connectBlockedMessage={words.invalidReturn}
        onChanged={reload}
      />
    ),
  });

  const api = (provider: HubProviderV1) => modals.openModal({
    title: [provider.title, words.api].join(' · '),
    size: 680,
    withCloseButton: true,
    children: (
      <VideoProviderSettings
        inHub
        providerFilter={provider.identifier as 'heygen' | 'higgsfield'}
        apiSources={provider.api.connections}
      />
    ),
  });

  const states = {
    connected: { label: words.subscribed, tone: 'accent', Icon: FiCheck },
    grant: { label: personalWords.workspaceAccessRequired, tone: 'warning', Icon: FiAlertCircle },
    reauth: { label: access.reconnect, tone: 'warning', Icon: FiAlertCircle },
    disconnected: { label: words.unsubscribed, tone: 'neutral', Icon: FiMinus },
  } as const;

  const notes = [
    providers.some(p => p.personal) && words.personalNote,
    canAdmin && providers.some(p => p.api.legacyAvailable && p.api.videoAvailable) && words.bindingNote,
    !canAdmin && words.admin,
  ].filter(Boolean);

  return (
    <div className={styles.hub}>
      <Table caption={t('integrations', 'Integrations')} className={styles.table}>
        <thead>
          <Tr>
            <Th>{words.service}</Th>
            <Th>{words.personal}</Th>
            <Th>{words.api}</Th>
          </Tr>
        </thead>
        <tbody>
          {providers.map(p => {
            const { label, tone, Icon } = states[subscriptionStatus(p.identifier, hub.video.connections)];
            const description = p.identifier === 'higgsfield'
              ? words.generation
              : String(t(`third_party_description_${p.identifier}`, p.description));
            return (
              <Tr key={p.identifier} data-integration-provider={p.identifier}>
                <th scope="row" className="border-b border-cf-border pe-[12px] text-start">
                  <div className="flex items-center gap-[12px]">
                    <span aria-hidden="true" className="grid size-[40px] shrink-0 place-items-center overflow-hidden rounded-[8px] border border-cf-border-strong bg-cf-surface-subtle cf-heading-md">
                      {p.api.legacyAvailable ? (
                        <img src={`/icons/third-party/${p.identifier}.png`} alt="" width={40} height={40} />
                      ) : p.identifier === 'higgsfield' ? 'Hf' : p.title.slice(0, 2)}
                    </span>
                    <div className="min-w-0">
                      <strong className="cf-heading-md">{p.title}</strong>
                      {description && <p className="cf-body-sm text-cf-ink-muted">{description}</p>}
                    </div>
                  </div>
                </th>
                <Td>
                  <section aria-label={words.personal}>
                    <span aria-hidden="true" className={`${styles.mobileLabel} cf-label-sm text-cf-ink-muted`}>{words.personal}</span>
                    {p.personal ? (
                      <div className={styles.personal}>
                        <Status tone={tone} className={styles.status} icon={<Icon aria-hidden="true" className="shrink-0" size={16} />}>
                          {label}
                        </Status>
                        <Button variant="quiet" density="dense" onClick={() => personal(p)}>
                          {words.manageSubscription}
                        </Button>
                      </div>
                    ) : <span className="cf-body-sm text-cf-ink-muted">{words.apiOnly}</span>}
                  </section>
                </Td>
                <Td>
                  <section aria-label={words.api}>
                    <span aria-hidden="true" className={`${styles.mobileLabel} cf-label-sm text-cf-ink-muted`}>{words.api}</span>
                    <div className={styles.actions}>
                      {p.api.legacyAvailable && (
                        <Button variant="secondary" density="dense" className="px-[12px]" disabled={!canAdmin} onClick={() => addApiKey(p)}>
                          <FiPlus aria-hidden="true" size={16} />{words.addKey}
                        </Button>
                      )}
                      {p.api.videoAvailable && (
                        <Button variant="secondary" density="dense" className="px-[12px]" disabled={!canAdmin} onClick={() => api(p)}>
                          <FiSettings aria-hidden="true" size={16} />{words.videoApi}
                        </Button>
                      )}
                    </div>
                    {p.api.connections.length > 0 && (
                      <ul className="mt-[12px] grid gap-[12px]">
                        {p.api.connections.map(connection => (
                          <li key={connection.id} className="flex min-w-0 flex-wrap items-center justify-end gap-[8px] cf-body-sm">
                            <span className="min-w-0 text-cf-ink-muted">{connection.name}</span>
                            {canAdmin && (
                              <ConfirmButton
                                label={t('remove', 'Remove')}
                                armedLabel={t('delete_integration_confirm', 'Remove integration?')}
                                onConfirm={() => void remove(connection.id)}
                                loading={removing === connection.id}
                                loadingLabel={words.removing}
                                disabled={removing !== null}
                              />
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
      {notes.length > 0 && (
        <p className="mt-[16px] flex items-start gap-[8px] cf-body-sm text-cf-ink-muted">
          <FiInfo aria-hidden="true" size={16} className="shrink-0" />
          {notes.join(' ')}
        </p>
      )}
    </div>
  );
};
