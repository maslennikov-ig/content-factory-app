'use client';

import 'reflect-metadata';
import {
  createContext,
  FC,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import dayjs from 'dayjs';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { Post, Integration, Tags } from '@prisma/client';
import { useSearchParams } from 'next/navigation';
import isoWeek from 'dayjs/plugin/isoWeek';
import weekOfYear from 'dayjs/plugin/weekOfYear';
import { extend } from 'dayjs';
import useCookie from 'react-use-cookie';
import { newDayjs } from '@contentfactory/frontend/components/layout/set.timezone';
import { timer } from '@contentfactory/helpers/utils/timer';
import {
  expandPostsList,
  expandPosts,
} from '@contentfactory/helpers/utils/posts.list.minify';
import {
  EDITORIAL_STAGE_VALUES,
  EditorialStageValue,
} from '@contentfactory/frontend/components/launches/editorial-stage.copy';
extend(isoWeek);
extend(weekOfYear);

export type ListStateFilter = 'all' | 'scheduled' | 'draft' | 'published';

const isEditorialStageValue = (
  value: unknown
): value is EditorialStageValue =>
  typeof value === 'string' &&
  (EDITORIAL_STAGE_VALUES as readonly string[]).includes(value);

export const calendarDefaults = {
  startDate: newDayjs().startOf('isoWeek').format('YYYY-MM-DD'),
  endDate: newDayjs().endOf('isoWeek').format('YYYY-MM-DD'),
  customer: null as string | null,
  integrationId: null as string | null,
  integrationIds: [] as string[],
  // Editorial process stage, NOT the post's delivery `state` — the filter
  // carried the same way `customer` already is: through the calendar's own
  // query params, not a client-side filter over an already-fetched page.
  editorialStage: null as EditorialStageValue | null,
  loading: true,
  readError: false,
  sets: [] as { name: string; id: string; content: string[] }[],
  signature: undefined as any,
  comments: [] as Array<{
    date: string;
    total: number;
  }>,
  integrations: [] as (Integrations & {
    refreshNeeded?: boolean;
  })[],
  trendings: [] as string[],
  posts: [] as Array<
    Post & {
      integration: Integration;
      piece?: { id: string; code: string; title: string } | null;
      tags: {
        tag: Tags;
      }[];
    }
  >,
  reloadCalendarView: () => {
    /** empty **/
  },
  display: 'week',
  setFilters: (filters: {
    startDate: string;
    endDate: string;
    display: 'week' | 'month' | 'day' | 'list';
    customer: string | null;
    integrationId?: string | null;
    integrationIds?: string[];
    editorialStage?: EditorialStageValue | null;
  }) => {
    /** empty **/
  },
  changeDate: (id: string, date: dayjs.Dayjs) => {
    /** empty **/
  },
  // List view specific
  listPosts: [] as Array<
    Post & {
      integration: Integration;
      piece?: { id: string; code: string; title: string } | null;
      tags: {
        tag: Tags;
      }[];
    }
  >,
  listPage: 0,
  listTotalPages: 0,
  setListPage: (page: number) => {
    /** empty **/
  },
  listState: 'all' as ListStateFilter,
  setListState: (state: ListStateFilter) => {
    /** empty **/
  },
  /** Words typed in the list's search field (`odb8.4.1`), as typed. */
  listQuery: '',
  /** The query the list was last asked with: `listQuery` after a pause. */
  listSearched: '',
  setListQuery: (query: string) => {
    /** empty **/
  },
};
export const CalendarContext = createContext(calendarDefaults);

import type { ChannelWritingProfileV1 } from '@contentfactory/nestjs-libraries/content-intelligence/channels/channel-writing-profile';

export interface Integrations {
  refreshNeeded?: boolean;
  internalId?: string;
  createdAt?: string;
  writingProfile?: ChannelWritingProfileV1;
  postsSummary?: { total: number; lastPostAt: string | null };
  publicUrl?: string;
  profileUrl?: string | null;
  handle?: string | null;
  name: string;
  originalName?: string;
  displayName?: string | null;
  id: string;
  disabled?: boolean;
  inBetweenSteps: boolean;
  editor: 'none' | 'normal' | 'markdown' | 'html';
  stripLinks?: boolean;
  display: string;
  identifier: string;
  type: string;
  picture: string;
  changeProfilePicture: boolean;
  additionalSettings: string;
  contentLanguage?: 'en' | 'ru';
  // Настроена ли карточка «Как пишем в «X»» — булев флаг из `/integrations/list`,
  // не сама карточка. Необязательно: список отдают и сцены, и старые ответы.
  writingProfileStored?: boolean;
  changeNickName: boolean;
  time: {
    time: number;
  }[];
  customer?: {
    name?: string;
    id?: string;
  };
}

// Helper function to get start and end dates based on display type
function getDateRange(display: string, referenceDate?: string) {
  const date = referenceDate ? newDayjs(referenceDate) : newDayjs();

  switch (display) {
    case 'day':
      return {
        startDate: date.format('YYYY-MM-DD'),
        endDate: date.format('YYYY-MM-DD'),
      };
    case 'week':
      return {
        startDate: date.startOf('isoWeek').format('YYYY-MM-DD'),
        endDate: date.endOf('isoWeek').format('YYYY-MM-DD'),
      };
    case 'month':
      return {
        startDate: date.startOf('month').format('YYYY-MM-DD'),
        endDate: date.endOf('month').format('YYYY-MM-DD'),
      };
    default:
      return {
        startDate: date.startOf('isoWeek').format('YYYY-MM-DD'),
        endDate: date.endOf('isoWeek').format('YYYY-MM-DD'),
      };
  }
}

export const CalendarWeekProvider: FC<{
  children: ReactNode;
  integrations: Integrations[];
}> = ({ children, integrations }) => {
  const fetch = useFetch();
  const [internalData, setInternalData] = useState([] as any[]);
  const [trendings] = useState<string[]>([]);
  const searchParams = useSearchParams();
  const [displaySaved, setDisplaySaved] = useCookie('calendar-display', 'week');
  const display = searchParams.get('display') || displaySaved;

  // List view state
  const [listPage, setListPage] = useState(0);
  const [listState, setListStateRaw] = useState<ListStateFilter>('all');
  const setListState = useCallback((next: ListStateFilter) => {
    setListStateRaw(next);
    setListPage(0);
  }, []);
  /*
    Поиск по словам в списке (`odb8.4.1`): поле пишет сразу, запрос уходит
    после паузы в наборе — не по запросу на каждую букву. Новый запрос
    начинает с первой страницы.
  */
  const [listQuery, setListQuery] = useState('');
  const [listSearched, setListSearched] = useState('');
  useEffect(() => {
    const next = listQuery.trim();
    if (next === listSearched) return;
    const pause = setTimeout(() => {
      setListSearched(next);
      setListPage(0);
    }, 300);
    return () => clearTimeout(pause);
  }, [listQuery, listSearched]);

  // Initialize with current date range based on URL params or defaults
  const initStartDate = searchParams.get('startDate');
  const initEndDate = searchParams.get('endDate');
  const initCustomer = searchParams.get('customer');
  const initEditorialStage = searchParams.get('editorialStage');

  const initialRange =
    initStartDate && initEndDate
      ? { startDate: initStartDate, endDate: initEndDate }
      : getDateRange(display);

  const [filters, setFilters] = useState({
    startDate: initialRange.startDate,
    endDate: initialRange.endDate,
    customer: initCustomer || null,
    integrationId: searchParams.get('integrationId') || null,
    integrationIds: (searchParams.get('integrationIds') || '').split(',').filter(Boolean),
    editorialStage: isEditorialStageValue(initEditorialStage)
      ? initEditorialStage
      : null,
    display,
  });

  const params = useMemo(() => {
    return new URLSearchParams({
      display: filters.display,
      startDate: filters.startDate,
      endDate: filters.endDate,
      customer: filters?.customer?.toString() || '',
      ...(filters.integrationId ? { integrationId: filters.integrationId } : {}),
      ...(filters.integrationIds?.length ? { integrationIds: filters.integrationIds.join(',') } : {}),
      ...(filters.editorialStage
        ? { editorialStage: filters.editorialStage }
        : {}),
    }).toString();
  }, [filters]);

  // Calendar view data fetcher
  const loadData = useCallback(async () => {
    const modifiedParams = new URLSearchParams({
      display: filters.display,
      customer: filters?.customer?.toString() || '',
      ...(filters.integrationId ? { integrationId: filters.integrationId } : {}),
      ...(filters.integrationIds?.length ? { integrationIds: filters.integrationIds.join(',') } : {}),
      startDate: newDayjs(filters.startDate).startOf('day').utc().format(),
      endDate: newDayjs(filters.endDate).endOf('day').utc().format(),
      // Omitted (not sent as an empty string) when unset: the server DTO
      // validates this against the four stage values, and an empty string is
      // neither undefined nor one of them — see `get.posts.dto.ts`.
      ...(filters.editorialStage
        ? { editorialStage: filters.editorialStage }
        : {}),
    }).toString();

    const response = await fetch(`/posts?${modifiedParams}`);
    if (!response.ok) throw new Error('Calendar read refused');
    const data = await response.json();
    if (!Array.isArray(data?.posts ?? data?.p)) throw new Error('Invalid calendar response');
    return expandPosts(data);
  }, [filters, params]);

  // List view data fetcher
  const listParams = useMemo(() => {
    return new URLSearchParams({
      page: listPage.toString(),
      limit: '100',
      customer: filters?.customer?.toString() || '',
      ...(filters.integrationId ? { integrationId: filters.integrationId } : {}),
      ...(filters.integrationIds?.length ? { integrationIds: filters.integrationIds.join(',') } : {}),
      state: listState,
      // No editorialStage here (2q28.25): the list has one status control,
      // the state tabs, and a stage chosen in the calendar must not narrow a
      // list that no longer shows the stage select. The filter stays in
      // `filters`, so going back to the calendar keeps it.
      // Omitted when empty: an empty `q` is no search, and the key stays the
      // one the list had before search existed.
      ...(listSearched ? { q: listSearched } : {}),
    }).toString();
  }, [listPage, filters.customer, filters.integrationId, filters.integrationIds, listState, listSearched]);

  const loadListData = useCallback(async () => {
    const response = await fetch(`/posts/list?${listParams}`);
    if (!response.ok) throw new Error('Post list read refused');
    const data = await response.json();
    if (!Array.isArray(data?.posts ?? data?.p)) throw new Error('Invalid post list response');
    return expandPostsList(data);
  }, [listParams]);

  // SWR for calendar view
  const {
    error: calendarError,
    data: calendarData,
    isLoading: calendarIsLoading,
    mutate: mutateCalendar,
  } = useSWR(filters.display !== 'list' ? `/posts-${params}` : null, loadData, {
    refreshInterval: 3600000,
    refreshWhenOffline: false,
    refreshWhenHidden: false,
    revalidateOnFocus: false,
  });

  // SWR for list view
  const {
    error: listError,
    data: listData,
    isLoading: listIsLoading,
    mutate: mutateList,
  } = useSWR(
    filters.display === 'list' ? `/posts-list-${listParams}` : null,
    loadListData,
    {
      refreshInterval: 3600000,
      refreshWhenOffline: false,
      refreshWhenHidden: false,
      revalidateOnFocus: false,
    }
  );

  const defaultSign = useCallback(async () => {
    return await (await fetch('/signatures/default')).json();
  }, []);

  const setList = useCallback(async () => {
    return (await fetch('/sets')).json();
  }, []);

  const { data: sets, mutate } = useSWR('sets', setList, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    revalidateOnMount: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
  });
  const { data: sign } = useSWR('default-sign', defaultSign, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    revalidateOnMount: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
  });

  const setFiltersWrapper = useCallback(
    (newFilters: {
      startDate: string;
      endDate: string;
      display: 'week' | 'month' | 'day' | 'list';
      customer: string | null;
      integrationId?: string | null;
      integrationIds?: string[];
      editorialStage?: EditorialStageValue | null;
    }) => {
      setDisplaySaved(newFilters.display);
      const integrationId = newFilters.integrationIds !== undefined
        ? null
        : newFilters.integrationId === undefined ? filters.integrationId : newFilters.integrationId;
      const integrationIds = newFilters.integrationIds ??
        (newFilters.integrationId !== undefined ? [] : filters.integrationIds);
      setFilters({
        ...newFilters,
        integrationId,
        integrationIds,
        editorialStage: newFilters.editorialStage ?? null,
      });
      setInternalData([]);

      // Reset page when switching to list view
      if (newFilters.display === 'list') {
        setListPage(0);
      }

      const path = [
        integrationId ? `integrationId=${encodeURIComponent(integrationId)}` : '',
        integrationIds.length ? `integrationIds=${encodeURIComponent(integrationIds.join(','))}` : '',
        `startDate=${newFilters.startDate}`,
        `endDate=${newFilters.endDate}`,
        `display=${newFilters.display}`,
        newFilters.customer ? `customer=${newFilters.customer}` : ``,
        newFilters.editorialStage
          ? `editorialStage=${newFilters.editorialStage}`
          : ``,
      ].filter((f) => f);
      window.history.replaceState(null, '', `/launches?${path.join('&')}`);
    },
    [filters.integrationId, filters.integrationIds]
  );

  const posts = useMemo(() => calendarData?.posts || [], [calendarData?.posts]);
  const comments = useMemo(
    () => calendarData?.comments || [],
    [calendarData?.comments]
  );

  // List view data
  const listPosts = useMemo(() => listData?.posts || [], [listData?.posts]);
  const listTotal = listData?.total || 0;
  const listTotalPages = Math.ceil(listTotal / 100);

  const changeDate = useCallback(
    (id: string, date: dayjs.Dayjs) => {
      setInternalData((d) =>
        d.map((post: Post) => {
          if (post.id === id) {
            return {
              ...post,
              publishDate: date.utc().format('YYYY-MM-DDTHH:mm:ss'),
            };
          }
          return post;
        })
      );
    },
    [posts, internalData]
  );

  useEffect(() => {
    if (posts) {
      setInternalData(posts);
    }
  }, [posts]);

  // Combined reload function that handles both calendar and list views
  const reloadCalendarView = useCallback(() => {
    mutateCalendar();
    mutateList();
  }, [mutateCalendar, mutateList]);

  // Determine loading state based on current view
  const loading =
    filters.display === 'list' ? listIsLoading : calendarIsLoading;

  return (
    <CalendarContext.Provider
      value={{
        trendings,
        reloadCalendarView,
        ...filters,
        posts: calendarIsLoading ? [] : internalData,
        loading,
        readError: Boolean(filters.display === 'list' ? listError : calendarError),
        integrations,
        setFilters: setFiltersWrapper,
        changeDate,
        comments,
        sets: sets || [],
        signature: sign,
        // List view specific
        listPosts,
        listPage,
        listTotalPages,
        setListPage,
        listState,
        setListState,
        listQuery,
        listSearched,
        setListQuery,
      }}
    >
      {children}
    </CalendarContext.Provider>
  );
};

export const useCalendar = () => useContext(CalendarContext);
