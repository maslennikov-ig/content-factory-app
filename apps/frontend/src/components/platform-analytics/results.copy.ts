import type {
  EvergreenCandidateBucket,
  EvergreenRecommendationAction,
  ResultsBaselineStatus,
  ResultsChannelStripItem,
  ResultsFormat,
  ResultsVerdict,
} from './results.model';

export type ResultsLocale = 'ru' | 'en';

export const resolveResultsLocale = (language?: string | null): ResultsLocale =>
  typeof language === 'string' && language.toLowerCase().startsWith('ru')
    ? 'ru'
    : 'en';

const UNCONFIRMED_PUBLICATION_MESSAGE_RU =
  'Результат публикации не подтверждён. Проверьте публикацию в канале; автоматическая повторная отправка заблокирована.';

export interface ResultsCopy {
  title: string;
  description: string;
  hintFor: (subject: string) => string;
  discussPeriodLabel: string;
  periodLabel: string;
  periods: Record<7 | 30 | 90, string>;
  health: {
    summary: (failedPosts: number, problemChannels: number) => string;
    summaryActionNote: (failedPosts: number, problemChannels: number) => string;
    failedPostsTitle: string;
    failedPostsHint: string;
    openPostInCalendarCta: string;
    dismissPostCta: string;
    dismissPostConfirm: string;
    dismissingPostLabel: string;
    dismissAllCta: string;
    dismissAllConfirm: (count: number) => string;
    dismissingAllLabel: string;
    dismissPostSuccessToast: string;
    dismissAllSuccessToast: (count: number) => string;
    dismissFailedErrorToast: string;
    untitledPost: string;
    unknownChannel: string;
    reconnectChannelsTitle: string;
    disabledChannelsTitle: string;
    openCalendarCta: string;
    openChannelsCta: string;
    failureReasonLabels: Record<string, string>;
  };
  kpis: {
    attentionLabel: string;
    attentionHint: string;
    attentionNote: (postsCount: number) => string;
    engagementsLabel: string;
    engagementsHint: string;
    engagementsNote: string;
    clicksLabel: string;
    clicksHint: string;
    clicksNote: string;
    hitShareLabel: string;
    hitShareHint: string;
    hitShareNote: (aboveNorm: number, total: number) => string;
    audienceDeltaFormat: (total: string, delta: string | null) => string;
  };
  chart: {
    title: string;
    description: string;
    metricModeLabel: string;
    viewsSeries: string;
    interactionsSeries: string;
    clicksSeries: string;
    emptySeries: string;
  };
  channels: {
    title: string;
    hint: string;
    connectCta: string;
    syncCta: string;
    syncingLabel: string;
    syncAllCta: string;
    syncingAllLabel: string;
    autoSyncingLabel: string;
    lastUpdatedFormat: (relative: string) => string;
    syncAllRateLimitedToast: string;
    reconnectCta: string;
    followersLabel: string;
    attentionLabel: string;
    interactionsLabel: string;
    postsCount: (count: number) => string;
    statusLabels: Record<ResultsChannelStripItem['status'], string>;
    baselineLabels: Record<ResultsBaselineStatus, string>;
    baselineHints: Record<Exclude<ResultsBaselineStatus, 'ready'>, string>;
  };
  table: {
    sectionTitle: string;
    sectionHint: string;
    caption: string;
    modeLabel: string;
    modePosts: string;
    modeReleases: string;
    platformFilterLabel: string;
    formatFilterLabel: string;
    verdictFilterLabel: string;
    tagFilterLabel: string;
    channelFilterLabel: string;
    searchPlaceholder: string;
    searchLabel: string;
    allPlatforms: string;
    allFormats: string;
    allVerdicts: string;
    allTags: string;
    allChannels: string;
    resetFilters: string;
    columns: {
      publication: string;
      release: string;
      verdict: string;
      attention: string;
      trajectory: string;
      engagement: string;
      clicks: string;
      actions: string;
    };
    expandRelease: string;
    collapseRelease: string;
    adaptationsCount: (count: number) => string;
    privateTelegramViewsHint: string;
    youtubePolicyHint: string;
    collectingBaselineHint: (sampleSize: number) => string;
    inspectAction: string;
    openExternalAction: string;
    emptyFilteredTitle: string;
    emptyFilteredDescription: string;
  };
  verdicts: Record<ResultsVerdict, string>;
  formats: Record<ResultsFormat, string>;
  insights: {
    sectionTitle: string;
    sectionDescription: string;
    formatsTitle: string;
    formatsEmpty: string;
    tagsTitle: string;
    tagsHint: string;
    tagsEmpty: string;
    postsShort: (count: number) => string;
    medianShort: string;
    aboveNormShort: string;
    evergreenTitle: string;
    evergreenDescription: string;
    windowLabel: string;
    window60to90: string;
    window60Plus: string;
    provenHitsTitle: string;
    provenHitsDescription: string;
    underReachedTitle: string;
    underReachedDescription: string;
    evergreenEmpty: string;
    ageBadge: (days: number) => string;
    bucketLabels: Record<EvergreenCandidateBucket, string>;
    recommendationLabels: Record<EvergreenRecommendationAction, string>;
    createPieceCta: string;
    creatingPieceLabel: string;
  };
  inspector: {
    label: string;
    resize: string;
    hide: string;
    show: string;
    closeAction: string;
    trajectoryTitle: string;
    trajectoryHint: string;
    trajectoryBuckets: {
      h24: string;
      h72: string;
      d7: string;
      d30: string;
      latest: string;
    };
    metricsTitle: string;
    views: string;
    reach: string;
    likes: string;
    comments: string;
    shares: string;
    saves: string;
    reactions: string;
    clicks: string;
    saveRate: string;
    shareRate: string;
    er: string;
    avgWatchDuration: string;
    avgWatchPercent: string;
    releaseComparisonTitle: string;
    releaseLinkTitle: string;
    releaseLinkHint: string;
    unlinkFromReleaseCta: string;
    unlinkingLabel: string;
    mergeWithSuggestionCta: (title: string) => string;
    mergingLabel: string;
    mergeTargetLabel: string;
    mergeTargetPlaceholder: string;
    mergeConfirmCta: string;
    openPieceCta: string;
    createPieceCta: string;
    creatingPieceLabel: string;
  };
  states: {
    loadingLabel: string;
    emptyNoChannelsTitle: string;
    emptyNoChannelsDescription: string;
    emptyConnectChannelCta: string;
    emptyNoPostsTitle: string;
    emptyNoPostsDescription: string;
    disabledTitle: string;
    disabledDescription: string;
    errorTitle: string;
    errorDescription: string;
    restrictedTitle: string;
    restrictedDescription: string;
    retryCta: string;
  };
}

const resultsCopyRu: ResultsCopy = {
  title: 'Результаты',
  description:
    'Сводные показатели всех подключённых каналов за выбранный период: сравнения с медианной нормой каждого канала, кросс-платформенные выпуски и зрелые посты для перезапуска.',
  hintFor: (subject) => `Подсказка: ${subject}`,
  discussPeriodLabel: 'Разобрать с ИИ-ассистентом',
  periodLabel: 'Период',
  periods: {
    7: '7 дней',
    30: '30 дней',
    90: '90 дней',
  },
  health: {
    summary: (failedPosts, problemChannels) => {
      const parts: string[] = [];
      if (failedPosts > 0) parts.push(`Не вышли по расписанию: ${failedPosts}`);
      if (problemChannels > 0) parts.push(`Нужен вход в канал: ${problemChannels}`);
      return parts.join(' · ');
    },
    summaryActionNote: (failedPosts, problemChannels) => {
      if (failedPosts > 0 && problemChannels > 0) {
        return 'Проверьте посты в Календаре и доступ к каналам';
      }
      if (failedPosts > 0) {
        return 'Проверьте эти посты в Календаре';
      }
      return 'Обновите подключение в Каналах';
    },
    failedPostsTitle: 'Посты со сбоем отправки',
    failedPostsHint:
      'Запланированные публикации за выбранный период, у которых соцсеть вернула ошибку или не подтвердила выход. Откройте нужную неделю в Календаре или сбросьте неактуальные сбои.',
    openPostInCalendarCta: 'В календарь',
    dismissPostCta: 'Сбросить',
    dismissPostConfirm: 'Сбросить?',
    dismissingPostLabel: 'Сбрасываем пост',
    dismissAllCta: 'Сбросить все',
    dismissAllConfirm: (count) => `Сбросить все (${count})?`,
    dismissingAllLabel: 'Сбрасываем сбойные посты',
    dismissPostSuccessToast: 'Сбойный пост сброшен',
    dismissAllSuccessToast: (count) => `Сброшено сбойных постов: ${count}`,
    dismissFailedErrorToast:
      'Не удалось сбросить часть сбойных постов. Попробуйте ещё раз.',
    untitledPost: 'Без текста',
    unknownChannel: 'Канал',
    reconnectChannelsTitle: 'Нужно переподключить доступ',
    disabledChannelsTitle: 'Выключенные каналы',
    openCalendarCta: 'Открыть календарь',
    openChannelsCta: 'Открыть каналы',
    failureReasonLabels: {
      auth_expired: 'Истёк или отозван доступ к каналу',
      rate_limited: 'Лимит запросов площадки',
      media_invalid: 'Формат или размер медиа отклонены площадкой',
      network_timeout: 'Сетевой таймаут площадки',
      unknown_error: 'Неизвестная ошибка публикации',
      unconfirmed_delivery:
        'Площадка не подтвердила выход поста — проверьте канал вручную (автоповтор остановлен, чтобы не создать дубль)',
      [UNCONFIRMED_PUBLICATION_MESSAGE_RU]:
        'Площадка не подтвердила выход поста — проверьте канал вручную (автоповтор остановлен, чтобы не создать дубль)',
    },
  },
  kpis: {
    attentionLabel: 'Просмотры и охват',
    attentionHint:
      'Сумма подтверждённых просмотров (или охвата, если площадка не отдаёт просмотры) по всем публикациям периода. Неизвестные метрики не подменяются нулём.',
    attentionNote: (postsCount) => `Постов: ${postsCount}`,
    engagementsLabel: 'Вовлечения',
    engagementsHint:
      'Сумма лайков, реакций, комментариев, репостов и сохранений по публикациям выбранного периода.',
    engagementsNote: 'Реакции, сохранения, репосты и комментарии',
    clicksLabel: 'Переходы по ссылкам',
    clicksHint:
      'Клики по коротким и UTM-ссылкам организации без сбора IP, cookies и персональных данных.',
    clicksNote: 'Короткие и UTM-ссылки пространства',
    hitShareLabel: 'Выше нормы канала',
    hitShareHint:
      'Доля публикаций, набравших от 2× медианы последних 15–30 сопоставимых постов того же канала и формата (расчёт включается от 5 постов на канал).',
    hitShareNote: (aboveNorm, total) =>
      total > 0 ? `${aboveNorm} из ${total} постов` : '',
    audienceDeltaFormat: (total, delta) =>
      delta ? `Аудитория: ${total} (${delta})` : `Аудитория: ${total}`,
  },
  chart: {
    title: 'Динамика по дням',
    description:
      'Суммарные просмотры, вовлечения или переходы по ссылкам, сгруппированные по дате выхода публикаций.',
    metricModeLabel: 'Показатель графика',
    viewsSeries: 'Просмотры',
    interactionsSeries: 'Вовлечения',
    clicksSeries: 'Переходы',
    emptySeries: 'За выбранный период нет данных для графика.',
  },
  channels: {
    title: 'Каналы',
    hint: 'Подключённые площадки организации, прирост подписчиков за период и ручной запуск синхронизации свежих публикаций.',
    connectCta: 'Подключить',
    syncCta: 'Обновить',
    syncingLabel: 'Синхронизация канала',
    syncAllCta: 'Обновить всё',
    syncingAllLabel: 'Обновление всех каналов',
    autoSyncingLabel: 'Обновляем данные…',
    lastUpdatedFormat: (relative) => `Обновлено ${relative}`,
    syncAllRateLimitedToast:
      'Часть площадок временно ограничила запросы — обновим позже',
    reconnectCta: 'Переподключить',
    followersLabel: 'Подписчики',
    attentionLabel: 'Просмотры',
    interactionsLabel: 'Отклик',
    postsCount: (count) => `Постов: ${count}`,
    statusLabels: {
      connected: 'Активен',
      needs_reconnect: 'Нужен вход',
      disabled: 'Выключен',
      setup_incomplete: 'Не завершён',
    },
    baselineLabels: {
      ready: 'Норма рассчитана',
      collecting: 'Копим базу (<5)',
      policy_restricted: 'Счётчики YT',
    },
    baselineHints: {
      collecting:
        'Для расчёта медианной нормы канала нужно минимум 5 сопоставимых публикаций.',
      policy_restricted:
        'Показаны точные счётчики YouTube; расчётные индексы включаются после подтверждения политики YouTube для канала.',
    },
  },
  table: {
    sectionTitle: 'Публикации',
    sectionHint:
      'Сравнение каждого поста или кросс-платформенного выпуска с медианной нормой своего канала и формата, кривая набора за первые 30 дней и вовлечённость.',
    caption: 'Таблица результатов публикаций и кросс-платформенных выпусков',
    modeLabel: 'Режим таблицы',
    modePosts: 'Посты',
    modeReleases: 'Выпуски',
    platformFilterLabel: 'Площадка',
    formatFilterLabel: 'Формат',
    verdictFilterLabel: 'К норме',
    tagFilterLabel: 'Тег',
    channelFilterLabel: 'Канал',
    searchPlaceholder: 'Поиск по заголовку, тексту или тегу…',
    searchLabel: 'Поиск публикаций',
    allPlatforms: 'Все площадки',
    allFormats: 'Все форматы',
    allVerdicts: 'Все',
    allTags: 'Все теги',
    allChannels: 'Все каналы',
    resetFilters: 'Сбросить',
    columns: {
      publication: 'Публикация',
      release: 'Выпуск',
      verdict: 'К норме',
      attention: 'Просмотры',
      trajectory: '24ч → 30д',
      engagement: 'Отклик',
      clicks: 'Клики',
      actions: 'Детали',
    },
    expandRelease: 'Показать адаптации выпуска',
    collapseRelease: 'Свернуть адаптации выпуска',
    adaptationsCount: (count) => `Площадок: ${count}`,
    privateTelegramViewsHint:
      'Для приватного Telegram-канала Bot API не отдаёт просмотры (остаются —); учитываются реакции, комментарии и клики по ссылкам.',
    youtubePolicyHint:
      'Доступны точные счётчики YouTube; производные индексы включаются после подтверждения политики YouTube для канала.',
    collectingBaselineHint: (sampleSize) =>
      `Нужно минимум 5 сопоставимых постов канала для расчёта медианы (сейчас ${sampleSize}).`,
    inspectAction: 'Разбор',
    openExternalAction: 'Открыть пост',
    emptyFilteredTitle: 'По выбранным фильтрам публикаций нет',
    emptyFilteredDescription:
      'Смените период или сбросьте фильтры, чтобы увидеть остальные публикации.',
  },
  verdicts: {
    viral: 'Суперзалёт',
    above_norm: 'Выше нормы',
    norm: 'В норме',
    below_norm: 'Ниже нормы',
    collecting: 'Копим норму',
    policy_restricted: 'Счётчики YT',
  },
  formats: {
    short_video: 'Короткое видео',
    long_video: 'Длинное видео',
    post: 'Пост',
    carousel: 'Карусель',
    thread: 'Цепочка',
    story: 'История',
  },
  insights: {
    sectionTitle: 'Форматы и теги',
    sectionDescription:
      'Какие форматы площадок и теги вашей команды показывают наибольший медианный охват и чаще пробивают норму канала.',
    formatsTitle: 'Форматы',
    formatsEmpty: 'Пока нет публикаций с метриками.',
    tagsTitle: 'Теги',
    tagsHint:
      'Добавляйте собственные теги к постам и заготовкам, чтобы сравнивать темы и рубрики по медианному охвату.',
    tagsEmpty: 'Теги пока не добавлены.',
    postsShort: (count) => `${count} публ.`,
    medianShort: 'Медиана',
    aboveNormShort: 'Выше нормы',
    evergreenTitle: 'Кандидаты на повтор',
    evergreenDescription:
      'Публикации старше 60 дней, которые не перезапускались в последние 45 дней и подходят для новой упаковки.',
    windowLabel: 'Возраст постов',
    window60to90: '60–90 дн.',
    window60Plus: '60+ дн.',
    provenHitsTitle: 'Проверенные хиты',
    provenHitsDescription:
      'Набрали от 2× нормы канала: можно переупаковать в другой формат или выпустить повторно.',
    underReachedTitle: 'Сильный отклик при малом охвате',
    underReachedDescription:
      'Охват ниже медианы канала, но сохранения, репосты или вовлечённость попали в верхние 25%: перезапустите с новым хуком или обложкой.',
    evergreenEmpty: 'Пока нет подходящих публикаций старше 60 дней.',
    ageBadge: (days) => `${days} дн.`,
    bucketLabels: {
      proven_hit: 'Проверенный хит',
      high_engagement_low_reach: 'Топ-25% вовлечения',
    },
    recommendationLabels: {
      repackage_format: 'Переупакуйте в другой формат или выпустите повторно',
      relaunch_new_hook: 'Перезапустите с новым заголовком или обложкой',
    },
    createPieceCta: 'В заготовку',
    creatingPieceLabel: 'Создаём заготовку',
  },
  inspector: {
    label: 'Карточка публикации и выпуска',
    resize: 'Изменить ширину карточки разбора',
    hide: 'Скрыть карточку разбора',
    show: 'Показать карточку разбора',
    closeAction: 'Закрыть',
    trajectoryTitle: 'Динамика набора',
    trajectoryHint:
      'Снимки просмотров или охвата через 24 часа, 72 часа, 7 дней и 30 дней после публикации.',
    trajectoryBuckets: {
      h24: '24ч',
      h72: '72ч',
      d7: '7д',
      d30: '30д',
      latest: 'Сейчас',
    },
    metricsTitle: 'Метрики площадки',
    views: 'Просмотры',
    reach: 'Охват',
    likes: 'Лайки',
    comments: 'Комментарии',
    shares: 'Репосты',
    saves: 'Сохранения',
    reactions: 'Реакции',
    clicks: 'Клики по ссылкам',
    saveRate: 'Сохранения / 1K',
    shareRate: 'Репосты / 1K',
    er: 'Вовлечённость (ER)',
    avgWatchDuration: 'Среднее удержание (сек)',
    avgWatchPercent: 'Доля досмотра',
    releaseComparisonTitle: 'Площадки внутри выпуска',
    releaseLinkTitle: 'Связь с выпуском',
    releaseLinkHint:
      'Объединяет адаптации одной темы из разных каналов, чтобы считать суммарный охват и отклик выпуска.',
    unlinkFromReleaseCta: 'Отсоединить от выпуска',
    unlinkingLabel: 'Отсоединяем публикацию',
    mergeWithSuggestionCta: (title) => `Объединить с «${title}»`,
    mergingLabel: 'Объединяем в выпуск',
    mergeTargetLabel: 'Объединить с другой публикацией',
    mergeTargetPlaceholder: 'Выберите публикацию другого канала…',
    mergeConfirmCta: 'Склеить в выпуск',
    openPieceCta: 'Открыть заготовку',
    createPieceCta: 'В заготовку',
    creatingPieceLabel: 'Создаём заготовку',
  },
  states: {
    loadingLabel: 'Загружаем результаты каналов',
    emptyNoChannelsTitle: 'Подключите первый канал, чтобы увидеть результаты',
    emptyNoChannelsDescription:
      'Мы подтянем последние 30–50 публикаций, рассчитаем норму канала и покажем, что заходит лучше.',
    emptyConnectChannelCta: 'Подключить канал',
    emptyNoPostsTitle: 'Нет публикаций за выбранный период',
    emptyNoPostsDescription:
      'Обновите канал или переключите период на 90 дней.',
    disabledTitle: 'Подключённые каналы выключены или требуют входа',
    disabledDescription:
      'Восстановите доступ в разделе «Каналы», чтобы снова видеть метрики.',
    errorTitle: 'Не удалось загрузить результаты',
    errorDescription:
      'Проверьте соединение и повторите запрос — сохранённые данные не пострадали.',
    restrictedTitle: 'Доступ к результатам ограничен',
    restrictedDescription:
      'Войдите в рабочее пространство с действующим членством, чтобы просматривать результаты.',
    retryCta: 'Попробовать снова',
  },
};

const resultsCopyEn: ResultsCopy = {
  title: 'Results',
  description:
    'Cross-platform channel pulse, per-channel median baselines, unified releases, and evergreen republish candidates.',
  hintFor: (subject) => `Hint: ${subject}`,
  discussPeriodLabel: 'Analyze with AI assistant',
  periodLabel: 'Period',
  periods: {
    7: '7 days',
    30: '30 days',
    90: '90 days',
  },
  health: {
    summary: (failedPosts, problemChannels) => {
      const parts: string[] = [];
      if (failedPosts > 0) parts.push(`Queue failures: ${failedPosts}`);
      if (problemChannels > 0) parts.push(`Channels needing action: ${problemChannels}`);
      return parts.join(' · ');
    },
    summaryActionNote: (failedPosts, problemChannels) => {
      if (failedPosts > 0 && problemChannels > 0) {
        return 'Inspect posts in Calendar and channel access';
      }
      if (failedPosts > 0) {
        return 'Inspect affected posts in Calendar';
      }
      return 'Reconnect channel access in Channels';
    },
    failedPostsTitle: 'Failed publications',
    failedPostsHint:
      'Scheduled posts in the selected window that returned a platform error or did not receive delivery confirmation. Open the post’s week in Calendar or dismiss outdated failures.',
    openPostInCalendarCta: 'Open in calendar',
    dismissPostCta: 'Dismiss',
    dismissPostConfirm: 'Confirm?',
    dismissingPostLabel: 'Dismissing post',
    dismissAllCta: 'Dismiss all',
    dismissAllConfirm: (count) => `Dismiss all (${count})?`,
    dismissingAllLabel: 'Dismissing failed posts',
    dismissPostSuccessToast: 'Failed post dismissed',
    dismissAllSuccessToast: (count) => `Dismissed failed posts: ${count}`,
    dismissFailedErrorToast:
      'Could not dismiss some failed posts. Please try again.',
    untitledPost: 'No text',
    unknownChannel: 'Channel',
    reconnectChannelsTitle: 'Access reconnect required',
    disabledChannelsTitle: 'Disabled channels',
    openCalendarCta: 'Open calendar',
    openChannelsCta: 'Manage channels',
    failureReasonLabels: {
      auth_expired: 'Channel authorization expired or revoked',
      rate_limited: 'Platform rate limit reached',
      media_invalid: 'Media format or size rejected by platform',
      network_timeout: 'Platform network timeout',
      unknown_error: 'Unknown publishing error',
      unconfirmed_delivery:
        'Platform did not confirm delivery — check the channel manually (auto-retry paused to prevent duplicates)',
      [UNCONFIRMED_PUBLICATION_MESSAGE_RU]:
        'Platform did not confirm delivery — check the channel manually (auto-retry paused to prevent duplicates)',
    },
  },
  kpis: {
    attentionLabel: 'Views and reach',
    attentionHint:
      'Sum of verified views (or reach when views are not provided) across publications in the period. Unknown metrics stay — rather than 0.',
    attentionNote: (postsCount) => `Posts: ${postsCount}`,
    engagementsLabel: 'Engagements',
    engagementsHint:
      'Total likes, reactions, comments, shares, and saves earned by publications in the selected window.',
    engagementsNote: 'Reactions, saves, shares, and comments',
    clicksLabel: 'Link clicks',
    clicksHint:
      'Aggregated clicks on workspace short and UTM links with zero IP, cookie, or personal data collection.',
    clicksNote: 'Workspace short and UTM links',
    hitShareLabel: 'Above channel norm',
    hitShareHint:
      'Share of publications reaching ≥ 2× the median of the latest 15–30 comparable posts on the same channel and format (activates at 5+ posts).',
    hitShareNote: (aboveNorm, total) =>
      total > 0 ? `${aboveNorm} of ${total} posts` : '',
    audienceDeltaFormat: (total, delta) =>
      delta ? `Audience: ${total} (${delta})` : `Audience: ${total}`,
  },
  chart: {
    title: 'Daily momentum',
    description: 'Views, engagements, and tracked link clicks by publication day.',
    metricModeLabel: 'Chart metric',
    viewsSeries: 'Views',
    interactionsSeries: 'Engagements',
    clicksSeries: 'Link clicks',
    emptySeries: 'No data points available in the selected window.',
  },
  channels: {
    title: 'Channels',
    hint: 'Connected workspace accounts, follower delta for the selected window, and on-demand recent post sync.',
    connectCta: 'Connect',
    syncCta: 'Sync',
    syncingLabel: 'Syncing channel',
    syncAllCta: 'Sync all',
    syncingAllLabel: 'Syncing all channels',
    autoSyncingLabel: 'Refreshing data…',
    lastUpdatedFormat: (relative) => `Updated ${relative}`,
    syncAllRateLimitedToast:
      'Some platforms temporarily rate-limited sync — will retry later',
    reconnectCta: 'Reconnect',
    followersLabel: 'Followers',
    attentionLabel: 'Views',
    interactionsLabel: 'Engagements',
    postsCount: (count) => `Posts: ${count}`,
    statusLabels: {
      connected: 'Connected',
      needs_reconnect: 'Reconnect needed',
      disabled: 'Disabled',
      setup_incomplete: 'Setup incomplete',
    },
    baselineLabels: {
      ready: 'Baseline ready',
      collecting: 'Collecting (<5)',
      policy_restricted: 'YT counters',
    },
    baselineHints: {
      collecting:
        'At least 5 comparable channel posts are required to compute a median baseline.',
      policy_restricted:
        'Raw YouTube counters are shown; derived ratios unlock when a YouTube amendment grant is active.',
    },
  },
  table: {
    sectionTitle: 'Publications',
    sectionHint:
      'Ranks every publication or cross-platform release against its own channel and format median, alongside the 24h → 30d trajectory and engagement rate.',
    caption: 'Ranked publications and cross-platform releases table',
    modeLabel: 'Table mode',
    modePosts: 'Posts',
    modeReleases: 'Releases',
    platformFilterLabel: 'Platform',
    formatFilterLabel: 'Format',
    verdictFilterLabel: 'Vs norm',
    tagFilterLabel: 'Tag',
    channelFilterLabel: 'Channel',
    searchPlaceholder: 'Search title, hook, or tag…',
    searchLabel: 'Search publications',
    allPlatforms: 'All platforms',
    allFormats: 'All formats',
    allVerdicts: 'All',
    allTags: 'All tags',
    allChannels: 'All channels',
    resetFilters: 'Reset',
    columns: {
      publication: 'Publication',
      release: 'Release',
      verdict: 'Vs norm',
      attention: 'Views',
      trajectory: '24h → 30d',
      engagement: 'Response',
      clicks: 'Clicks',
      actions: 'Details',
    },
    expandRelease: 'Expand release adaptations',
    collapseRelease: 'Collapse release adaptations',
    adaptationsCount: (count) => `Platforms: ${count}`,
    privateTelegramViewsHint:
      'Telegram Bot API does not expose views for private channels (shown as —); reactions, comments, and link clicks are tracked.',
    youtubePolicyHint:
      'Raw YouTube counters are shown; derived ratios unlock when a YouTube amendment grant is active for this channel.',
    collectingBaselineHint: (sampleSize) =>
      `At least 5 comparable channel posts are required to compute a median baseline (currently ${sampleSize}).`,
    inspectAction: 'Inspect',
    openExternalAction: 'Open post',
    emptyFilteredTitle: 'No publications match the current filters',
    emptyFilteredDescription:
      'Widen the date range or clear filters to inspect other publications.',
  },
  verdicts: {
    viral: 'Viral hit',
    above_norm: 'Above norm',
    norm: 'Within norm',
    below_norm: 'Below norm',
    collecting: 'Collecting norm',
    policy_restricted: 'YT counters',
  },
  formats: {
    short_video: 'Short video',
    long_video: 'Long video',
    post: 'Post',
    carousel: 'Carousel',
    thread: 'Thread',
    story: 'Story',
  },
  insights: {
    sectionTitle: 'Formats and tags',
    sectionDescription:
      'Compare platform formats and workspace tags by median reach and share of posts outperforming channel norms.',
    formatsTitle: 'Formats',
    formatsEmpty: 'No publications with synced metrics yet.',
    tagsTitle: 'Tags',
    tagsHint:
      'Tag posts or content pieces to compare your topics by median reach and hit rate.',
    tagsEmpty: 'No tags added yet.',
    postsShort: (count) => `${count} ${count === 1 ? 'post' : 'posts'}`,
    medianShort: 'Median',
    aboveNormShort: 'Above norm',
    evergreenTitle: 'Republish candidates',
    evergreenDescription:
      'Publications at least 60 days old that have not been relaunched in the past 45 days.',
    windowLabel: 'Post age',
    window60to90: '60–90d',
    window60Plus: '60+d',
    provenHitsTitle: 'Proven hits',
    provenHitsDescription:
      'Reached ≥ 2× channel norm: repackage into another format or schedule an evergreen rerun.',
    underReachedTitle: 'Strong response, low reach',
    underReachedDescription:
      'Below-median reach, but saves, shares, or ER landed in the top 25% of the channel: relaunch with a sharper hook or cover.',
    evergreenEmpty: 'No mature 60+ day publications qualify yet.',
    ageBadge: (days) => `${days}d`,
    bucketLabels: {
      proven_hit: 'Proven hit',
      high_engagement_low_reach: 'Top-25% response',
    },
    recommendationLabels: {
      repackage_format: 'Repackage into another format or rerun',
      relaunch_new_hook: 'Relaunch with a sharper hook or cover',
    },
    createPieceCta: 'Create piece',
    creatingPieceLabel: 'Creating piece',
  },
  inspector: {
    label: 'Publication and release inspector',
    resize: 'Resize inspector panel',
    hide: 'Hide inspector panel',
    show: 'Show inspector panel',
    closeAction: 'Close',
    trajectoryTitle: 'Trajectory',
    trajectoryHint:
      'Views or reach snapshots recorded 24h, 72h, 7d, and 30d after publication.',
    trajectoryBuckets: {
      h24: '24h',
      h72: '72h',
      d7: '7d',
      d30: '30d',
      latest: 'Latest',
    },
    metricsTitle: 'Platform counters',
    views: 'Views',
    reach: 'Reach',
    likes: 'Likes',
    comments: 'Comments',
    shares: 'Shares',
    saves: 'Saves',
    reactions: 'Reactions',
    clicks: 'Link clicks',
    saveRate: 'Saves / 1K',
    shareRate: 'Shares / 1K',
    er: 'Engagement rate',
    avgWatchDuration: 'Avg watch duration (s)',
    avgWatchPercent: 'Avg view percentage',
    releaseComparisonTitle: 'Platforms in release',
    releaseLinkTitle: 'Release link',
    releaseLinkHint:
      'Groups adaptations of the same topic across channels to aggregate total reach and response.',
    unlinkFromReleaseCta: 'Unlink from release',
    unlinkingLabel: 'Unlinking publication',
    mergeWithSuggestionCta: (title) => `Merge with “${title}”`,
    mergingLabel: 'Merging release',
    mergeTargetLabel: 'Merge with another publication',
    mergeTargetPlaceholder: 'Select a post from another channel…',
    mergeConfirmCta: 'Merge into release',
    openPieceCta: 'Open piece',
    createPieceCta: 'Create piece',
    creatingPieceLabel: 'Creating piece',
  },
  states: {
    loadingLabel: 'Loading channel results',
    emptyNoChannelsTitle: 'Connect your first channel to see results',
    emptyNoChannelsDescription:
      'We import your latest 30–50 posts automatically, compute channel baselines, and highlight what outperforms.',
    emptyConnectChannelCta: 'Connect channel',
    emptyNoPostsTitle: 'No publications in the selected window',
    emptyNoPostsDescription:
      'Sync a channel or switch to 90 days to inspect earlier posts.',
    disabledTitle: 'Connected channels are paused or need reconnection',
    disabledDescription:
      'Restore channel access in Channels to resume metrics.',
    errorTitle: 'Could not load results',
    errorDescription:
      'Check your connection and try again — stored snapshots remain intact.',
    restrictedTitle: 'Results access is restricted',
    restrictedDescription:
      'Sign in with active workspace membership to view channel results.',
    retryCta: 'Try again',
  },
};

export const resultsCopyFor = (locale?: string | null): ResultsCopy =>
  resolveResultsLocale(locale) === 'ru' ? resultsCopyRu : resultsCopyEn;
