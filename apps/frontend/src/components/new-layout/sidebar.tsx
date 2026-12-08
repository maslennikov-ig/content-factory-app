'use client';

import { FC, ReactNode, useCallback, useEffect, useRef } from 'react';
import clsx from 'clsx';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import useCookie from 'react-use-cookie';
import { useUser } from '@contentfactory/frontend/components/layout/user.context';
import { useVariables } from '@contentfactory/react/helpers/variable.context';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { Button } from '@contentfactory/react/form/button';
import {
  filterMenu,
  useMenuItem,
} from '@contentfactory/frontend/components/layout/top.menu';
import { MenuItem } from '@contentfactory/frontend/components/new-layout/menu-item';
import { AssistantMenuItem } from './assistant-menu';
import { Avatar } from '@contentfactory/frontend/components/ui/avatar';
import { Wordmark } from '@contentfactory/frontend/components/ui/brand/wordmark';
import { displayName } from '@contentfactory/react/helpers/display-name';
import { LogoutComponent } from '@contentfactory/frontend/components/layout/logout.component';
import { SidePanel } from '@contentfactory/frontend/components/ui/side-panel';
import { Disclosure } from '@contentfactory/frontend/components/ui/disclosure';

const COLLAPSE_COOKIE = 'sidebar';

/**
 * The shape of a row under the navigation. One declaration rather than the same
 * geometry retyped per link — that is how a rail drifts a pixel at a time.
 *
 * Geometry only. The paint of a footer row is the rail's `navigation` variant,
 * reached through the shared button.
 */
const FOOTER_ROW =
  'cf-nav-row h-[32px] px-[10px] rounded-[8px] cf-body-md transition-colors duration-state';

const ChevronIcon = ({ open }: { open: boolean }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden
    className={clsx(
      'transition-transform duration-state',
      !open && 'rotate-180'
    )}
  >
    <path
      d="M10 3 5 8l5 5"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const Group: FC<{
  label: string;
  collapsed: boolean;
  expandable?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}> = ({ label, collapsed, expandable, defaultOpen, children }) => {
  if (expandable && !collapsed) return (
    <Disclosure
      summary={label}
      defaultOpen={defaultOpen}
      triggerVariant="navigation"
      triggerProps={{ title: label }}
      triggerClassName="cf-nav-row px-[8px]"
      contentClassName="flex flex-col gap-[4px] mt-[4px]"
    >
      {children}
    </Disclosure>
  );
  return (
  <div className="flex flex-col gap-[2px]">
    <p
      className={clsx(
        // `label-md`, not a monospaced token: a group heading is a label, and
        // the monospaced face is reserved for working information. Normal case
        // too — DESIGN.md allows uppercase only for `label-sm` in a marker.
        'cf-group-label cf-label-md text-cf-navigation-muted px-[10px] mb-[4px]',
        collapsed && 'sr-only'
      )}
    >
      {label}
    </p>
    {children}
  </div>
  );
};

/**
 * Signed application navigation.
 *
 * Desktop keeps the full 248px rail with visible labels; collapsing to 72px is
 * a space setting, not the default. From 768px the rail can be resized or
 * collapsed. Below 768px the same navigation becomes a drawer with a focus trap
 * and Escape to close, so nothing required is hidden on a phone.
 */
export const Sidebar: FC<{
  mobileOpen: boolean;
  onCloseMobile: () => void;
}> = ({ mobileOpen, onCloseMobile }) => {
  const t = useT();
  const user = useUser();
  const pathname = usePathname() ?? '';
  const { billingEnabled } = useVariables();
  const { assistantMenu, workMenu, adminMenu, secondaryMenu } = useMenuItem();
  const [collapsedCookie, setCollapsedCookie] = useCookie(
    COLLAPSE_COOKIE,
    'open'
  );
  const collapsed = collapsedCookie === 'collapsed';
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  const toggleCollapsed = useCallback(() => {
    setCollapsedCookie(collapsed ? 'open' : 'collapsed');
  }, [collapsed, setCollapsedCookie]);

  // Drawer behaviour: trap focus while open and hand it back on close.
  useEffect(() => {
    if (!mobileOpen) return;
    previouslyFocused.current = document.activeElement as HTMLElement;
    const panel = panelRef.current;
    panel?.querySelector<HTMLElement>('a, button')?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseMobile();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused.current?.focus?.();
    };
  }, [mobileOpen, onCloseMobile]);

  const groups = [
    {
      label: t('assistant_navigation_group', 'Work with AI'),
      items: filterMenu(assistantMenu, user as any, billingEnabled),
    },
    {
      label: t('assistant_sections', 'Tools'),
      items: filterMenu(workMenu, user as any, billingEnabled),
      expandable: true,
    },
    {
      label: t('nav_group_more', 'More'),
      items: filterMenu(secondaryMenu, user as any, billingEnabled),
    },
    {
      label: t('nav_group_admin', 'Administration'),
      items: filterMenu(adminMenu, user as any, billingEnabled),
    },
  ].filter((group) => group.items.length > 0);

  const content = (isDrawer: boolean, isCollapsed = collapsed && !isDrawer) => {
    return (
      <div
        ref={isDrawer ? panelRef : undefined}
        className={clsx(
          'h-full min-h-0 flex flex-col bg-cf-navigation text-cf-navigation-text border-e border-cf-border-strong',
          // On the desktop the width belongs to `SidePanel` (`97dq.71`).
          isDrawer ? 'w-[288px] max-w-[85vw]' : 'w-full'
        )}
      >
        <div
          className={clsx(
            'cf-brand h-[64px] flex items-center shrink-0',
            isCollapsed
              ? 'justify-center px-0'
              : isDrawer
              ? 'justify-between gap-[8px] px-[16px]'
              : 'px-[16px]'
          )}
        >
          <Link
            href="/agents"
            onClick={isDrawer ? onCloseMobile : undefined}
            className="flex items-center rounded-[8px]"
          >
            <Wordmark size="sm" markOnly={isCollapsed} />
          </Link>
          {isDrawer && (
            <Button
              type="button"
              iconOnly
              density="dense"
              variant="navigation"
              aria-label={t('close_navigation', 'Close navigation')}
              title={t('close_navigation', 'Close navigation')}
              onClick={onCloseMobile}
              className="shrink-0"
            >
              <svg
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              >
                <path d="M3 3l10 10M13 3L3 13" />
              </svg>
            </Button>
          )}
        </div>

        <nav
          aria-label={t('primary_navigation', 'Primary navigation')}
          className="flex-1 min-h-0 overflow-y-auto px-[12px] pb-[12px] flex flex-col gap-[20px]"
        >
          {groups.map((group) => {
            const hasCurrentRoute = group.items.some(({ path }) => {
              const route = path.split('?')[0];
              return pathname === route || pathname.startsWith(`${route}/`);
            });
            return (
              <Group
                key={
                  group.expandable && hasCurrentRoute
                    ? `${group.label}:${pathname}`
                    : group.label
                }
                label={group.label}
                collapsed={isCollapsed}
                expandable={group.expandable}
                defaultOpen={true}
              >
                {group.items.map((item) => (
                  item.path === '/agents' ? <AssistantMenuItem
                    key={item.path}
                    label={item.name}
                    icon={item.icon}
                    collapsed={isCollapsed}
                    onNavigate={isDrawer ? onCloseMobile : undefined}
                  /> : <MenuItem
                    key={item.name}
                    path={item.path}
                    label={item.name}
                    icon={item.icon}
                    step={item.step}
                    superadminOnly={item.superadminOnly}
                    onClick={item.onClick}
                    collapsed={isCollapsed}
                    onNavigate={isDrawer ? onCloseMobile : undefined}
                  />
                ))}
              </Group>
            );
          })}
        </nav>

        <div
          data-sidebar-footer="true"
          className="shrink-0 border-t border-cf-border-strong px-[12px] py-[12px] flex flex-col gap-[8px]"
        >
          {/* Who is signed in: the name they entered, and the address under
              it. The address alone stood here until 04.09.2026 — the owner
              filled in a profile name and the product went on calling him by
              his mailbox. The name comes from the one function the whole
              product shares, so an empty profile still reads the same as it
              did in the team list. */}
          <div
            className={clsx(
              'flex flex-col px-[10px]',
              isCollapsed && 'sr-only'
            )}
          >
            <div className="cf-account-name cf-body-md text-cf-navigation-text truncate">
              {displayName(user)}
            </div>
            <div className="cf-account-email cf-caption text-cf-navigation-muted truncate">
              {user?.email}
            </div>
          </div>
          {/* A navigation row like every other one, not a hand-built link:
              that is where the icon, the current-page mark and the accessible
              name come from. Its icon is the person's own avatar. */}
          <MenuItem
            path="/settings?tab=profile"
            label={t('profile', 'Profile')}
            icon={
              <Avatar
                name={user?.name}
                email={user?.email}
                src={user?.picture?.path}
              />
            }
            collapsed={isCollapsed}
            onNavigate={isDrawer ? onCloseMobile : undefined}
          />
          {/* The AGPL source offer used to sit here. It is a licence errand,
              not a place in the product, and a permanent row beside the
              product's own navigation gave it more weight on every screen than
              anything a person came here to do. It now lives in
              Settings → About with the version it is the source of, and in the
              public footer for anyone with no account at all.
              `tests/source.archive.test.cjs` holds both. */}
          {/*
            Side by side while there is room, stacked once there is not.

            A 72px rail leaves 48px between the paddings, and the two controls
            want 38 and 32 with a gap between them. Squeezed into 48 they read
            as one wide arrow with something jammed against it — and the arrow
            is the logout glyph, which is also, in every other product, the
            "expand this panel" glyph. That is how a person collapses the rail
            and then cannot find the way back: the affordance they reach for
            signs them out.

            Stacking is the whole fix. Each control gets its own row and its
            own hit area, an arrow above a chevron reads as two things rather
            than one, and the expander goes first — the destructive action
            should not be the one under the cursor by default.
          */}
          <div
            className={clsx(
              'cf-account flex gap-[8px]',
              isCollapsed
                ? 'flex-col-reverse items-stretch'
                : 'flex-row items-center justify-between'
            )}
          >
            <LogoutComponent
              isIcon={isCollapsed}
              variant="navigation"
              className={FOOTER_ROW}
            />
            {!isDrawer && (
              <Button
                iconOnly={!isCollapsed}
                // Height belongs to the shared button; `dense` is its 32px.
                // Writing `h-[32px]` here is what `design.guard` calls a
                // consumer owning visual height, and it is right to.
                density="dense"
                variant={isCollapsed ? 'secondary' : 'quiet'}
                type="button"
                onClick={toggleCollapsed}
                aria-expanded={!collapsed}
                aria-label={
                  collapsed
                    ? t('expand_navigation', 'Expand navigation')
                    : t('collapse_navigation', 'Collapse navigation')
                }
                title={
                  collapsed
                    ? t('expand_navigation', 'Expand navigation')
                    : t('collapse_navigation', 'Collapse navigation')
                }
                className={clsx(
                  'cf-collapse-toggle shrink-0 rounded-[8px] flex items-center justify-center transition-colors duration-state',
                  // Collapsed, it is the only way back and is drawn as a
                  // control rather than as a quiet glyph: a border is what
                  // tells a person this is pressable when no label can.
                  isCollapsed && 'w-full px-0'
                )}
              >
                <ChevronIcon open={!collapsed} />
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      {/*
        `97dq.71`: the rail is a `SidePanel`. Its inner border drags between
        200 and 360px (248 by default), a drag past the minimum collapses it
        to the 72px icon rail — the same state as the chevron below, kept in
        the same cookie — and the labels live on in the rows' tooltips.
      */}
      {/*
        The rail stays put while the page scrolls (`97dq.84`, fourteenth
        walk, E1), with its own scroll in the link list — so the profile,
        logout and collapse rows are always at the bottom of the screen, not
        at the bottom of the page. Review of 97dq.81-85, P2-3: the rail is not
        one viewport tall on its own any more. The app shell is
        (`layout.component.tsx`), the banners above take their height, and
        the rail stretches over the rest while `<main>` scrolls beside it.
      */}
      <div
        data-sidebar-frame="true"
        className="hidden md:flex shrink-0 self-stretch min-h-0"
      >
        <SidePanel
          id="navigation"
          side="start"
          breakpoint="none"
          label={t('navigation_panel', 'Navigation panel')}
          copy={{
            resize: t(
              'navigation_resize',
              'Navigation width: drag or use the arrow keys'
            ),
            hide: t('collapse_navigation', 'Collapse navigation'),
            show: t('expand_navigation', 'Expand navigation'),
          }}
          defaultWidth={248}
          minWidth={200}
          maxWidth={360}
          railWidth={72}
          collapsed={collapsed}
          onCollapsedChange={(hidden) =>
            setCollapsedCookie(hidden ? 'collapsed' : 'open')
          }
          showHideButton={false}
          unmountHidden
          rail={content(false, true)}
          className="cf-sidebar h-full"
          bodyClassName="h-full min-h-0"
        >
          {content(false, false)}
        </SidePanel>
      </div>

      {mobileOpen && (
        <div
          data-mobile-nav-backdrop="true"
          onClick={onCloseMobile}
          style={{ background: 'var(--cf-backdrop)' }}
          className="md:hidden fixed inset-0 z-[900] flex"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('primary_navigation', 'Primary navigation')}
            onClick={(event) => event.stopPropagation()}
            className="h-full"
          >
            {content(true)}
          </div>
        </div>
      )}
    </>
  );
};
