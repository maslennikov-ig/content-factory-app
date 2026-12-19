'use strict';

const React = require('react');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/agents/current' });
for (const key of ['window', 'document', 'navigator']) Object.defineProperty(global, key, { configurable: true, value: key === 'window' ? dom.window : dom.window[key] });
global.IS_REACT_ACT_ENVIRONMENT = true;
const { render, fireEvent, cleanup, within } = require('@testing-library/react');
const { loadWithMocks } = require('./helpers/load-ts-with-mocks.cjs');
const h = React.createElement;
let pathname, collapsed, workMenu;
const mocks = {
  'next/navigation': { usePathname: () => pathname, useSearchParams: () => new URLSearchParams() },
  'next/link': { __esModule: true, default: ({ children, href, prefetch, onClick, ...rest }) => h('a', { href, ...rest, onClick: event => { event.preventDefault(); onClick?.(event); } }, children) },
  'react-use-cookie': { __esModule: true, default: () => [collapsed, () => {}] },
  '@contentfactory/frontend/components/layout/user.context': { useUser: () => ({ name: 'Local', email: 'local@example.invalid' }) },
  '@contentfactory/react/helpers/variable.context': { useVariables: () => ({ language: 'ru', billingEnabled: false }) },
  '@contentfactory/react/translation/get.transation.service.client': {
    useT: () => (key, fallback) =>
      key === 'assistant_sections'
        ? 'Инструменты'
        : key === 'close_navigation'
        ? 'Закрыть навигацию'
        : fallback,
  },
  '@contentfactory/frontend/components/layout/top.menu': {
    filterMenu: (items) => items,
    useMenuItem: () => ({ assistantMenu: [], workMenu, secondaryMenu: [], adminMenu: [] }),
  },
  '@contentfactory/frontend/components/ui/brand/wordmark': { Wordmark: () => h('span', null, 'Content Factory') },
  '@contentfactory/frontend/components/layout/logout.component': { LogoutComponent: () => h('button', null, 'Log out') },
  '@contentfactory/frontend/components/ui/side-panel': { SidePanel: ({ children, rail, collapsed }) => h('aside', null, collapsed ? rail : children) },
};
const { Sidebar } = loadWithMocks('apps/frontend/src/components/new-layout/sidebar.tsx', mocks);
const draw = (props = {}) => render(h(Sidebar, { mobileOpen: false, onCloseMobile: () => {}, ...props }));
beforeEach(() => {
  pathname = '/agents/current'; collapsed = 'open';
  workMenu = [
    { name: 'Контент', path: '/content', icon: null },
    { name: 'Каналы', path: '/channels', icon: null },
    { name: 'Результаты', path: '/analytics', icon: null },
    { name: 'Комментарии', path: '/comments', icon: null, step: 6 },
  ];
});
afterEach(cleanup);

test('chat starts with primary work links (including Results/analytics) visible by default and still collapsible across chat switches', () => {
  const view = draw();
  const toggle = view.getByRole('button', { name: 'Инструменты' });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(view.getByRole('link', { name: 'Контент' }).getAttribute('href')).toBe('/content');
  expect(view.getByRole('link', { name: 'Каналы' }).getAttribute('href')).toBe('/channels');
  expect(view.getByRole('link', { name: 'Результаты' }).getAttribute('href')).toBe('/analytics');
  expect(view.getByRole('link', { name: 'Комментарии' }).getAttribute('href')).toBe('/comments');

  const region = document.getElementById(toggle.getAttribute('aria-controls'));
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(region.hidden).toBe(true);

  // Switching between chat threads preserves the user's manual collapse choice.
  pathname = '/agents/another-thread';
  view.rerender(h(Sidebar, { mobileOpen: false, onCloseMobile: () => {} }));
  expect(view.getByRole('button', { name: 'Инструменты' }).getAttribute('aria-expanded')).toBe('false');
});

test.each([
  ['/content', 'Контент'],
  ['/content/pieces/item', 'Контент'],
  ['/channels', 'Каналы'],
  ['/analytics', 'Результаты'],
  ['/comments', 'Комментарии'],
])('navigating to an active work route %s reopens the group and marks aria-current', (route, label) => {
  const view = draw();
  fireEvent.click(view.getByRole('button', { name: 'Инструменты' }));
  expect(view.getByRole('button', { name: 'Инструменты' }).getAttribute('aria-expanded')).toBe('false');

  pathname = route;
  view.rerender(h(Sidebar, { mobileOpen: false, onCloseMobile: () => {} }));
  const toggle = view.getByRole('button', { name: 'Инструменты' });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(view.getByRole('link', { name: label }).getAttribute('aria-current')).toBe('page');
});

test('the phone drawer exposes visible work links, an explicit close button, full backdrop click dismissal, and Escape dismissal', () => {
  const onCloseMobile = jest.fn();
  const view = draw({ mobileOpen: true, onCloseMobile });
  const dialog = view.getByRole('dialog');
  const drawer = within(dialog);

  // Analytics / Results is immediately discoverable without opening an accordion first.
  expect(drawer.getByRole('link', { name: 'Результаты' }).getAttribute('href')).toBe('/analytics');
  expect(drawer.getByRole('link', { name: 'Комментарии' }).getAttribute('href')).toBe('/comments');

  // Clicking inside the dialog body itself does not dismiss the drawer.
  fireEvent.click(dialog);
  expect(onCloseMobile).toHaveBeenCalledTimes(0);

  // Explicit close button in the drawer header closes the drawer.
  fireEvent.click(drawer.getByRole('button', { name: 'Закрыть навигацию' }));
  expect(onCloseMobile).toHaveBeenCalledTimes(1);

  // Clicking outside on the full-viewport backdrop closes the drawer.
  const backdrop = document.querySelector('[data-mobile-nav-backdrop="true"]');
  expect(backdrop).not.toBeNull();
  fireEvent.click(backdrop);
  expect(onCloseMobile).toHaveBeenCalledTimes(2);

  // Escape key closes the drawer.
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onCloseMobile).toHaveBeenCalledTimes(3);

  // Selecting a navigation link closes the drawer.
  fireEvent.click(drawer.getByRole('link', { name: 'Результаты' }));
  expect(onCloseMobile).toHaveBeenCalledTimes(4);
});

test('the icon rail retains direct named work links without an unusable disclosure', () => {
  collapsed = 'collapsed';
  const view = draw();
  expect(view.queryByRole('button', { name: 'Инструменты' })).toBeNull();
  expect(view.getByRole('link', { name: 'Контент' }).getAttribute('href')).toBe('/content');
  expect(view.getByRole('link', { name: 'Комментарии' }).getAttribute('href')).toBe('/comments');
});

test('a fully filtered work group leaves no empty disclosure', () => {
  workMenu = [];
  expect(draw().queryByRole('button', { name: 'Инструменты' })).toBeNull();
});
