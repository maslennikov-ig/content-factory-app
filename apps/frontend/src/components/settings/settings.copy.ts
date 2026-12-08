import { resolveContentLocale } from '@contentfactory/frontend/components/content-intelligence/content-section.copy';

/**
 * Слова трёх вкладок настроек, которых нет в шестнадцати файлах локалей
 * (`content-factory-next-97dq.51`, вариант A холста одиннадцатой волны).
 *
 * Та же договорённость, что у `ai-provider.copy.ts`: два языка рядом с кодом
 * вместо шестнадцати файлов с обещанием перевода, которого никто не писал.
 * Подписи, которые уже переведены во всех шестнадцати («Имя», «Удалить»,
 * «Способы входа», «Сохранить»), экраны по-прежнему берут через `t()`; сюда
 * легло только новое.
 */
export type SettingsCopyLocale = 'ru' | 'en';

type SettingsWords = {
  profile: {
    /** Подпись под именем: «с нами с 21.08.2026». */
    memberSince: (date: string) => string;
    changePhoto: string;
    aboutTitle: string;
    lastName: string;
    bio: string;
    bioPlaceholder: string;
    languageTimeTitle: string;
    interfaceLanguage: string;
    /** Язык уходит своей дверью и сразу, без «Сохранить». */
    languageNote: string;
    timezone: string;
    timezoneNote: string;
    /** «Подсказка: имя» — имя кнопки «?» для скринридера. */
    hintFor: (label: string) => string;
    /** Одна строка в «?» у каждого поля профиля. */
    hints: {
      name: string;
      lastName: string;
      bio: string;
      language: string;
      timezone: string;
    };
    /**
     * Город пояса своими словами, где он не совпадает с английским именем
     * из IANA: «Москва, UTC+3», а не «Europe/Moscow (GMT+03:00)».
     */
    timezoneCities: Readonly<Record<string, string>>;
    signInTitle: string;
    signInNone: string;
    saveFailed: string;
    /** Доступное имя занятой кнопки «Сохранить». */
    saving: string;
    /**
     * Статус автосохранения рядом с «Сохранить» (`97dq.58`): тот же ритм,
     * что у правки адаптации, — «сохраняем… / сохранено · ЧЧ:ММ /
     * не сохранилось · повторить».
     */
    autosaveIdle: string;
    autosaveSaving: string;
    autosaveSaved: (time: string) => string;
    autosaveFailed: string;
    retry: string;
  };
  signIn: {
    notConnected: string;
    /** Доступное имя «⋯» у строки способа. */
    moreActions: (provider: string) => string;
    removeDescription: string;
    /** «Отменить», одно слово продукта для отмены (инвентарь, «Одно имя — один ключ»). */
    cancel: string;
  };
  global: {
    dateFormat: string;
    email: string;
    shortlink: string;
    ai: string;
    aiTitle: string;
    search: string;
    /** Имя полосы остатка для скринридера. */
    allowanceBar: string;
    filterLabel: string;
    filters: {
      all: string;
      ai: string;
      media: string;
      general: string;
    };
    hintFor: (subject: string) => string;
  };
};

export const settingsCopy: Record<SettingsCopyLocale, SettingsWords> = {
  ru: {
    profile: {
      memberSince: (date) => `с нами с ${date}`,
      changePhoto: 'Сменить фото',
      aboutTitle: 'О вас',
      lastName: 'Фамилия',
      bio: 'Коротко о себе',
      bioPlaceholder:
        'Кто вы и о чём пишете — 2–3 предложения. Помогает, когда аватара ещё нет.',
      languageTimeTitle: 'Язык и время',
      interfaceLanguage: 'Язык интерфейса',
      languageNote: 'Меняется сразу.',
      timezone: 'Часовой пояс',
      timezoneNote: 'В нём календарь и расписание показывают время.',
      hintFor: (label) => `Подсказка: ${label.toLowerCase()}`,
      hints: {
        name: 'Так вас видят в команде, в приглашениях и письмах.',
        lastName: 'Необязательно. Стоит рядом с именем в списке команды.',
        bio: 'Пара предложений о вас. Помогает писать от вашего лица, пока аватара нет.',
        language: 'На каком языке с вами говорит продукт. Язык постов это не меняет.',
        timezone: 'По этому поясу календарь показывает время и ставит посты.',
      },
      timezoneCities: {
        'Europe/Kaliningrad': 'Калининград',
        'Europe/Moscow': 'Москва',
        'Europe/Simferopol': 'Симферополь',
        'Europe/Volgograd': 'Волгоград',
        'Europe/Kirov': 'Киров',
        'Europe/Astrakhan': 'Астрахань',
        'Europe/Saratov': 'Саратов',
        'Europe/Ulyanovsk': 'Ульяновск',
        'Europe/Samara': 'Самара',
        'Asia/Yekaterinburg': 'Екатеринбург',
        'Asia/Omsk': 'Омск',
        'Asia/Novosibirsk': 'Новосибирск',
        'Asia/Barnaul': 'Барнаул',
        'Asia/Tomsk': 'Томск',
        'Asia/Novokuznetsk': 'Новокузнецк',
        'Asia/Krasnoyarsk': 'Красноярск',
        'Asia/Irkutsk': 'Иркутск',
        'Asia/Chita': 'Чита',
        'Asia/Yakutsk': 'Якутск',
        'Asia/Vladivostok': 'Владивосток',
        'Asia/Sakhalin': 'Сахалин',
        'Asia/Magadan': 'Магадан',
        'Asia/Srednekolymsk': 'Среднеколымск',
        'Asia/Kamchatka': 'Камчатка',
        'Asia/Anadyr': 'Анадырь',
        'Europe/Minsk': 'Минск',
        'Europe/Kyiv': 'Киев',
        'Europe/Kiev': 'Киев',
        'Asia/Almaty': 'Алматы',
        'Asia/Tashkent': 'Ташкент',
        'Asia/Tbilisi': 'Тбилиси',
        'Asia/Yerevan': 'Ереван',
        'Asia/Baku': 'Баку',
        'Asia/Bishkek': 'Бишкек',
        'Europe/Berlin': 'Берлин',
        'Europe/London': 'Лондон',
        'Europe/Paris': 'Париж',
        'Europe/Istanbul': 'Стамбул',
        'Asia/Dubai': 'Дубай',
        'America/New_York': 'Нью-Йорк',
        UTC: 'UTC',
      },
      signInTitle: 'Вход и пароль',
      signInNone: 'Способов входа пока нет',
      saveFailed: 'Не удалось сохранить профиль',
      saving: 'Сохраняем профиль',
      autosaveIdle: 'Изменения сохраняются сами',
      autosaveSaving: 'Сохраняем…',
      autosaveSaved: (time) => `Сохранено · ${time}`,
      autosaveFailed: 'Не сохранилось',
      retry: 'Повторить',
    },
    signIn: {
      notConnected: 'не подключён',
      moreActions: (provider) => `Действия: ${provider}`,
      removeDescription: 'Входить этим способом будет нельзя.',
      cancel: 'Отменить',
    },
    global: {
      dateFormat: 'Как показывать время везде',
      email: 'О чём присылать письма',
      shortlink: 'Что делать со ссылками в постах',
      ai: 'Чьими ключами работаем и сколько потрачено',
      aiTitle: 'ИИ',
      search: 'Где ищем опоры и проверяем факты',
      allowanceBar: 'Осталось в этом периоде',
      filterLabel: 'Раздел настроек',
      filters: {
        all: 'Все',
        ai: 'ИИ и поиск',
        media: 'Голос и видео',
        general: 'Общие',
      },
      hintFor: (subject) => `Подсказка: ${subject.toLowerCase()}`,
    },
  },
  en: {
    profile: {
      memberSince: (date) => `member since ${date}`,
      changePhoto: 'Change photo',
      aboutTitle: 'About you',
      lastName: 'Last name',
      bio: 'About you in brief',
      bioPlaceholder:
        'Who you are and what you write about, in two or three sentences. Helps while there is no avatar yet.',
      languageTimeTitle: 'Language and time',
      interfaceLanguage: 'Interface language',
      languageNote: 'Applies at once.',
      timezone: 'Time zone',
      timezoneNote: 'The calendar and the schedule show times in this zone.',
      hintFor: (label) => `Hint: ${label.toLowerCase()}`,
      hints: {
        name: 'How the team sees you, in invitations and in emails.',
        lastName: 'Optional. Shown next to your name in the team list.',
        bio: 'A couple of sentences about you. Helps write in your voice while there is no avatar.',
        language: 'The language the product speaks to you. It does not change the language of posts.',
        timezone: 'The calendar shows times and schedules posts in this zone.',
      },
      timezoneCities: {},
      signInTitle: 'Sign-in and password',
      signInNone: 'No sign-in methods yet',
      saveFailed: 'Could not save the profile',
      saving: 'Saving the profile',
      autosaveIdle: 'Changes save themselves',
      autosaveSaving: 'Saving…',
      autosaveSaved: (time) => `Saved · ${time}`,
      autosaveFailed: 'Not saved',
      retry: 'Retry',
    },
    signIn: {
      notConnected: 'not connected',
      moreActions: (provider) => `Actions: ${provider}`,
      removeDescription: 'You will no longer be able to sign in this way.',
      cancel: 'Cancel',
    },
    global: {
      dateFormat: 'How times are shown everywhere',
      email: 'What we email you about',
      shortlink: 'What happens to links in posts',
      ai: 'Whose keys we run on and how much is spent',
      aiTitle: 'AI',
      search: 'Where we look for supports and check facts',
      allowanceBar: 'Left this period',
      filterLabel: 'Settings section',
      filters: {
        all: 'All',
        ai: 'AI & Search',
        media: 'Voice & Video',
        general: 'General',
      },
      hintFor: (subject) => `Hint: ${subject.toLowerCase()}`,
    },
  },
};

/** Тот же единственный вопрос о языке, что у остальных экранов. */
export const resolveSettingsCopyLocale = (
  language: string | undefined | null
): SettingsCopyLocale => resolveContentLocale(language);

export const settingsWordsFor = (language: string | undefined | null) =>
  settingsCopy[resolveSettingsCopyLocale(language)];
