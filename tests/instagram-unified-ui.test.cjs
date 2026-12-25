'use strict';

const React = require('react');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/integrations/social/instagram-standalone',
});
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node']) {
  Object.defineProperty(global, key, {
    configurable: true,
    value: key === 'window' ? dom.window : dom.window[key],
  });
}
global.self = dom.window;
global.IS_REACT_ACT_ENVIRONMENT = true;

const { render, cleanup, fireEvent, screen, waitFor } = require('@testing-library/react');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');
const h = React.createElement;
const ru = require('../libraries/react-shared-libraries/src/translation/locales/ru/translation.json');
const translation = { useT: () => (key, fallback) => ru[key] || fallback };
const fetchMock = jest.fn();
const push = jest.fn();
const useFetch = { useFetch: () => fetchMock };
const variableContext = { useVariables: () => ({ isGeneral: true, extensionId: '', backendUrl: 'http://localhost' }) };
const response = (status, data) => ({ status, json: async () => data });

const { InstagramContinue } = loadWithMocks(
  'apps/frontend/src/components/new-launch/providers/continue-provider/instagram/instagram.continue.tsx',
  {
    'swr': () => ({}),
    '@contentfactory/frontend/components/launches/helpers/use.custom.provider.function': {
      useCustomProviderFunction: () => ({}),
    },
    '@contentfactory/react/translation/get.transation.service.client': translation,
  }
);

const { ContinueIntegration } = loadWithMocks(
  'apps/frontend/src/components/launches/continue.integration.tsx',
  {
    'next/navigation': { useRouter: () => ({ push }) },
    '@contentfactory/frontend/components/layout/redirect': { Redirect: () => null },
    '@contentfactory/react/translation/get.transation.service.client': translation,
    '@contentfactory/helpers/utils/custom.fetch': useFetch,
    '@contentfactory/frontend/components/new-launch/providers/continue-provider/list': {
      continueProviderList: { instagram: InstagramContinue },
    },
    '@contentfactory/frontend/components/launches/helpers/use.integration': {
      IntegrationContext: React.createContext({}),
    },
    '@contentfactory/frontend/components/layout/set.timezone': { newDayjs: () => ({}) },
    dayjs: Object.assign(() => ({}), { tz: () => ({ utcOffset: () => 180 }) }),
    '@contentfactory/react/helpers/variable.context': variableContext,
  }
);

const openModal = jest.fn();
const { AddProviderComponent, useAddProvider } = loadWithMocks(
  'apps/frontend/src/components/launches/add.provider.component.tsx',
  {
    '@contentfactory/frontend/components/layout/new-modal': {
      useModals: () => ({ openModal, closeAll: jest.fn() }),
    },
    '@contentfactory/helpers/utils/custom.fetch': useFetch,
    'next/navigation': { useRouter: () => ({ push }) },
    '@contentfactory/react/helpers/variable.context': variableContext,
    '@contentfactory/react/toaster/toaster': { useToaster: () => ({ show: jest.fn() }) },
    '@contentfactory/react/translation/get.transation.service.client': translation,
    '@contentfactory/frontend/components/launches/web3/web3.list': { web3List: [] },
    '@contentfactory/frontend/components/launches/helpers/use.integration.list': {
      useIntegrationList: () => ({ data: [] }),
    },
    '@contentfactory/frontend/components/layout/user.context': { useUser: () => ({ role: 'ADMIN' }) },
    '@contentfactory/frontend/components/launches/helpers/top.title.component': { TopTitle: () => null },
    '@contentfactory/frontend/components/launches/channel-rail': {
      RAIL_CONTROL_GAP: '',
      railActionClass: () => '',
    },
  }
);

function renderCallback(searchParams, logged = true) {
  const query = new URLSearchParams(searchParams).toString();
  dom.window.history.replaceState({}, '', '/integrations/social/instagram-standalone?' + query);
  return render(h(React.StrictMode, null, h(ContinueIntegration, {
    provider: 'instagram-standalone',
    searchParams,
    logged,
  })));
}

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  push.mockClear();
  openModal.mockClear();
});

test('advertises Unified Login with professional account guidance', () => {
  render(h(AddProviderComponent, {
    social: [{
      identifier: 'instagram',
      name: 'Instagram\n(Unified Login)',
      loginVariant: 'unified',
      toolTip: 'Business account connected to a Facebook Page',
      isExternal: false,
      isWeb3: false,
    }],
    article: [],
    invite: false,
  }));
  const card = screen.getByRole('button', { name: /Instagram, Единый вход/ });
  expect(card).toBeTruthy();
  expect(card.closest('.grid').classList.contains('grid-cols-2')).toBe(true);
  expect(screen.getByText(ru.instagram_unified_account_requirement)).toBeTruthy();
  expect(document.querySelector('[data-tooltip-content="Business account connected to a Facebook Page"]')).toBeNull();
});

test('opening the channels picker supplies a desktop width so the modal shell can fit the viewport', async () => {
  function OpenPicker() {
    const addProvider = useAddProvider(undefined, false, '/channels');
    return h('button', { onClick: addProvider }, 'Open picker');
  }
  fetchMock.mockResolvedValue(response(200, { social: [], article: [] }));
  render(h(OpenPicker));
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  await waitFor(() => {
    expect(openModal).toHaveBeenCalledWith(
      expect.objectContaining({ size: expect.any(Number) })
    );
  });
  const options = openModal.mock.calls[0][0];
  expect(options.maxSize).toBeUndefined();
  expect(options.size).toBeGreaterThanOrEqual(960);
});

test('routes a Unified Login callback once and replaces the code in history', async () => {
  fetchMock.mockResolvedValue(response(200, {
    id: 'ig-1', onboarding: true, returnURL: '/channels',
  }));
  renderCallback({ state: 'igul_test', code: 'oauth-code' });
  await waitFor(() => {
    expect(push).toHaveBeenCalledWith('/channels?added=instagram&msg=Channel+Updated&onboarding=true');
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/integrations/social-connect/instagram', {
    method: 'POST',
    body: JSON.stringify({ state: 'igul_test', code: 'oauth-code', timezone: '180' }),
  });
  expect(dom.window.location.search).not.toContain('oauth-code');
});

test.each([
  { state: 'igul_test', error: 'access_denied' },
  { state: 'igul_test' },
  { error: 'access_denied' },
  { state: 'igul_test', code: '   ' },
])('does not send an incomplete or denied Instagram callback (%j)', async (params) => {
  renderCallback(params, false);
  await waitFor(() => {
    expect(screen.getByText(ru.instagram_unified_connect_cancelled)).toBeTruthy();
  });
  expect(fetchMock).not.toHaveBeenCalled();
});

test('shows usernames without pictures and submits only the selection state and chosen ID', async () => {
  fetchMock
    .mockResolvedValueOnce(response(201, {
      inBetweenSteps: true,
      selectionState: 'selection-token',
      pages: [
        { id: 'ig-1', username: 'first', name: 'First' },
        { id: 'ig-2', username: 'second', name: 'Second', picture: { data: { url: '' } } },
      ],
      onboarding: true,
      returnURL: '/channels',
    }))
    .mockResolvedValueOnce(response(200, { id: 'ig-2' }));
  renderCallback({ state: 'igul_test', code: 'one-use-code', onboarding: 'true' });
  expect(await screen.findByText('@first')).toBeTruthy();
  fireEvent.click(screen.getByText('@second'));
  fireEvent.click(screen.getByRole('button', { name: ru.save }));
  await waitFor(() => {
    expect(push).toHaveBeenCalledWith('/channels?added=instagram&msg=Channel+Added&onboarding=true');
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1]).toEqual(['/integrations/social-connect/instagram', {
    method: 'POST',
    body: JSON.stringify({ state: 'selection-token', code: 'ig-2', timezone: '180' }),
  }]);
});

test('preserves the legacy standalone callback provider', async () => {
  fetchMock.mockResolvedValue(response(200, { id: 'legacy', returnURL: '/channels' }));
  renderCallback({ state: 'legacy-state', code: 'legacy-code' });
  await waitFor(() => {
    expect(push).toHaveBeenCalledWith('/channels?added=instagram-standalone&msg=Channel+Updated');
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe('/integrations/social-connect/instagram-standalone');
});

test('shows a selection error and lets the user return to channels', async () => {
  fetchMock
    .mockResolvedValueOnce(response(201, {
      inBetweenSteps: true,
      selectionState: 'selection-token',
      pages: [{ id: 'ig-1', username: 'first', name: 'First' }],
      returnURL: '/channels',
    }))
    .mockResolvedValueOnce(response(400, { message: 'Selected account is unavailable.' }));
  renderCallback({ state: 'igul_test', code: 'one-use-code' });
  fireEvent.click(await screen.findByText('@first'));
  fireEvent.click(screen.getByRole('button', { name: ru.save }));
  expect(await screen.findByText('Selected account is unavailable.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: ru.back }));
  expect(push).toHaveBeenCalledWith('/channels');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('does not retry a rejected Unified Login exchange with the single-use code', async () => {
  fetchMock.mockResolvedValue(response(400, { message: 'Invalid or expired state' }));
  renderCallback({ state: 'igul_expired', code: 'single-use-code' });
  expect(await screen.findByText('Invalid or expired state')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
