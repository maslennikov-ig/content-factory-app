export type ElevenLabsLocale = 'ru' | 'en';

export interface ElevenLabsCopy {
  settings: {
    title: string;
    caption: string;
    hintLabel: string;
    guideSteps: readonly [string, string, string];
    guideFooter: string;
    getKeyLinkLabel: string;
    statusConfigured: string;
    statusDisabled: string;
    statusEmpty: string;
    planLabel: string;
    usedShort: string;
    remainingShort: string;
    unlimitedShort: string;
    charsUnit: string;
    apiKeyLabel: string;
    replaceKeyLabel: string;
    apiKeyPlaceholder: string;
    apiKeyStoredPlaceholder: string;
    connectButton: string;
    connectingButton: string;
    manageSummary: string;
    enabledLabel: string;
    enabledHint: string;
    monthlyLimitLabel: string;
    monthlyLimitPlaceholder: string;
    monthlyLimitHint: string;
    saveButton: string;
    savingButton: string;
    clearButton: string;
    clearArmedButton: string;
    clearingButton: string;
    connectedNotice: string;
    savedNotice: string;
    clearedNotice: string;
    loadError: string;
    retry: string;
    validationKeyOrSettings: string;
    limitTooSmallError: string;
    invalidKeyError: string;
    rateLimitError: string;
    providerUnavailableError: string;
  };
  avatarVoice: {
    sectionLabel: string;
    title: string;
    subtitle: string;
    notConfiguredHint: string;
    boundLabel: string;
    notBoundLabel: string;
    cloneSourceTag: string;
    selectSourceTag: string;
    previewLabel: string;
    accountVoiceLabel: string;
    accountVoicePlaceholder: string;
    accountVoiceEmpty: string;
    applyVoiceButton: string;
    applyingVoiceButton: string;
    cloneDisclosureSummary: string;
    scriptLabel: string;
    scriptText: string;
    recordStart: string;
    recordStop: string;
    recordingWorking: string;
    uploadInstead: string;
    uploadFileLabel: string;
    recordedSampleReady: string;
    voiceNameLabel: string;
    voiceNamePlaceholder: string;
    consentLabel: string;
    cloneButton: string;
    cloningButton: string;
    cloningWorking: string;
    pronunciationSummary: string;
    pronunciationHint: string;
    termLabel: string;
    termPlaceholder: string;
    spokenAsLabel: string;
    spokenAsPlaceholder: string;
    addRuleButton: string;
    removeRuleButton: string;
    savePronunciationButton: string;
    savingPronunciationButton: string;
    pronunciationSaved: string;
    micDeniedError: string;
    sampleRequiredError: string;
    consentRequiredError: string;
    voiceNameRequiredError: string;
    loadError: string;
  };
}

const ru: ElevenLabsCopy = {
  settings: {
    title: 'Голос и звук (ElevenLabs)',
    caption: 'Озвучка и распознавание речи',
    hintLabel: 'Подсказка: подключение ElevenLabs',
    guideSteps: [
      '1. Откройте ElevenLabs → Developers → API Keys.',
      '2. Создайте ключ (если задаёте права вручную: User (Read), Text to Speech, Speech to Text, Voices, Audio Isolation).',
      '3. Вставьте ключ (sk_...) сюда и нажмите «Подключить».',
    ],
    guideFooter:
      'Открывает голосовые в чате, голос аватара, озвучку постов и роликов. Списания идут по вашему тарифу ElevenLabs.',
    getKeyLinkLabel: 'Открыть ключи ElevenLabs ↗',
    statusConfigured: 'Подключено',
    statusDisabled: 'На паузе',
    statusEmpty: 'Не подключено',
    planLabel: 'Тариф',
    usedShort: 'Использовано',
    remainingShort: 'Остаток',
    unlimitedShort: 'без лимита',
    charsUnit: 'симв.',
    apiKeyLabel: 'API-ключ ElevenLabs',
    replaceKeyLabel: 'Заменить API-ключ',
    apiKeyPlaceholder: 'sk_...',
    apiKeyStoredPlaceholder: 'Введите новый ключ, чтобы заменить',
    connectButton: 'Подключить',
    connectingButton: 'Подключаем…',
    manageSummary: 'Управление ключом и лимитом',
    enabledLabel: 'Включить озвучку и распознавание',
    enabledHint:
      'Отключите, чтобы временно поставить озвучку и распознавание на паузу без удаления ключа.',
    monthlyLimitLabel: 'Месячный лимит символов',
    monthlyLimitPlaceholder: '0',
    monthlyLimitHint:
      '0 — без ограничения в пространстве. Защищает ваш баланс ElevenLabs от перерасхода.',
    saveButton: 'Сохранить',
    savingButton: 'Сохраняем…',
    clearButton: 'Удалить ключ',
    clearArmedButton: 'Подтвердить удаление',
    clearingButton: 'Удаляем…',
    connectedNotice: 'ElevenLabs подключён',
    savedNotice: 'Настройки ElevenLabs сохранены',
    clearedNotice: 'Ключ ElevenLabs удалён',
    loadError: 'Не удалось загрузить настройки ElevenLabs',
    retry: 'Повторить',
    validationKeyOrSettings: 'Вставьте API-ключ ElevenLabs (sk_...).',
    limitTooSmallError:
      'Лимит должен быть 0 (без ограничения) или не меньше 100 символов.',
    invalidKeyError:
      'ElevenLabs отклонил этот API-ключ. Проверьте ключ и права доступа (см. ?).',
    rateLimitError:
      'ElevenLabs временно ограничил запросы или исчерпан лимит аккаунта.',
    providerUnavailableError:
      'Не удалось связаться с ElevenLabs. Попробуйте ещё раз чуть позже.',
  },
  avatarVoice: {
    sectionLabel: 'Голос для озвучки',
    title: 'Живой голос аватара',
    subtitle:
      'Выберите голос из подключённого аккаунта ElevenLabs или запишите короткий образец, чтобы ролики и голосовые посты звучали вашим голосом.',
    notConfiguredHint:
      'Чтобы выбрать или клонировать голос, добавьте свой API-ключ ElevenLabs в разделе «Настройки → AI».',
    boundLabel: 'Привязан голос',
    notBoundLabel: 'Голос пока не выбран',
    cloneSourceTag: 'Клонированный голос',
    selectSourceTag: 'Из аккаунта ElevenLabs',
    previewLabel: 'Пробный пример звучания',
    accountVoiceLabel: 'Голос из аккаунта',
    accountVoicePlaceholder: 'Выберите голос…',
    accountVoiceEmpty: 'В подключённом аккаунте пока нет голосов',
    applyVoiceButton: 'Привязать выбранный голос',
    applyingVoiceButton: 'Привязываем…',
    cloneDisclosureSummary: 'Записать и клонировать свой голос (1 минута)',
    scriptLabel: 'Прочитайте этот текст обычным разговорным темпом',
    scriptText:
      'Привет! Сегодня разберём, как сделать контент проще и живее без лишней рутины. Сначала мы собираем ключевые факты и формулируем главную мысль простым языком, как если бы объясняли другу за кофе. Важно не спешить: делайте небольшие паузы между предложениями, выделяйте интонацией важные слова и не старайтесь звучать как диктор новостей. В конце короткого выпуска всегда остаётся один понятный шаг, который хочется обсудить или сразу попробовать на практике.',
    recordStart: 'Записать с микрофона',
    recordStop: 'Остановить запись',
    recordingWorking: 'Идёт запись образца голоса…',
    uploadInstead: 'Или загрузите готовый аудиофайл (MP3, WAV, OGG, WebM, до 25 МБ)',
    uploadFileLabel: 'Выбрать аудиофайл',
    recordedSampleReady: 'Образец готов к отправке',
    voiceNameLabel: 'Название голоса',
    voiceNamePlaceholder: 'Например: Игорь — основной',
    consentLabel:
      'Подтверждаю, что это мой собственный голос или у меня есть явное согласие спикера на клонирование.',
    cloneButton: 'Создать голос и примерить',
    cloningButton: 'Клонируем голос…',
    cloningWorking: 'Очищаем фон, создаём голос и записываем короткое приветствие…',
    pronunciationSummary: 'Словарь произношения',
    pronunciationHint:
      'Если синтезатор неправильно читает бренд, термин или аббревиатуру, задайте точное звучание.',
    termLabel: 'Слово или бренд',
    termPlaceholder: 'Helixa',
    spokenAsLabel: 'Как произносить',
    spokenAsPlaceholder: 'Хеликса',
    addRuleButton: 'Добавить правило',
    removeRuleButton: 'Удалить',
    savePronunciationButton: 'Сохранить словарь',
    savingPronunciationButton: 'Сохраняем…',
    pronunciationSaved: 'Словарь произношения обновлён',
    micDeniedError: 'Микрофон недоступен или доступ запрещён. Можно загрузить готовый аудиофайл ниже.',
    sampleRequiredError: 'Сначала запишите голос с микрофона или приложите аудиофайл.',
    consentRequiredError: 'Нужно подтвердить право на использование голоса спикера.',
    voiceNameRequiredError: 'Укажите название для нового голоса.',
    loadError: 'Не удалось загрузить голосовой профиль ElevenLabs',
  },
};

const en: ElevenLabsCopy = {
  settings: {
    title: 'Voice & Audio (ElevenLabs)',
    caption: 'Voice synthesis & speech-to-text',
    hintLabel: 'Hint: connecting ElevenLabs',
    guideSteps: [
      '1. Open ElevenLabs → Developers → API Keys.',
      '2. Create a key (if restricting scopes: User (Read), Text to Speech, Speech to Text, Voices, Audio Isolation).',
      '3. Paste the key (sk_...) here and click Connect.',
    ],
    guideFooter:
      'Unlocks chat voice notes, avatar voice, post audio, and local reels. Billed to your ElevenLabs plan.',
    getKeyLinkLabel: 'Open ElevenLabs API keys ↗',
    statusConfigured: 'Connected',
    statusDisabled: 'Paused',
    statusEmpty: 'Not connected',
    planLabel: 'Plan',
    usedShort: 'Used',
    remainingShort: 'Left',
    unlimitedShort: 'unlimited',
    charsUnit: 'chars',
    apiKeyLabel: 'ElevenLabs API key',
    replaceKeyLabel: 'Replace API key',
    apiKeyPlaceholder: 'sk_...',
    apiKeyStoredPlaceholder: 'Enter a new key to replace it',
    connectButton: 'Connect',
    connectingButton: 'Connecting…',
    manageSummary: 'Key & limit settings',
    enabledLabel: 'Enable voice & transcription',
    enabledHint:
      'Turn off to pause synthesis and transcription without removing the key.',
    monthlyLimitLabel: 'Monthly character limit',
    monthlyLimitPlaceholder: '0',
    monthlyLimitHint:
      '0 = unlimited in this workspace. Protects your ElevenLabs balance from overuse.',
    saveButton: 'Save',
    savingButton: 'Saving…',
    clearButton: 'Remove key',
    clearArmedButton: 'Confirm removal',
    clearingButton: 'Removing…',
    connectedNotice: 'ElevenLabs connected',
    savedNotice: 'ElevenLabs settings saved',
    clearedNotice: 'ElevenLabs key removed',
    loadError: 'Could not load ElevenLabs settings',
    retry: 'Retry',
    validationKeyOrSettings: 'Paste your ElevenLabs API key (sk_...).',
    limitTooSmallError:
      'Limit must be 0 (unlimited) or at least 100 characters.',
    invalidKeyError:
      'ElevenLabs rejected this API key. Check the key and its permissions (see ?).',
    rateLimitError: 'ElevenLabs rate or quota limit reached.',
    providerUnavailableError:
      'Could not reach ElevenLabs. Please try again shortly.',
  },
  avatarVoice: {
    sectionLabel: 'Spoken Voice',
    title: 'Avatar Spoken Voice',
    subtitle:
      'Choose a voice from your connected ElevenLabs account or record a short sample so videos and audio posts sound like you.',
    notConfiguredHint:
      'Add your ElevenLabs API key in Settings → AI to select or clone a voice.',
    boundLabel: 'Bound voice',
    notBoundLabel: 'No spoken voice selected yet',
    cloneSourceTag: 'Cloned voice',
    selectSourceTag: 'ElevenLabs account voice',
    previewLabel: 'Audition preview',
    accountVoiceLabel: 'Account voice',
    accountVoicePlaceholder: 'Select a voice…',
    accountVoiceEmpty: 'No voices found in your connected account',
    applyVoiceButton: 'Bind selected voice',
    applyingVoiceButton: 'Binding…',
    cloneDisclosureSummary: 'Record and clone your voice (1 minute)',
    scriptLabel: 'Read this passage in your normal conversational tone',
    scriptText:
      'Hi there! Today let us look at how to keep content sharp and human without extra busywork. Start by gathering the real facts and saying the main idea plainly, the way you would explain it to a friend over coffee. Keep an easy pace, pause briefly between sentences, and lean slightly into the key phrases rather than sounding like an announcer. Wrap up with one clear takeaway your listener can try right away.',
    recordStart: 'Record with microphone',
    recordStop: 'Stop recording',
    recordingWorking: 'Recording voice sample…',
    uploadInstead: 'Or upload an audio file (MP3, WAV, OGG, WebM, up to 25 MB)',
    uploadFileLabel: 'Choose audio file',
    recordedSampleReady: 'Voice sample ready',
    voiceNameLabel: 'Voice name',
    voiceNamePlaceholder: 'Example: Igor — Main',
    consentLabel:
      'I confirm this is my own voice or I have explicit permission from the speaker to clone it.',
    cloneButton: 'Create voice & audition',
    cloningButton: 'Cloning voice…',
    cloningWorking: 'Cleaning background noise, creating voice, and recording a short greeting…',
    pronunciationSummary: 'Pronunciation dictionary',
    pronunciationHint:
      'Override how brand names, acronyms, or technical words are spoken.',
    termLabel: 'Word or brand',
    termPlaceholder: 'Helixa',
    spokenAsLabel: 'Spoken as',
    spokenAsPlaceholder: 'Huh-leek-sah',
    addRuleButton: 'Add rule',
    removeRuleButton: 'Remove',
    savePronunciationButton: 'Save dictionary',
    savingPronunciationButton: 'Saving…',
    pronunciationSaved: 'Pronunciation dictionary updated',
    micDeniedError: 'Microphone access failed or was denied. You can upload an audio file below.',
    sampleRequiredError: 'Record a sample or attach an audio file first.',
    consentRequiredError: 'Please confirm speaker consent before cloning.',
    voiceNameRequiredError: 'Enter a name for the cloned voice.',
    loadError: 'Could not load ElevenLabs avatar voice',
  },
};

export const elevenLabsCopy = (locale: ElevenLabsLocale): ElevenLabsCopy =>
  locale === 'en' ? en : ru;
