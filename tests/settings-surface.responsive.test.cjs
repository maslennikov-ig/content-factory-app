'use strict';

const React = require('react');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost/settings',
});
for (const key of ['window', 'document', 'navigator']) {
  Object.defineProperty(global, key, {
    configurable: true,
    value: key === 'window' ? dom.window : dom.window[key],
  });
}
global.IS_REACT_ACT_ENVIRONMENT = true;

const { cleanup, fireEvent, render, within } = require('@testing-library/react');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');

const h = React.createElement;

const { SettingsSurface } = loadWithMocks(
  'apps/frontend/src/components/settings/settings-surface.component.tsx',
  {
    '@contentfactory/react/helpers/variable.context': {
      useVariables: () => ({ language: 'ru' }),
    },
    '@contentfactory/react/translation/get.transation.service.client': {
      useT: () => (key, fallback) =>
        key === 'settings'
          ? 'Настройки'
          : key === 'settings_sections'
          ? 'Разделы настроек'
          : fallback,
    },
  }
);

afterEach(cleanup);

const SAMPLE_TABS = [
  { value: 'profile', label: 'Профиль' },
  { value: 'global_settings', label: 'Глобальные настройки' },
  { value: 'sign_in_methods', label: 'Способы входа' },
  { value: 'webhooks', label: 'Вебхуки', superadminOnly: true },
];

test('renders a compact single-row mobile Select switcher (< md) and preserves the vertical TabList rail on md+', () => {
  const onChange = jest.fn();
  const view = render(
    h(
      SettingsSurface,
      {
        tabs: SAMPLE_TABS,
        value: 'sign_in_methods',
        onChange,
        navigationFooter: h('button', { type: 'button' }, 'Выйти'),
      },
      h('div', { 'data-testid': 'active-panel-body' }, 'Содержимое способов входа')
    )
  );

  const mobileBar = document.querySelector('[data-settings-mobile-nav="true"]');
  expect(mobileBar).not.toBeNull();
  expect(mobileBar.className).toContain('md:hidden');

  const picker = within(mobileBar).getByRole('combobox', {
    name: 'Разделы настроек',
  });
  expect(picker.value).toBe('sign_in_methods');

  const optgroup = picker.querySelector('optgroup');
  expect(optgroup).not.toBeNull();
  expect(optgroup.getAttribute('label')).toBe('Видно только суперадмину');

  fireEvent.change(picker, { target: { value: 'webhooks' } });
  expect(onChange).toHaveBeenCalledWith('webhooks');

  const tablist = view.getByRole('tablist', { name: 'Разделы настроек' });
  expect(tablist.className).toContain('hidden');
  expect(tablist.className).toContain('md:flex');

  // Active tab content renders directly in the tabpanel.
  expect(view.getByTestId('active-panel-body').textContent).toBe(
    'Содержимое способов входа'
  );
});

test('shows SuperadminMark next to the compact mobile Select when a superadmin-only section is active', () => {
  render(
    h(
      SettingsSurface,
      {
        tabs: SAMPLE_TABS,
        value: 'webhooks',
        onChange: () => {},
      },
      h('div', null, 'Вебхуки')
    )
  );

  const mobileBar = document.querySelector('[data-settings-mobile-nav="true"]');
  expect(mobileBar.querySelector('[data-superadmin-only]')).not.toBeNull();
});
