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

export interface ResultsCopy {
  title: string;
  description: string;
  discussPeriodLabel: string;
  periodLabel: string;
  periods: Record<7 | 30 | 90, string>;
  health: {
    summary: (failedPosts: number, problemChannels: number) => string;
    failedPostsTitle: string;
    reconnectChannelsTitle: string;
    disabledChannelsTitle: string;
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
    connectCta: string;
    syncCta: string;
    syncingLabel: string;
    reconnectCta: string;
    followersLabel: string;
    attentionLabel: string;
    interactionsLabel: string;
    postsCount: (count: number) => string;
    statusLabels: Record<ResultsChannelStripItem['status'], string>;
    baselineLabels: Record<ResultsBaselineStatus, string>;
  };
  table: {
    sectionTitle: string;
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
    'Кросс-платформенный пульс каналов, норма каждой площадки, склейка выпусков и кандидаты на повтор.',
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
      if (failedPosts > 0) parts.push(`Ошибок отправки: ${failedPosts}`);
      if (problemChannels > 0) parts.push(`Каналов требуют внимания: ${problemChannels}`);
      return parts.join(' · ');
    },
    failedPostsTitle: 'Сбои очереди публикаций за период',
    reconnectChannelsTitle: 'Нужно переподключить токен доступа',
    disabledChannelsTitle: 'Отключённые каналы',
    openChannelsCta: 'Открыть каналы',
    failureReasonLabels: {
      auth_expired: 'Истёк или отозван доступ к каналу',
      rate_limited: 'Лимит запросов площадки',
      media_invalid: 'Формат или размер медиа отклонены площадкой',
      network_timeout: 'Сетевой таймаут площадки',
      unknown_error: 'Неизвестная ошибка публикации',
    },
  },
  kpis: {
    attentionLabel: 'Просмотры и охват',
    attentionHint:
      'Сумма подтверждённых просмотров (или охвата, если просмотры не отдаются) по всем публикациям периода. Неизвестные метрики не подменяются нулём.',
    attentionNote: (postsCount) => `Публикаций за период: ${postsCount}`,
    engagementsLabel: 'Вовлечения',
    engagementsHint:
      'Сумма лайков, реакций, комментариев, репостов и сохранений по публикациям выбранного окна.',
    engagementsNote: 'Реакции, сохранения, репосты и комментарии',
    clicksLabel: 'Переходы по ссылкам',
    clicksHint:
      'Агрегированные клики по коротким и UTM-ссылкам организации без сбора IP, cookies и персональных данных.',
    clicksNote: 'Короткие и UTM-ссылки пространства',
    hitShareLabel: 'Выше нормы канала',
    hitShareHint:
      'Доля публикаций, набравших ≥ 2× от медианы последних 15–30 сопоставимых постов того же канала и формата.',
    hitShareNote: (aboveNorm, total) =>
      total > 0 ? `${aboveNorm} из ${total} оценённых постов` : 'Копим от 5 постов на канал',
    audienceDeltaFormat: (total, delta) =>
      delta ? `Аудитория: ${total} (${delta})` : `Аудитория: ${total}`,
  },
  chart: {
    title: 'Динамика по дням',
    description: 'Распределение просмотров, вовлечений и переходов по датам выхода.',
    metricModeLabel: 'Показатель графика',
    viewsSeries: 'Просмотры',
    interactionsSeries: 'Вовлечения',
    clicksSeries: 'Переходы',
    emptySeries: 'За выбранный период нет точек для построения графика.',
  },
  channels: {
    title: 'Подключённые каналы',
    connectCta: 'Подключить канал',
    syncCta: 'Обновить',
    syncingLabel: 'Синхронизация канала',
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
      policy_restricted: 'Сырые счётчики YT',
    },
  },
  table: {
    sectionTitle: 'Что заходит и не заходит',
    caption: 'Таблица результатов публикаций и кросс-платформенных выпусков',
    modeLabel: 'Режим таблицы',
    modePosts: 'Все публикации',
    modeReleases: 'По выпускам',
    platformFilterLabel: 'Площадка',
    formatFilterLabel: 'Формат',
    verdictFilterLabel: 'Индекс к норме',
    tagFilterLabel: 'Тег организации',
    channelFilterLabel: 'Канал',
    searchPlaceholder: 'Поиск по заголовку, тексту или тегу…',
    searchLabel: 'Поиск публикаций',
    allPlatforms: 'Все площадки',
    allFormats: 'Все форматы',
    allVerdicts: 'Любой результат',
    allTags: 'Все теги',
    allChannels: 'Все каналы',
    resetFilters: 'Сбросить фильтры',
    columns: {
      publication: 'Публикация',
      release: 'Выпуск (тема)',
      verdict: 'К норме канала',
      attention: 'Просмотры / охват',
      trajectory: 'Набор 24ч → 30д',
      engagement: 'Отклик и глубина',
      clicks: 'Клики',
      actions: 'Детали',
    },
    expandRelease: 'Показать адаптации выпуска',
    collapseRelease: 'Свернуть адаптации выпуска',
    adaptationsCount: (count) => `Площадок: ${count}`,
    privateTelegramViewsHint:
      'Для приватного Telegram-канала Bot API не отдаёт просмотры (остаются —), учитываются реакции, комментарии и клики по ссылкам.',
    youtubePolicyHint:
      'Доступны точные счётчики YouTube; производные индексы включаются после подтверждения политики YouTube для канала.',
    collectingBaselineHint: (sampleSize) =>
      `Нужно минимум 5 сопоставимых постов канала для расчёта медианы (сейчас ${sampleSize}).`,
    inspectAction: 'Разбор',
    openExternalAction: 'Открыть пост',
    emptyFilteredTitle: 'По выбранным фильтрам публикаций нет',
    emptyFilteredDescription:
      'Смените период, площадку или сбросьте фильтр вердикта, чтобы увидеть остальные публикации.',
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
    sectionTitle: 'Форматы, теги и кандидаты на повтор',
    sectionDescription:
      'Какие форматы и собственные теги пространства стабильно пробивают медиану, и что пора перезапустить.',
    formatsTitle: 'По форматам площадок',
    formatsEmpty: 'Появится после первых публикаций с метриками.',
    tagsTitle: 'По тегам организации',
    tagsEmpty:
      'Добавьте собственные теги к постам или заготовкам, чтобы сравнивать темы без захардкоженных рубрик.',
    postsShort: (count) => `${count} публ.`,
    medianShort: 'Медиана',
    aboveNormShort: 'Выше нормы',
    evergreenTitle: 'Кандидаты на повтор (60–90+ дней)',
    evergreenDescription:
      'Публикации старше 60 дней, которые ещё не перезапускались в последние 45 дней.',
    windowLabel: 'Окно возраста',
    window60to90: '60–90 дней',
    window60Plus: 'Все старше 60 дней',
    provenHitsTitle: 'Проверенные хиты (≥ 2× нормы)',
    provenHitsDescription:
      'Сильный охват и попадание в аудиторию: переупакуйте в другой формат или выпустите повторно.',
    underReachedTitle: 'Сильный отклик при малом охвате',
    underReachedDescription:
      'Охват ниже медианы канала, но сохранения, репосты или ER в верхних 25%: перезапустите с новым хуком или обложкой.',
    evergreenEmpty:
      'Пока нет зрелых публикаций старше 60 дней в этой категории.',
    ageBadge: (days) => `${days} дн. назад`,
    bucketLabels: {
      proven_hit: 'Проверенный хит',
      high_engagement_low_reach: 'Топ-25% вовлечения',
    },
    recommendationLabels: {
      repackage_format: 'Переупаковать в новый формат',
      relaunch_new_hook: 'Перезапустить с новым хуком',
    },
    createPieceCta: 'Создать заготовку по мотивам',
    creatingPieceLabel: 'Создаём заготовку',
  },
  inspector: {
    label: 'Карточка публикации и выпуска',
    resize: 'Изменить ширину карточки разбора',
    hide: 'Скрыть карточку разбора',
    show: 'Показать карточку разбора',
    closeAction: 'Закрыть',
    trajectoryTitle: 'Кривая набора внимания',
    trajectoryBuckets: {
      h24: '24ч',
      h72: '72ч',
      d7: '7д',
      d30: '30д',
      latest: 'Сейчас',
    },
    metricsTitle: 'Точные метрики площадки',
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
    releaseComparisonTitle: 'Сравнение площадок внутри выпуска',
    releaseLinkTitle: 'Склейка в кросс-платформенный выпуск',
    unlinkFromReleaseCta: 'Отсоединить от выпуска',
    unlinkingLabel: 'Отсоединяем публикацию',
    mergeWithSuggestionCta: (title) => `Объединить с «${title}»`,
    mergingLabel: 'Объединяем в выпуск',
    mergeTargetLabel: 'Объединить с другой публикацией',
    mergeTargetPlaceholder: 'Выберите публикацию другого канала…',
    mergeConfirmCta: 'Склеить в выпуск',
    openPieceCta: 'Открыть исходную заготовку',
    createPieceCta: 'Создать заготовку по мотивам',
    creatingPieceLabel: 'Создаём заготовку',
  },
  states: {
    loadingLabel: 'Загружаем результаты каналов',
    emptyNoChannelsTitle: 'Подключите первый канал, чтобы увидеть результаты',
    emptyNoChannelsDescription:
      'Контент-завод автоматически подтянет последние 30–50 публикаций канала, рассчитает норму и покажет, какие темы и форматы заходят выше медианы.',
    emptyConnectChannelCta: 'Подключить канал',
    emptyNoPostsTitle: 'В подключённых каналах пока нет публикаций за период',
    emptyNoPostsDescription:
      'Запустите синхронизацию канала или выберите окно 90 дней, чтобы загрузить архив вышедших постов.',
    disabledTitle: 'Все подключённые каналы сейчас выключены или требуют входа',
    disabledDescription:
      'Переподключите доступ в разделе «Каналы» — внешние метрики отключённых каналов скрыты до восстановления доступа.',
    errorTitle: 'Не удалось загрузить результаты',
    errorDescription:
      'Проверьте соединение и повторите запрос — сохранённые снепшоты не пострадали.',
    restrictedTitle: 'Доступ к результатам этого пространства ограничен',
    restrictedDescription:
      'Войдите в рабочее пространство с действующим членством, чтобы просматривать аналитику каналов.',
    retryCta: 'Попробовать снова',
  },
};

const resultsCopyEn: ResultsCopy = {
  title: 'Results',
  description:
    'Cross-platform channel pulse, per-channel baselines, unified releases, and evergreen republish candidates.',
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
    failedPostsTitle: 'Publishing queue failures in period',
    reconnectChannelsTitle: 'Access token reconnect required',
    disabledChannelsTitle: 'Disabled channels',
    openChannelsCta: 'Manage channels',
    failureReasonLabels: {
      auth_expired: 'Channel authorization expired or revoked',
      rate_limited: 'Platform rate limit reached',
      media_invalid: 'Media format or size rejected by platform',
      network_timeout: 'Platform network timeout',
      unknown_error: 'Unknown publishing error',
    },
  },
  kpis: {
    attentionLabel: 'Views and reach',
    attentionHint:
      'Sum of verified views (or reach when views are not provided) across publications in the period. Unknown metrics stay — rather than 0.',
    attentionNote: (postsCount) => `Publications in period: ${postsCount}`,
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
      'Share of publications reaching ≥ 2× the median of the latest 15–30 comparable posts on the same channel and format.',
    hitShareNote: (aboveNorm, total) =>
      total > 0 ? `${aboveNorm} of ${total} scored posts` : 'Collecting 5+ posts per channel',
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
    title: 'Connected channels',
    connectCta: 'Connect channel',
    syncCta: 'Sync',
    syncingLabel: 'Syncing channel',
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
      policy_restricted: 'Raw YT counters',
    },
  },
  table: {
    sectionTitle: 'What outperforms and what underperforms',
    caption: 'Ranked publications and cross-platform releases table',
    modeLabel: 'Table mode',
    modePosts: 'All publications',
    modeReleases: 'By releases',
    platformFilterLabel: 'Platform',
    formatFilterLabel: 'Format',
    verdictFilterLabel: 'Channel norm index',
    tagFilterLabel: 'Workspace tag',
    channelFilterLabel: 'Channel',
    searchPlaceholder: 'Search title, hook, or tag…',
    searchLabel: 'Search publications',
    allPlatforms: 'All platforms',
    allFormats: 'All formats',
    allVerdicts: 'Any verdict',
    allTags: 'All tags',
    allChannels: 'All channels',
    resetFilters: 'Reset filters',
    columns: {
      publication: 'Publication',
      release: 'Release (topic)',
      verdict: 'Vs channel norm',
      attention: 'Views / reach',
      trajectory: '24h → 30d curve',
      engagement: 'Depth & response',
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
    sectionTitle: 'Formats, workspace tags, and evergreen queue',
    sectionDescription:
      'See which formats and custom workspace tags beat channel medians, and pick proven posts ready for a second life.',
    formatsTitle: 'By platform format',
    formatsEmpty: 'Appears once publications with metrics are synced.',
    tagsTitle: 'By workspace custom tags',
    tagsEmpty:
      'Tag posts or content pieces to compare your own topics without hardcoded rubrics.',
    postsShort: (count) => `${count} ${count === 1 ? 'post' : 'posts'}`,
    medianShort: 'Median',
    aboveNormShort: 'Above norm',
    evergreenTitle: 'Republish candidates (60–90+ days)',
    evergreenDescription:
      'Publications at least 60 days old that have not been relaunched in the past 45 days.',
    windowLabel: 'Age window',
    window60to90: '60–90 days',
    window60Plus: 'All 60+ days',
    provenHitsTitle: 'Proven hits (≥ 2× channel norm)',
    provenHitsDescription:
      'Strong reach and resonance: repackage into another format or schedule an evergreen rerun.',
    underReachedTitle: 'Strong response, low reach',
    underReachedDescription:
      'Below-median reach, but saves, shares, or ER landed in the top 25% of the channel: relaunch with a sharper hook or cover.',
    evergreenEmpty:
      'No mature 60+ day publications qualify for this bucket yet.',
    ageBadge: (days) => `${days}d ago`,
    bucketLabels: {
      proven_hit: 'Proven hit',
      high_engagement_low_reach: 'Top-25% response',
    },
    recommendationLabels: {
      repackage_format: 'Repackage into new format',
      relaunch_new_hook: 'Relaunch with stronger hook',
    },
    createPieceCta: 'Create piece from post',
    creatingPieceLabel: 'Creating piece',
  },
  inspector: {
    label: 'Publication and release inspector',
    resize: 'Resize inspector panel',
    hide: 'Hide inspector panel',
    show: 'Show inspector panel',
    closeAction: 'Close',
    trajectoryTitle: 'Attention trajectory',
    trajectoryBuckets: {
      h24: '24h',
      h72: '72h',
      d7: '7d',
      d30: '30d',
      latest: 'Latest',
    },
    metricsTitle: 'Exact platform counters',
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
    releaseComparisonTitle: 'Cross-platform release comparison',
    releaseLinkTitle: 'Cross-platform release grouping',
    unlinkFromReleaseCta: 'Unlink from release',
    unlinkingLabel: 'Unlinking publication',
    mergeWithSuggestionCta: (title) => `Merge with “${title}”`,
    mergingLabel: 'Merging release',
    mergeTargetLabel: 'Merge with another publication',
    mergeTargetPlaceholder: 'Select a post from another channel…',
    mergeConfirmCta: 'Merge into release',
    openPieceCta: 'Open source piece',
    createPieceCta: 'Create piece from post',
    creatingPieceLabel: 'Creating piece',
  },
  states: {
    loadingLabel: 'Loading channel results',
    emptyNoChannelsTitle: 'Connect your first channel to see results',
    emptyNoChannelsDescription:
      'Content Factory imports the latest 30–50 channel publications automatically, calculates your channel median, and highlights what outperforms.',
    emptyConnectChannelCta: 'Connect channel',
    emptyNoPostsTitle: 'No publications found in the selected window',
    emptyNoPostsDescription:
      'Trigger a channel sync or switch to 90 days to inspect earlier publications.',
    disabledTitle: 'Connected channels are paused or need reconnection',
    disabledDescription:
      'Reconnect channel access in Channels — external metrics for disconnected accounts stay hidden until access is restored.',
    errorTitle: 'Could not load results',
    errorDescription:
      'Check your connection and try again — stored metric snapshots remain intact.',
    restrictedTitle: 'Results access is restricted',
    restrictedDescription:
      'Sign in with active workspace membership to view channel results.',
    retryCta: 'Try again',
  },
};

export const resultsCopyFor = (locale?: string | null): ResultsCopy =>
  resolveResultsLocale(locale) === 'ru' ? resultsCopyRu : resultsCopyEn;
