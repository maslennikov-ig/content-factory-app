'use client';
import { VideoProviderSettings } from '../videos/video-provider-settings';
import { ElevenLabsSettings } from './elevenlabs-settings.component';

import React, {
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import useSWR from 'swr';
import { useFetch } from '@contentfactory/helpers/utils/custom.fetch';
import { useToaster } from '@contentfactory/react/toaster/toaster';
import { Select } from '@contentfactory/react/form/select';
import { Input } from '@contentfactory/react/form/input';
import { Button } from '@contentfactory/react/form/button';
import { ControlButton } from '@contentfactory/react/choice/control.button';
import { Hint } from '@contentfactory/react/layout/hint';
import { useT } from '@contentfactory/react/translation/get.transation.service.client';
import { useVariables } from '@contentfactory/react/helpers/variable.context';
import { deleteDialog } from '@contentfactory/react/helpers/delete.dialog';
import { CloseIconSmall } from '@contentfactory/frontend/components/ui/icons';
import { SettingsSection } from '@contentfactory/frontend/components/settings/settings-section';
import { Disclosure } from '../ui/disclosure';
import { Status } from '../ui/surface';
import { Progress } from '../ui/progress';
import { CheckboxField } from '@contentfactory/react/form/checkbox.field';
import {
  ModelField,
  ModelRoutingFields,
  type ModelRouting,
} from './model-routing-fields';
import { settingsWordsFor } from '@contentfactory/frontend/components/settings/settings.copy';
import {
  aiProviderCopy,
  resolveAiProviderLocale,
} from '@contentfactory/frontend/components/settings/ai-provider.copy';
import { FieldLabel, LabelledField } from '../ui/field-label';
import {
  keyOwnerOf,
  KEY_OWNER_NAMES,
  type KeyOwner,
} from '@contentfactory/nestjs-libraries/chat/conductor/secret-shapes';

type Provider = 'openai' | 'openrouter';
const PROVIDER_NAMES: Record<Provider, string> = {
  openai: KEY_OWNER_NAMES.openai,
  openrouter: KEY_OWNER_NAMES.openrouter,
};
type SearchProvider = 'tavily' | 'openrouter' | 'exa';
type UsageMode = 'included' | 'workspace_key';

/**
 * The call roles, in the order a person reads them: the cheap and frequent
 * work first, the two that decide how the writing reads last.
 *
 * Declared again here because this bundle cannot import a backend module.
 * `tests/ai-role-routing.guard.test.cjs` holds the two lists together through
 * the locale keys, so a role added on the server without a name here fails
 * rather than becoming a setting nobody can reach.
 */
const AI_ROLES = [
  'classify',
  'extract',
  'research',
  'draft',
  'adapt',
  'judge',
  'review',
  'image',
  'agent',
] as const;

type AiRole = (typeof AI_ROLES)[number];

type RoleModels = Partial<Record<AiRole, string>>;

/**
 * The search engines, and what a search is for.
 *
 * Declared again here for the same reason `AI_ROLES` is: this bundle cannot
 * import a backend module. Both lists live once in
 * `libraries/nestjs-libraries/src/openai/ai.search-tasks.ts` (`SEARCH_TASKS`,
 * `SEARCH_PROVIDERS`), and `tests/ai.search-routing.guard.test.cjs` holds the
 * copies together, so a task or an engine added on the server without a name
 * here fails rather than becoming a setting nobody can reach.
 */
const SEARCH_PROVIDERS = ['tavily', 'openrouter', 'exa'] as const;

const SEARCH_TASKS = ['research', 'facts', 'discovery'] as const;

type SearchTask = (typeof SEARCH_TASKS)[number];

type SearchTaskProviders = Partial<Record<SearchTask, SearchProvider>>;

type SearchKeyDrafts = Partial<Record<SearchProvider, string>>;

/**
 * Which engine each task gets when nobody has said otherwise — the same table
 * the server routes by, and the reason this screen no longer asks.
 *
 * Owner, on the walk of 13.09.2026, looking at the three task selectors:
 * «зачем мы даём эти настройки, если мы с тобой уже знаем, как лучше сделать?»
 * The recommendation was printed directly above the controls that asked for
 * it, which is a question with its own answer attached. The answer now lives
 * in `DEFAULT_SEARCH_TASK_PROVIDERS` on the server and in this copy of it, and
 * the screen states the outcome instead of asking for it.
 */
const DEFAULT_SEARCH_TASK_PROVIDERS: Record<SearchTask, SearchProvider> = {
  research: 'exa',
  facts: 'tavily',
  discovery: 'tavily',
};

/**
 * Mirrors `searchProviderNeedsKey`: OpenRouter answers a search question with
 * the workspace's generation provider, so it spends the key above and has no
 * field of its own here.
 */
type KeyedSearchProvider = Exclude<SearchProvider, 'openrouter'>;

const searchProviderNeedsKey = (
  provider: SearchProvider
): provider is KeyedSearchProvider => provider !== 'openrouter';

const KEYED_SEARCH_PROVIDERS = SEARCH_PROVIDERS.filter(searchProviderNeedsKey);

/**
 * Which engine a task actually reaches — the client's copy of
 * `providerForSearchTask`.
 *
 * It exists so the screen can say what is happening rather than offer to
 * change it. A sentence that guessed would be worse than the selectors it
 * replaced, so this is the server's algorithm step for step: an operator's
 * stored override first, then the product's own default while its engine has
 * a key, then any engine that has one.
 * `tests/ai.search-routing.guard.test.cjs` runs both over every combination of
 * stored keys and fails on the first disagreement.
 */
export const searchEngineForTask = (
  task: SearchTask,
  source: {
    provider: SearchProvider;
    taskProviders?: SearchTaskProviders;
    hasKey: (engine: SearchProvider) => boolean;
  }
): SearchProvider => {
  const usable = (engine: SearchProvider): boolean =>
    !searchProviderNeedsKey(engine) || source.hasKey(engine);

  const anyUsable = (): SearchProvider =>
    usable(source.provider)
      ? source.provider
      : SEARCH_PROVIDERS.find(
          (engine) => searchProviderNeedsKey(engine) && usable(engine)
        ) ?? source.provider;

  const routed = source.taskProviders?.[task];
  if (routed) return usable(routed) ? routed : anyUsable();

  const preferred = DEFAULT_SEARCH_TASK_PROVIDERS[task];
  return preferred && usable(preferred) ? preferred : anyUsable();
};

interface AiSettings {
  usageMode: UsageMode;
  provider: Provider;
  textModel: string;
  imageModel: string;
  roleModels: RoleModels;
  modelRouting?: ModelRouting;
  textFallbackModel?: string;
  textFallbackModels?: string[];
  textFallbackDisabled?: boolean;
  textMaxRetries?: number;
  textChain?: {
    inheritedDefault?: boolean;
    configuredFallbackModels?: string[];
    fallbackModels?: string[];
    fallbackDisabled?: boolean;
    maxRetries?: number;
  };
  hasKey: boolean;
  /**
   * The provider the workspace's own key is filed under, in either mode
   * (review W3-20 F1); on «Ключи системы» `provider` is the operator's.
   */
  workspaceProvider?: Provider | null;
  searchEnabled: boolean;
  searchProvider: SearchProvider;
  searchTopic: 'general' | 'news';
  searchDepth: 'basic' | 'advanced';
  hasSearchKey: boolean;
  /**
   * Which engines have a key of their own, and nothing about what the keys
   * are. Optional because a response cached by a build older than
   * `content-factory-next-75xn` carries only `hasSearchKey`.
   */
  searchKeys?: Partial<Record<SearchProvider, boolean>>;
  /**
   * Which engines this workspace has a key of its own for, in either mode.
   *
   * In `workspace_key` it repeats `searchKeys`; in `included` it is the only
   * thing that can name a key that is stored but dormant, and a key nobody can
   * name is a key nobody can decide to remove.
   */
  workspaceSearchKeys?: Partial<Record<SearchProvider, boolean>>;
  searchTaskProviders?: SearchTaskProviders;
  workspaceKeyConfigured: boolean;
  includedAvailable: boolean;
  /** `null` with `includedUnlimited` (`97dq.27`). */
  includedMonthlyOperations: number | null;
  includedUsedOperations: number;
  includedRemainingOperations: number | null;
  /** «Без предела» on this instance: a state, not a number. */
  includedUnlimited?: boolean;
  includedRestrictionReason:
    | 'managed_unavailable'
    | 'quota_unavailable'
    | 'quota_exhausted'
    | null;
  usageByMember: Array<{
    userId: string | null;
    email: string | null;
    /** First and last name when the member has one. */
    name?: string | null;
    operations: number;
  }>;
  usageByRole: Array<{ role: string | null; operations: number }>;
}

interface ModelOption {
  id: string;
  name: string;
  contextLength: number | null;
}

interface ModelList {
  text: ModelOption[];
  image: ModelOption[];
  error: boolean;
}

interface AiSettingsPayloadInput {
  usageMode: UsageMode;
  provider: Provider;
  apiKey: string;
  textModel: string;
  imageModel: string;
  roleModels: RoleModels;
  modelRouting?: ModelRouting;
  textFallbackModel?: string;
  textFallbackModels?: string[];
  textFallbackDisabled?: boolean;
  textMaxRetries?: number | string;
  searchEnabled: boolean;
  /** Only the engines a person actually typed into during this visit. */
  searchApiKeys?: SearchKeyDrafts;
  searchTopic: 'general' | 'news';
  searchDepth: 'basic' | 'advanced';
}

/**
 * A blank row means «this role uses the text model», so it is dropped rather
 * than sent as an empty string: the door refuses an empty model id, and a
 * person who cleared one row would otherwise be told the whole form is wrong.
 * The id is trimmed for the same reason — an invisible trailing space carried
 * in by a paste is not a mistake worth a refused save.
 */
const submittedRoleModels = (roleModels: RoleModels) =>
  Object.fromEntries(
    AI_ROLES.map((role) => [role, (roleModels[role] || '').trim()]).filter(
      ([, model]) => model
    )
  );

/**
 * The same rule for the key fields: an untouched field is not a cleared key.
 *
 * Only engines a person typed into are sent, so a save made from the depth
 * selector cannot reach the stored keys of engines this visit never touched —
 * and a stray space around a pasted key is refused by the door, so it is
 * trimmed away here rather than turned into a refused save.
 */
const submittedSearchKeys = (drafts: SearchKeyDrafts) =>
  Object.fromEntries(
    SEARCH_PROVIDERS.map((engine) => [
      engine,
      (drafts[engine] || '').trim(),
    ]).filter(([, key]) => key)
  );

export const buildAiSettingsPayload = ({
  usageMode,
  provider,
  apiKey,
  textModel,
  imageModel,
  roleModels,
  modelRouting,
  textFallbackModel,
  textFallbackModels,
  textFallbackDisabled,
  textMaxRetries,
  searchEnabled,
  searchApiKeys = {},
  searchTopic,
  searchDepth,
}: AiSettingsPayloadInput) => {
  const typedSearchKeys = submittedSearchKeys(searchApiKeys);
  return {
    usageMode,
    provider,
    ...(usageMode === 'workspace_key' && apiKey ? { apiKey } : {}),
    ...(usageMode === 'workspace_key'
      ? {
          textModel,
          imageModel,
          roleModels: submittedRoleModels(roleModels),
          ...(modelRouting
            ? {
                modelRouting: {
                  ...modelRouting,
                  advancedModel: modelRouting.advancedModel.trim(),
                },
              }
            : {}),
          ...(textFallbackModel !== undefined
            ? { textFallbackModel: textFallbackModel.trim() }
            : {}),
          ...(Array.isArray(textFallbackModels)
            ? {
                textFallbackModels: textFallbackModels
                  .map((model) => model.trim())
                  .filter(Boolean),
              }
            : {}),
          ...(typeof textFallbackDisabled === 'boolean'
            ? { textFallbackDisabled }
            : {}),
          ...(textMaxRetries !== undefined &&
          String(textMaxRetries).trim() !== '' &&
          Number.isFinite(Number(textMaxRetries))
            ? {
                textMaxRetries: Math.min(
                  5,
                  Math.max(0, Math.floor(Number(textMaxRetries)))
                ),
              }
            : {}),
        }
      : {}),
    // Search credentials and tuning are independent of generation mode.
    searchEnabled,
    /**
     * Everything else about search is a workspace-key setting, and in
     * `included` mode the screen is showing the operator's values rather than
     * the workspace's own. Sending them back would save somebody else's engine
     * as this workspace's (`content-factory-next-75xn.4`); the server already
     * refuses them in this mode, and the screen no longer offers them.
     *
     * `searchProvider` and `searchTaskProviders` are not here in either mode
     * any more. The door still accepts both, because rows written before
     * `content-factory-next-75xn.10` hold operator overrides that must keep
     * working; what changed is that this screen stopped asking, so it has
     * nothing to say about them and sending a value would mean overwriting an
     * override with a control the person never saw.
     */
    searchTopic,
    searchDepth,
    ...(Object.keys(typedSearchKeys).length
      ? { searchApiKeys: typedSearchKeys }
      : {}),
  };
};

/** The settings the door answers with, as much of them as the key card reads. */
export type StoredAiSettings = Partial<
  Pick<
    AiSettings,
    'usageMode' | 'workspaceProvider' | 'hasKey' | 'workspaceSearchKeys'
  >
>;

export type TypedKey =
  | { field: 'workspace-key'; key: string; provider: Provider }
  | { field: 'search-key'; engine: KeyedSearchProvider; key: string };

/**
 * Which provider a pasted AI key is saved for (review W3-20 F2): the one its
 * prefix names (`sk-or-` — OpenRouter, any other `sk-` — OpenAI), else the
 * provider the workspace's own key is filed under. A prefix of another
 * provider or engine (`sk-ant-`, `tvly-`, …) is refused, never saved: the key
 * would go to an endpoint that is not its own. The door refuses the same.
 */
export const aiKeyTarget = (
  workspaceProvider: Provider | null | undefined,
  key: string
): { provider: Provider } | { wrong: KeyOwner } => {
  const owner = keyOwnerOf(key);
  if (owner === 'openai' || owner === 'openrouter') return { provider: owner };
  if (owner) return { wrong: owner };
  return { provider: workspaceProvider ?? 'openai' };
};

/** A search key whose prefix names another engine or provider; `null` when it fits. */
export const wrongSearchKey = (
  engine: KeyedSearchProvider,
  key: string
): KeyOwner | null => {
  const owner = keyOwnerOf(key);
  return owner && owner !== engine ? owner : null;
};

/**
 * One key, and nothing else — for the agent's key card
 * (`content-factory-next-kcxz.10`), which posts a key straight to the settings
 * door so it never passes through the chat.
 *
 * Only the key goes (review W3-20 F3): a body rebuilt from a cached answer
 * carried the mode and the models as they were when the card was drawn, and
 * a later save could undo a mode switch approved since. The door leaves every
 * field a body does not name. An AI key names its provider and the mode it
 * means — a workspace key is the workspace running on its own key; the door
 * keeps the models when the provider stays and drops them when it changes.
 */
export const buildTypedKeyPayload = (typed: TypedKey) =>
  typed.field === 'workspace-key'
    ? {
        usageMode: 'workspace_key' as const,
        provider: typed.provider,
        apiKey: typed.key.trim(),
      }
    : { searchApiKeys: { [typed.engine]: typed.key.trim() } };

/**
 * Asking first is the whole point of this control, so the order lives in one
 * named place instead of being repeated per field: a declined confirmation
 * must reach neither the network nor the cache, and a rejected request must
 * not report success — that would tell the operator the key is gone while the
 * instance keeps billing it.
 */
export const removeStoredKey = async ({
  endpoint,
  confirm,
  request,
  onRemoved,
}: {
  endpoint: string;
  confirm: () => Promise<boolean>;
  request: (url: string, init: { method: string }) => Promise<{ ok: boolean }>;
  onRemoved: () => Promise<unknown>;
}): Promise<'declined' | 'removed' | 'failed'> => {
  if (!(await confirm())) return 'declined';
  try {
    const response = await request(endpoint, { method: 'DELETE' });
    if (!response.ok) return 'failed';
  } catch {
    return 'failed';
  }
  await onRemoved();
  return 'removed';
};

/**
 * Removing a stored key belongs to the field that holds it, not to the row of
 * page actions at the bottom: down there it read as a third sibling of Save,
 * and neither its target nor its consequence was visible from where the key
 * is. Inside the field it is unmistakable, and the confirmation carries the
 * consequence — the key is not recoverable and the capability stops.
 *
 * `ControlButton` rather than `Button`, because the mark's distance from the
 * field's edge is the field's decision and not the button's: `Button` brings
 * its own `px-[16px]`, which is exactly how this glyph came to stand ten
 * pixels further in than the chevron beside it. `ControlButton` contributes
 * the focus ring, the disabled state and `type="button"` and no geometry, so
 * `cf-field-action-inset` on the slot is the only thing placing it. The box is
 * the glyph's own width and the hit area is widened past it, which keeps the
 * pointer target at 28px without moving the mark.
 */
const ClearStoredKeyButton = ({
  label,
  hint,
  busy,
  onClear,
}: {
  label: string;
  /**
   * What happens after the press, shown on hover.
   *
   * Owner, 18.09.2026: «должно быть пояснение при наведении на крестик». The
   * name of the button says what it does — the tooltip says what a person is
   * left with, which for a reset is the whole question. It stays out of
   * `aria-label` because the name has to be short enough to tell two crosses
   * apart in a list of controls; the same sentence reaches the keyboard
   * through the `Hint` on the field's helper line, which is not clipped by the
   * field's `overflow-hidden` the way a bubble inside the box would be.
   */
  hint?: string;
  busy: boolean;
  onClear: () => void;
}) => (
  <ControlButton
    aria-label={label}
    title={hint ?? label}
    disabled={busy}
    onClick={onClear}
    className="relative inline-flex w-[12px] shrink-0 items-center justify-center rounded-[4px] text-cf-ink-muted transition-colors duration-state hover:text-cf-ink before:absolute before:-inset-x-[8px] before:inset-y-0 before:content-['']"
  >
    <CloseIconSmall />
  </ControlButton>
);

/**
 * A block inside the section: its name, and the hint that name needs — the
 * shared `FieldLabel` as a heading (`97dq.76`, audit §4.4). The hint stays a
 * sibling of the heading, never its child.
 */
const BlockHeading = ({
  title,
  hint,
  hintLabel,
}: {
  title: string;
  hint?: ReactNode;
  hintLabel?: string;
}) => (
  <FieldLabel
    headingLevel={5}
    label={title}
    hint={hint}
    hintLabel={hintLabel}
    labelClassName="cf-label-sm text-cf-ink-muted"
  />
);

const AiProviderComponent = ({
  sectionFilter = 'all',
}: {
  sectionFilter?: 'all' | 'ai' | 'media';
} = {}) => {
  const showAi = sectionFilter === 'all' || sectionFilter === 'ai';
  const showMedia = sectionFilter === 'all' || sectionFilter === 'media';
  const t = useT();
  const { language } = useVariables();
  const words = aiProviderCopy[resolveAiProviderLocale(language)];
  const rowWords = settingsWordsFor(language).global;
  const fetch = useFetch();
  const toaster = useToaster();

  const loadSettings = useCallback(
    async () => (await fetch('/settings/ai')).json(),
    []
  );
  const { data, mutate } = useSWR<AiSettings>('ai-provider', loadSettings, {
    revalidateOnFocus: false,
    revalidateIfStale: false,
  });

  const [provider, setProvider] = useState<Provider>('openai');
  const [usageMode, setUsageMode] = useState<UsageMode>(
    data?.usageMode || 'workspace_key'
  );
  const [apiKey, setApiKey] = useState('');
  const [textModel, setTextModel] = useState('');
  const [imageModel, setImageModel] = useState('');
  const [roleModels, setRoleModels] = useState<RoleModels>({});
  const [modelRouting, setModelRouting] = useState<ModelRouting>();
  const [textFallbackModel, setTextFallbackModel] = useState<string>();
  const [textFallbackModels, setTextFallbackModels] = useState<string[]>();
  const [textFallbackDisabled, setTextFallbackDisabled] = useState<boolean>();
  const [textMaxRetries, setTextMaxRetries] = useState<number | string>();
  const [newFallbackDraft, setNewFallbackDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [searchEnabled, setSearchEnabled] = useState(false);
  const [searchApiKeys, setSearchApiKeys] = useState<SearchKeyDrafts>({});
  const [searchTopic, setSearchTopic] = useState<'general' | 'news'>('general');
  const [searchDepth, setSearchDepth] = useState<'basic' | 'advanced'>(
    data?.searchDepth || 'advanced'
  );
  // Which engine's key is being removed, so only that field's button waits.
  const [clearingSearch, setClearingSearch] =
    useState<KeyedSearchProvider | null>(null);

  useEffect(() => {
    if (!data) return;
    setUsageMode(data.usageMode);
    setProvider(data.provider);
    setTextModel(data.textModel);
    setImageModel(data.imageModel);
    setRoleModels(data.roleModels || {});
    setModelRouting(data.modelRouting);
    setTextFallbackModel(undefined);
    // Older response fields may contain the effective default list. The
    // explicit inheritance marker wins, so unrelated edits do not pin it.
    setTextFallbackModels(
      data.textChain?.inheritedDefault === true
        ? undefined
        : data.textFallbackModels ?? data.textChain?.configuredFallbackModels
    );
    setTextFallbackDisabled(data.textFallbackDisabled);
    // The response includes effective retries. Keep it as a placeholder until
    // edited, so an unrelated autosave does not turn inheritance into a pin.
    setTextMaxRetries(undefined);
    setSearchEnabled(data.searchEnabled);
    setSearchTopic(data.searchTopic);
    setSearchDepth(data.searchDepth);
  }, [data]);

  /**
   * What the form holds right now, readable from a callback that was created
   * before the last keystroke.
   *
   * Autosave posts the whole settings object, not the one field that changed,
   * so it has to read the other eight from somewhere. A dependency list would
   * do it and would also rebuild every handler on every character typed into
   * a model id; `email-notifications.component.tsx` solved the same problem
   * the same way.
   */
  const loadedSettingsRef = useRef(data);
  loadedSettingsRef.current = data;
  const formRef = useRef({
    usageMode,
    provider,
    textModel,
    imageModel,
    roleModels,
    modelRouting,
    textFallbackModel,
    textFallbackModels,
    textFallbackDisabled,
    textMaxRetries,
    searchEnabled,
    searchTopic,
    searchDepth,
  });
  formRef.current = {
    usageMode,
    provider,
    textModel,
    imageModel,
    roleModels,
    modelRouting,
    textFallbackModel,
    textFallbackModels,
    textFallbackDisabled,
    textMaxRetries,
    searchEnabled,
    searchTopic,
    searchDepth,
  };

  /**
   * Save without being asked — everything except a key.
   *
   * Owner, 13.09.2026: «обязательно нажимать „Сохранить“ или есть
   * автосохранение?… я бы использовал автосохранение, и если человек очень
   * хочет, он может нажать и сохранить». Three of the four sections on this
   * tab already saved themselves, and the fourth had a button whose own
   * «remove key» control worked around it.
   *
   * A key is the exception and not an oversight. It is a secret, a keystroke
   * is not a decision to publish one, and a field that posted `sk-` as it was
   * being pasted would put a fragment of a credential into the request log of
   * every hop between here and the database. So `apiKey` and `searchApiKeys`
   * are empty on this path by construction rather than by being filtered
   * later: there is no value of the form state that makes this call carry one.
   */
  const autosave = useCallback(
    async (patch: Partial<typeof formRef.current> = {}) => {
      // While the usage mode changes, the form still holds the previous
      // mode's settings. Wait for GET before those values can be written.
      if (formRef.current.usageMode !== loadedSettingsRef.current?.usageMode)
        return;
      const next = { ...formRef.current, ...patch };
      try {
        const response = await fetch('/settings/ai', {
          method: 'POST',
          body: JSON.stringify(
            buildAiSettingsPayload({
              ...next,
              apiKey: '',
              searchApiKeys: {},
            })
          ),
        });
        if (!response.ok) throw new Error();
        await mutate();
        // The same announcement the other three sections of this tab make, so
        // «it saved» reads the same way wherever a person happens to be.
        toaster.show(t('settings_updated', 'Settings updated'), 'success');
      } catch {
        toaster.show(
          t('ai_provider_save_failed', 'Could not save the provider settings'),
          'warning'
        );
      }
    },
    []
  );

  /**
   * The usage-mode switch sends the mode and nothing else (review W3-20 F1).
   * On «Ключи системы» the form holds the operator's provider and models; the
   * whole-form autosave sent them back as the workspace's when the person
   * returned to «Свой ключ», and the workspace's key went to the operator's
   * provider. The door leaves every field a body does not name.
   */
  const saveMode = useCallback(async (next: UsageMode) => {
    try {
      const response = await fetch('/settings/ai', {
        method: 'POST',
        body: JSON.stringify({ usageMode: next }),
      });
      if (!response.ok) throw new Error();
      await mutate();
      toaster.show(t('settings_updated', 'Settings updated'), 'success');
    } catch {
      setUsageMode(loadedSettingsRef.current?.usageMode ?? next);
      toaster.show(
        t('ai_provider_save_failed', 'Could not save the provider settings'),
        'warning'
      );
    }
  }, []);

  /**
   * Model ids belong to their provider: `gpt-4.1` is not a valid OpenRouter id,
   * and `openai/gpt-5.6-luna` means nothing to OpenAI. The loaded values are the
   * ones in effect, so keeping them across a provider switch would save a model
   * the new provider rejects — and that failure would surface later, as an error
   * from the provider during generation, not here. Switching therefore empties
   * both fields and lets the backend apply that provider's default; switching
   * back restores what is actually stored.
   */
  const changeProvider = useCallback(
    (next: Provider) => {
      setProvider(next);
      const returning = next === data?.provider;
      // A stored key belongs to the provider it was saved for (review W3-20
      // F1): the door keeps that provider until a key for the new one comes
      // with it. So the switch waits for «Сохранить» with the new key, and
      // the key field says so, instead of an autosave the door would ignore.
      const waitsForKey =
        !returning &&
        !!data?.hasKey &&
        formRef.current.usageMode === 'workspace_key';
      const nextText = returning ? data?.textModel || '' : '';
      const nextImage = returning ? data?.imageModel || '' : '';
      // Role ids belong to their provider for exactly the same reason, and a
      // routed role left behind after a switch would send that one call to an
      // id the new provider has never heard of.
      const nextRoles = returning ? data?.roleModels || {} : {};
      setTextModel(nextText);
      setImageModel(nextImage);
      setRoleModels(nextRoles);
      const nextRouting = returning
        ? data?.modelRouting
        : modelRouting
        ? { ...modelRouting, advancedModel: '' }
        : undefined;
      const nextFallbackModels =
        returning && data?.textChain?.inheritedDefault !== true
          ? data?.textFallbackModels ?? data?.textChain?.configuredFallbackModels
          : undefined;
      setModelRouting(nextRouting);
      setTextFallbackModels(nextFallbackModels);
      setTextFallbackModel(returning ? undefined : '');
      setTextFallbackDisabled(returning ? data?.textFallbackDisabled : false);
      if (waitsForKey) return;
      autosave({
        provider: next,
        textModel: nextText,
        imageModel: nextImage,
        roleModels: nextRoles,
        modelRouting: nextRouting,
        textFallbackModel: returning ? undefined : '',
        textFallbackModels: nextFallbackModels,
        textFallbackDisabled: returning ? data?.textFallbackDisabled : false,
      });
    },
    [data, modelRouting, autosave]
  );

  /**
   * Whether an engine has a key of its own to spend.
   *
   * Read from the map, and from the old single flag when the response predates
   * it: that one could only ever mean «the workspace's engine has a key», so
   * that is the only thing it is allowed to answer here.
   */
  const hasStoredSearchKey = useCallback(
    (engine: SearchProvider) =>
      data?.workspaceSearchKeys?.[engine] ??
      (engine === data?.searchProvider && !!data?.hasSearchKey),
    [data]
  );

  /** Own-over-system credentials currently available to routing. */
  const hasResolvedSearchKey = useCallback(
    (engine: SearchProvider) => !!data?.searchKeys?.[engine],
    [data]
  );

  /**
   * The one sentence that replaced four selectors.
   *
   * It is computed rather than written down because the routing is: the same
   * keys that decide what the server does decide what this says, so there is
   * no state in which the screen claims an engine the next search will not
   * use. When no engine has anything to spend it says that instead of naming
   * one, which is the case the old «Поисковый сервер» selector answered by
   * silently switching the whole lane off.
   */
  const routing = useMemo(() => {
    const engines = SEARCH_TASKS.map((task) =>
      searchEngineForTask(task, {
        provider: data?.searchProvider || 'tavily',
        taskProviders: data?.searchTaskProviders,
        hasKey: hasResolvedSearchKey,
      })
    );
    const payable = engines.some(
      (engine) =>
        !searchProviderNeedsKey(engine) || hasResolvedSearchKey(engine)
    );
    /**
     * В режиме ключей системы «сохраните свой ключ или включите ключи системы»
     * было бы советом человеку, который ключи системы уже включил: заводит их
     * не область, а суперадмин инстанса. Строка называет того, кто может.
     */
    if (!payable)
      return {
        line: words.search.routingNone,
        payable,
      };
    return {
      payable,
      line: words.search.routing(
        SEARCH_TASKS.map((task, index) => ({
          task: words.search.tasks[task].label,
          engine: words.search.engines[engines[index]].name,
        }))
      ),
    };
  }, [data, hasResolvedSearchKey, words]);

  // Only OpenRouter publishes a catalogue; for OpenAI the fields stay free text.
  const loadModels = useCallback(
    async () => (await fetch('/settings/ai/models')).json(),
    []
  );
  const { data: models } = useSWR<ModelList>(
    provider === 'openrouter' ? 'ai-models' : null,
    loadModels,
    { revalidateOnFocus: false, revalidateIfStale: false }
  );

  const textOptions = useMemo(() => models?.text || [], [models]);
  const imageOptions = useMemo(() => models?.image || [], [models]);

  const orderedFallbacks =
    textFallbackModels ??
    (provider === data?.provider
      ? data?.textChain?.fallbackModels
      : undefined) ??
    [];
  const fallbackDisabled =
    textFallbackDisabled ?? data?.textChain?.fallbackDisabled ?? false;
  const commitFallback = (models: string[] | undefined, disabled: boolean) => {
    // Undefined plus the legacy empty field means reset; [] is an explicit opt-out.
    const legacyReset = models === undefined ? '' : undefined;
    setTextFallbackModel(legacyReset);
    setTextFallbackModels(models);
    setTextFallbackDisabled(disabled);
    void autosave({
      textFallbackModel: legacyReset,
      textFallbackModels: models,
      textFallbackDisabled: disabled,
    });
  };
  const moveFallback = (index: number, delta: -1 | 1) => {
    const next = [...orderedFallbacks];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    commitFallback(next, fallbackDisabled);
  };

  /**
   * The explicit save, which exists for exactly one reason: it is the only
   * path a key travels. Everything else on this screen has already saved
   * itself by the time the button is reached, which is why the button no
   * longer says anything different when it is pressed with nothing typed.
   */
  const save = useCallback(async () => {
    setSaving(true);
    try {
      const response = await fetch('/settings/ai', {
        method: 'POST',
        body: JSON.stringify(
          buildAiSettingsPayload({
            usageMode,
            provider,
            apiKey,
            textModel,
            imageModel,
            roleModels,
            modelRouting,
            textFallbackModel,
            textFallbackModels,
            textFallbackDisabled,
            textMaxRetries,
            searchEnabled,
            searchApiKeys,
            searchTopic,
            searchDepth,
          })
        ),
      });
      if (!response.ok) throw new Error();
      setApiKey('');
      setSearchApiKeys({});
      await mutate();
      toaster.show(
        t('ai_provider_saved', 'Provider settings saved'),
        'success'
      );
    } catch {
      toaster.show(
        t('ai_provider_save_failed', 'Could not save the provider settings'),
        'warning'
      );
    } finally {
      setSaving(false);
    }
  }, [
    usageMode,
    provider,
    apiKey,
    textModel,
    imageModel,
    roleModels,
    modelRouting,
    textFallbackModel,
    textFallbackModels,
    textFallbackDisabled,
    textMaxRetries,
    searchEnabled,
    searchApiKeys,
    searchTopic,
    searchDepth,
  ]);

  const clearKey = useCallback(async () => {
    setClearing(true);
    const outcome = await removeStoredKey({
      endpoint: '/settings/ai/key',
      confirm: () =>
        deleteDialog(
          t(
            'ai_key_remove_confirm',
            'The stored key is removed and cannot be recovered. The editor assistant, post generator, image generation and autopost rewriting stop until a new key is saved.'
          ),
          t('ai_key_remove_approve', 'Yes, remove the key'),
          t('ai_key_remove_title', 'Remove the stored key?')
        ),
      request: fetch,
      onRemoved: mutate,
    });
    setClearing(false);
    if (outcome === 'removed') {
      toaster.show(t('ai_key_removed', 'Stored key removed'), 'success');
    } else if (outcome === 'failed') {
      toaster.show(
        t('ai_key_remove_failed', 'Could not remove the stored key'),
        'warning'
      );
    }
  }, []);

  /**
   * Remove one engine's stored key.
   *
   * The engine travels in the query string because that is what the door
   * reads, and the confirmation names the same engine: «the stored key» was an
   * honest sentence while a workspace had one, and is a guess now that it has
   * two. There is no all-engines form any more: it existed for the included
   * mode, and on the system keys a workspace administrator no longer removes
   * anything (`content-factory-next-75xn.26`).
   */
  const clearSearchKey = useCallback(
    async (engine: KeyedSearchProvider) => {
      setClearingSearch(engine);
      const outcome = await removeStoredKey({
        endpoint: `/settings/ai/search-key?provider=${engine}`,
        confirm: () =>
          deleteDialog(
            words.search.engines[engine].removeKeyConfirm,
            t('search_key_remove_approve', 'Yes, remove the key'),
            t('search_key_remove_title', 'Remove the stored search key?')
          ),
        request: fetch,
        onRemoved: async () => {
          setSearchApiKeys((current) => ({ ...current, [engine]: '' }));
          await mutate();
        },
      });
      setClearingSearch(null);
      if (outcome === 'removed') {
        toaster.show(
          t('search_key_removed', 'Stored search key removed'),
          'success'
        );
      } else if (outcome === 'failed') {
        toaster.show(
          t('search_key_remove_failed', 'Could not remove the search key'),
          'warning'
        );
      }
    },
    [words]
  );

  /**
   * Which of the two scenarios the person picked.
   *
   * Owner, 13.09.2026: «мы смешали два сценария». On the system keys there is
   * nothing to fill in, and the screen was still showing nine disabled fields
   * holding the operator's values — a form that looks like a form and refuses
   * to be one. On their own key, everything is theirs to set. So the fields
   * are absent rather than disabled, and the one line above says so.
   */
  const ownKeys =
    usageMode === 'workspace_key' && data?.usageMode === 'workspace_key';

  const allowanceLine =
    usageMode === 'included'
      ? data?.includedRestrictionReason === 'managed_unavailable'
        ? t('ai_usage_managed_unavailable')
        : data?.includedUnlimited
        ? t('ai_allowance_unlimited', 'System keys: no limit')
        : data?.includedRestrictionReason === 'quota_exhausted'
        ? t('ai_usage_exhausted')
        : data?.includedRestrictionReason === null
        ? `${data.includedRemainingOperations} / ${
            data.includedMonthlyOperations
          } · ${t('billing_period', 'Billing period')}`
        : t('ai_usage_zero_quota')
      : t('ai_usage_workspace_mode');
  /**
   * The allowance as a gauge, where there is one to draw: the included mode
   * with a live monthly quota. The bar is the share still left — the same
   * reading as the numbers under it, «remaining / monthly» — so the two never
   * disagree about which way is full (`97dq.51`, «расход — полоской»).
   */
  const allowanceShare =
    usageMode === 'included' &&
    data?.includedRestrictionReason === null &&
    !data.includedUnlimited &&
    (data.includedMonthlyOperations ?? 0) > 0
      ? ((data.includedRemainingOperations ?? 0) /
          (data.includedMonthlyOperations ?? 1)) *
        100
      : null;

  const totalUsageOperations = useMemo(() => {
    const byMember = data?.usageByMember?.reduce(
      (sum, member) => sum + (member.operations || 0),
      0
    );
    if (byMember && byMember > 0) return byMember;
    return (
      data?.usageByRole?.reduce(
        (sum, row) => sum + (row.operations || 0),
        0
      ) ?? 0
    );
  }, [data?.usageByMember, data?.usageByRole]);

  const customAdvancedCount = useMemo(() => {
    let count = 0;
    if (modelRouting?.enabled) count += 1;
    if (modelRouting?.advancedModel?.trim()) count += 1;
    if (modelRouting?.advancedFlex) count += 1;
    count += AI_ROLES.filter((role) => Boolean(roleModels[role]?.trim())).length;
    if (textFallbackModels !== undefined || fallbackDisabled) count += 1;
    if (textMaxRetries !== undefined && String(textMaxRetries).trim() !== '')
      count += 1;
    return count;
  }, [
    fallbackDisabled,
    modelRouting,
    roleModels,
    textFallbackModels,
    textMaxRetries,
  ]);

  const fallbackBadge =
    fallbackDisabled || textFallbackModels?.length === 0
      ? { tone: 'warning' as const, text: words.routing.fallbackStatusOff }
      : textFallbackModels === undefined
        ? { tone: 'neutral' as const, text: words.routing.fallbackStatusDefault }
        : {
            tone: 'accent' as const,
            text: words.routing.fallbackStatusCustom(orderedFallbacks.length),
          };

  const fallbackHintDetail =
    fallbackDisabled || textFallbackModels?.length === 0
      ? words.routing.fallbackExplicitEmpty
      : textFallbackModels === undefined
        ? `${words.routing.fallbackInherited}${
            orderedFallbacks.length > 0
              ? ` ${words.routing.fallbackEffective(orderedFallbacks.join(' → '))}`
              : ''
          }`
        : words.routing.fallbackEffective(orderedFallbacks.join(' → '));

  /*
    Two rows of «Глобальные настройки» rather than one card
    (`content-factory-next-97dq.51`): «ИИ» — whose keys and what was spent —
    and «Веб-исследование». Every control, gate and handler is the one that
    was here; only where each one stands has changed.
  */
  return (
    <>
      {showAi && (
        <SettingsSection
          layout="row"
          title={rowWords.aiTitle}
          hintLabel={words.hintFor(rowWords.aiTitle)}
          hint={rowWords.ai}
        >
          <div className="flex flex-wrap items-end justify-between gap-[16px]">
            <LabelledField
              id="ai-usage-mode"
              label={t('ai_usage_mode')}
              hintLabel={words.hintFor(t('ai_usage_mode'))}
              hint={words.usageModeHint}
              className="w-full sm:w-[280px]"
            >
              <Select
                id="ai-usage-mode"
                disabled={!data || usageMode !== data.usageMode}
                label=""
                name="usageMode"
                value={usageMode}
                disableForm={true}
                hideErrors={true}
                onChange={(event: React.ChangeEvent<HTMLSelectElement>) => {
                  const next =
                    event.target.value === 'included'
                      ? 'included'
                      : 'workspace_key';
                  setUsageMode(next);
                  void saveMode(next);
                }}
              >
                <option value="included">{t('ai_usage_included')}</option>
                <option value="workspace_key">
                  {t('ai_usage_workspace_key')}
                </option>
              </Select>
            </LabelledField>

            <div
              data-ai-allowance="true"
              className="flex min-w-0 flex-1 flex-col gap-[8px]"
            >
              {allowanceShare !== null ? (
                <Progress
                  mode="percent"
                  value={allowanceShare}
                  label={rowWords.allowanceBar}
                  valueText={allowanceLine}
                />
              ) : null}
              <p className="cf-body-sm text-cf-ink-muted [text-wrap:pretty]">
                {allowanceLine}
              </p>
            </div>
          </div>

          {ownKeys && (
            <>
              <div
                data-ai-main-fields="true"
                className="grid grid-cols-1 items-start gap-x-[16px] gap-y-[16px] lg:grid-cols-2"
              >
                <LabelledField
                  id="ai-provider-name"
                  label={t('provider', 'Provider')}
                  hintLabel={words.hintFor(t('provider', 'Provider'))}
                  hint={words.fields.provider}
                >
                  <Select
                    id="ai-provider-name"
                    label=""
                    name="provider"
                    value={provider}
                    disableForm={true}
                    hideErrors={true}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                      changeProvider(e.target.value as Provider)
                    }
                  >
                    <option value="openai">OpenAI</option>
                    <option value="openrouter">OpenRouter</option>
                  </Select>
                </LabelledField>

                <LabelledField
                  id="ai-api-key"
                  label={t('api_key', 'API key')}
                  hintLabel={words.hintFor(t('api_key', 'API key'))}
                  hint={words.fields.key}
                >
                  <Input
                    id="ai-api-key"
                    label=""
                    name="apiKey"
                    secret={true}
                    value={apiKey}
                    disableForm={true}
                    action={
                      data?.hasKey ? (
                        <ClearStoredKeyButton
                          label={t('remove_stored_key', 'Remove stored key')}
                          busy={clearing}
                          onClear={clearKey}
                        />
                      ) : undefined
                    }
                    placeholder={
                      data?.hasKey
                        ? t(
                            'ai_key_set_placeholder',
                            'A key is saved — type to replace it'
                          )
                        : t('ai_key_empty_placeholder', 'Paste your key')
                    }
                    helper={
                      data?.hasKey &&
                      data.workspaceProvider &&
                      provider !== data.workspaceProvider
                        ? words.keyForProvider(
                            PROVIDER_NAMES[data.workspaceProvider],
                            PROVIDER_NAMES[provider]
                          )
                        : !data?.hasKey
                          ? words.apiKeyMissingShort
                          : words.apiKeySavedShort
                    }
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setApiKey(e.target.value)
                    }
                  />
                </LabelledField>

                <ModelField
                  id="ai-text-model"
                  label={t('text_ai', 'AI for text')}
                  hintLabel={words.hintFor(t('text_ai', 'AI for text'))}
                  hint={
                    provider === 'openrouter'
                      ? `${words.fields.textModel} ${t(
                          'text_model_hint_openrouter',
                          'Only models that support structured output and tools are listed — the generator depends on both.'
                        )}`
                      : words.fields.textModel
                  }
                  placeholder={t('provider_default_model', 'Provider default')}
                  value={textModel}
                  options={textOptions}
                  listId="ai-text-models"
                  onChange={setTextModel}
                  onCommit={autosave}
                />

                <ModelField
                  id="ai-image-model"
                  label={t('image_ai', 'AI for images')}
                  hintLabel={words.hintFor(t('image_ai', 'AI for images'))}
                  hint={
                    provider === 'openrouter'
                      ? `${words.fields.imageModel} ${t(
                          'image_model_hint_openrouter',
                          'Only models that can return an image are listed.'
                        )}`
                      : words.fields.imageModel
                  }
                  placeholder={t('provider_default_model', 'Provider default')}
                  value={imageModel}
                  options={imageOptions}
                  listId="ai-image-models"
                  onChange={setImageModel}
                  onCommit={autosave}
                />
              </div>

              <Disclosure
                className="flex flex-col border-t border-cf-border pt-[8px]"
                summary={
                  <span
                    data-ai-advanced-summary="true"
                    className="cf-body-sm text-cf-ink"
                  >
                    {words.routing.advancedTitle} ·{' '}
                    {customAdvancedCount > 0
                      ? words.routing.advancedSummaryCustom(customAdvancedCount)
                      : words.routing.advancedSummaryDefault}
                  </span>
                }
                contentClassName="flex flex-col gap-[16px] pt-[12px]"
              >
                <ModelRoutingFields
                  idPrefix="ai"
                  value={modelRouting}
                  roleModels={roleModels}
                  primaryModel={textModel}
                  textOptions={textOptions}
                  imageOptions={imageOptions}
                  words={words}
                  onRoutingChange={setModelRouting}
                  onRoutingCommit={(next) => {
                    setModelRouting(next);
                    void autosave({ modelRouting: next });
                  }}
                  onRoleChange={(role, model) =>
                    setRoleModels((current) => ({ ...current, [role]: model }))
                  }
                  onRoleCommit={autosave}
                />

                <div
                  data-ai-fallback-settings="true"
                  className="flex flex-col gap-[12px] border-t border-cf-border pt-[16px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-[8px]">
                    <BlockHeading
                      title={words.routing.fallbackTitle}
                      hintLabel={words.hintFor(words.routing.fallbackTitle)}
                      hint={
                        <span className="flex flex-col gap-[8px]">
                          <span className="block">
                            {words.routing.fallbackHint}
                          </span>
                          <span
                            data-ai-fallback-state="true"
                            className="block text-cf-ink-muted"
                          >
                            {fallbackHintDetail}
                          </span>
                        </span>
                      }
                    />
                    <Status tone={fallbackBadge.tone}>
                      {fallbackBadge.text}
                    </Status>
                  </div>
                  <ol className="flex flex-col gap-[8px]">
                    {orderedFallbacks.map((model, index) => (
                      <li
                        key={model}
                        className="flex min-w-0 flex-wrap items-center justify-between gap-[8px]"
                      >
                        <span className="cf-body-sm min-w-0 break-all text-cf-ink">
                          {index + 1}. {model}
                        </span>
                        <span className="flex flex-wrap items-center gap-[4px]">
                          <Button
                            density="dense"
                            variant="quiet"
                            aria-label={`${words.routing.moveUp}: ${model}`}
                            disabled={index === 0}
                            onClick={() => moveFallback(index, -1)}
                          >
                            {words.routing.moveUp}
                          </Button>
                          <Button
                            density="dense"
                            variant="quiet"
                            aria-label={`${words.routing.moveDown}: ${model}`}
                            disabled={index === orderedFallbacks.length - 1}
                            onClick={() => moveFallback(index, 1)}
                          >
                            {words.routing.moveDown}
                          </Button>
                          <Button
                            density="dense"
                            variant="quiet"
                            aria-label={`${words.routing.remove}: ${model}`}
                            onClick={() => {
                              commitFallback(
                                orderedFallbacks.filter((_, i) => i !== index),
                                fallbackDisabled
                              );
                              document
                                .getElementById('ai-fallback-add')
                                ?.focus();
                            }}
                          >
                            {words.routing.remove}
                          </Button>
                        </span>
                      </li>
                    ))}
                  </ol>
                  <div className="flex flex-wrap items-end gap-[8px]">
                    <div className="min-w-0 flex-1">
                      <LabelledField
                        id="ai-fallback-add"
                        label={words.routing.fallbackModel}
                      >
                        <Input
                          id="ai-fallback-add"
                          name="ai-fallback-add"
                          label=""
                          disableForm={true}
                          value={newFallbackDraft}
                          list="ai-text-models"
                          onChange={(
                            event: React.ChangeEvent<HTMLInputElement>
                          ) => setNewFallbackDraft(event.target.value)}
                        />
                      </LabelledField>
                    </div>
                    <Button
                      variant="secondary"
                      disabled={!newFallbackDraft.trim()}
                      onClick={() => {
                        const candidate = newFallbackDraft.trim();
                        if (!candidate) return;
                        commitFallback(
                          [
                            ...orderedFallbacks.filter(
                              (model) => model !== candidate
                            ),
                            candidate,
                          ],
                          false
                        );
                        setNewFallbackDraft('');
                      }}
                    >
                      {words.routing.fallbackAdd}
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-[12px]">
                    <CheckboxField
                      name="ai-fallback-disabled"
                      label={words.routing.fallbackDisabled}
                      checked={fallbackDisabled}
                      onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
                        const disabled = event.target.checked;
                        commitFallback(
                          disabled
                            ? textFallbackModels
                            : orderedFallbacks.length
                              ? textFallbackModels
                              : undefined,
                          disabled
                        );
                      }}
                    />
                    <Button
                      variant="quiet"
                      onClick={() => commitFallback(undefined, false)}
                    >
                      {words.routing.fallbackReset}
                    </Button>
                  </div>
                  <LabelledField
                    id="ai-text-max-retries"
                    label={words.routing.retries}
                    hintLabel={words.hintFor(words.routing.retries)}
                    hint={words.routing.retriesHint}
                  >
                    <Input
                      id="ai-text-max-retries"
                      name="ai-text-max-retries"
                      label=""
                      type="number"
                      min={0}
                      max={5}
                      step={1}
                      inputMode="numeric"
                      disableForm={true}
                      value={
                        textMaxRetries === undefined
                          ? ''
                          : String(textMaxRetries)
                      }
                      placeholder={
                        data?.textMaxRetries === undefined &&
                        data?.textChain?.maxRetries === undefined
                          ? words.routing.defaultValue
                          : String(
                              data?.textMaxRetries ?? data?.textChain?.maxRetries
                            )
                      }
                      fieldClassName="w-[88px]"
                      onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                        setTextMaxRetries(event.target.value)
                      }
                      onBlur={() => autosave()}
                    />
                  </LabelledField>
                </div>
              </Disclosure>

              {provider === 'openrouter' && models?.error && (
                <div className="cf-body-sm text-cf-danger">
                  {t(
                    'ai_models_unavailable',
                    'Could not reach the OpenRouter catalogue. You can still type a model id.'
                  )}
                </div>
              )}
            </>
          )}

          <Disclosure
            className="flex flex-col border-t border-cf-border pt-[8px]"
            summary={
              <span
                data-ai-usage-summary="true"
                className="cf-body-sm text-cf-ink"
              >
                {words.usageDisclosureTitle} ·{' '}
                {words.usageDisclosureTotal(totalUsageOperations)}
              </span>
            }
            contentClassName="pt-[12px]"
          >
            <div className="grid gap-[20px] sm:grid-cols-2">
              <div data-ai-usage="member" className="flex flex-col gap-[8px]">
                <BlockHeading
                  title={t(
                    'ai_usage_by_member',
                    'AI usage by member, this period'
                  )}
                  hintLabel={words.hintFor(
                    t('ai_usage_by_member', 'AI usage by member, this period')
                  )}
                  hint={words.usageNoneHint}
                />
                {data?.usageByMember?.length ? (
                  <div className="flex flex-col gap-[4px]">
                    {data.usageByMember.map((member) => (
                      <div
                        key={member.userId ?? 'unattributed'}
                        className="flex items-baseline justify-between gap-[16px] cf-body-sm text-cf-ink"
                      >
                        <span
                          className="truncate"
                          title={
                            member.name ? member.email ?? undefined : undefined
                          }
                        >
                          {member.name ||
                            member.email ||
                            t(
                              'ai_usage_scheduled_work',
                              'Scheduled and API work'
                            )}
                        </span>
                        <span className="cf-caption text-cf-ink-muted">
                          {member.operations}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-baseline justify-between gap-[16px] cf-body-sm text-cf-ink">
                    <span className="truncate">{words.usageNone}</span>
                    <span className="cf-caption text-cf-ink-muted">0</span>
                  </div>
                )}
              </div>

              <div data-ai-usage="role" className="flex flex-col gap-[8px]">
                <BlockHeading
                  title={t('ai_usage_by_role', 'AI usage by role, this period')}
                  hintLabel={words.hintFor(
                    t('ai_usage_by_role', 'AI usage by role, this period')
                  )}
                  hint={words.usageNoneHint}
                />
                {data?.usageByRole?.length ? (
                  <div className="flex flex-col gap-[4px]">
                    {data.usageByRole.map((row) => (
                      <div
                        key={row.role ?? 'unrecorded'}
                        className="flex items-baseline justify-between gap-[16px] cf-body-sm text-cf-ink"
                      >
                        <span className="truncate">
                          {row.role
                            ? t(`ai_role_${row.role}`, row.role)
                            : t(
                                'ai_usage_role_unknown',
                                'Recorded before roles'
                              )}
                        </span>
                        <span className="cf-caption text-cf-ink-muted">
                          {row.operations}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-col gap-[4px]">
                    {AI_ROLES.map((role) => (
                      <div
                        key={role}
                        className="flex items-baseline justify-between gap-[16px] cf-body-sm text-cf-ink"
                      >
                        <span className="truncate">
                          {t(`ai_role_${role}`, role)}
                        </span>
                        <span className="cf-caption text-cf-ink-muted">0</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </Disclosure>
        </SettingsSection>
      )}

      {showAi && (
        <SettingsSection
          layout="row"
          title={t('web_search', 'Web research')}
          hintLabel={words.hintFor(t('web_search', 'Web research'))}
          hint={
            <span className="flex flex-col gap-[8px]">
              <span className="block">{words.search.what}</span>
              {ownKeys ? (
                <span
                  data-search-routing="true"
                  className="block text-cf-ink-muted"
                >
                  {routing.line}
                </span>
              ) : (
                <span
                  data-search-system-keys="true"
                  className="block text-cf-ink-muted"
                >
                  {words.search.systemKeys}
                </span>
              )}
            </span>
          }
        >
          {ownKeys && !routing.payable && (
            <p
              data-search-routing="true"
              role="status"
              className="cf-body-sm text-cf-warning [text-wrap:pretty]"
            >
              {routing.line}
            </p>
          )}

          {ownKeys && (
            <div className="grid grid-cols-1 items-start gap-[16px] lg:grid-cols-2">
              {KEYED_SEARCH_PROVIDERS.map((engine) => {
                const keyLabel = `${words.search.engines[engine].keyLabel} — ${
                  hasStoredSearchKey(engine)
                    ? words.search.keyOwn
                    : words.search.keySystem
                }`;
                return (
                  <LabelledField
                    key={engine}
                    id={`ai-search-key-${engine}`}
                    label={keyLabel}
                    hintLabel={words.hintFor(
                      words.search.engines[engine].keyLabel
                    )}
                    hint={words.search.engines[engine].what}
                  >
                    <Input
                      id={`ai-search-key-${engine}`}
                      label=""
                      name={`searchApiKey-${engine}`}
                      secret={true}
                      value={searchApiKeys[engine] || ''}
                      disableForm={true}
                      action={
                        hasStoredSearchKey(engine) ? (
                          <ClearStoredKeyButton
                            label={words.search.returnToSystem(
                              words.search.engines[engine].name
                            )}
                            hint={words.search.returnToSystemHint}
                            busy={clearingSearch === engine}
                            onClear={() => clearSearchKey(engine)}
                          />
                        ) : undefined
                      }
                      placeholder={
                        hasStoredSearchKey(engine)
                          ? words.search.keySavedPlaceholder
                          : words.search.keyEmptyPlaceholder
                      }
                      helper={
                        hasStoredSearchKey(engine) ? (
                          <span className="flex flex-wrap items-center gap-[4px]">
                            {words.apiKeySavedShort}
                            <Hint
                              label={words.hintFor(
                                words.search.returnToSystem(
                                  words.search.engines[engine].name
                                )
                              )}
                              side="start"
                            >
                              {words.search.returnToSystemExplain(
                                words.search.engines[engine].name
                              )}
                            </Hint>
                          </span>
                        ) : undefined
                      }
                      onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                        setSearchApiKeys((current) => ({
                          ...current,
                          [engine]: event.target.value,
                        }))
                      }
                    />
                  </LabelledField>
                );
              })}
            </div>
          )}

          <div
            data-search-selects="true"
            className="grid gap-[16px] sm:grid-cols-[repeat(2,240px)]"
          >
            <LabelledField
              id="ai-search-topic"
              label={t('search_topic', 'Search topic')}
              hintLabel={words.hintFor(t('search_topic', 'Search topic'))}
              hint={words.fields.searchTopic}
            >
              <Select
                id="ai-search-topic"
                disabled={usageMode !== data?.usageMode}
                label=""
                name="searchTopic"
                value={searchTopic}
                disableForm={true}
                hideErrors={true}
                onChange={(event: React.ChangeEvent<HTMLSelectElement>) => {
                  const next =
                    event.target.value === 'news' ? 'news' : 'general';
                  setSearchTopic(next);
                  autosave({ searchTopic: next });
                }}
              >
                <option value="general">
                  {t('search_topic_general', 'General')}
                </option>
                <option value="news">{t('search_topic_news', 'News')}</option>
              </Select>
            </LabelledField>

            <LabelledField
              id="ai-search-depth"
              label={t('search_depth', 'Search depth')}
              hintLabel={words.hintFor(t('search_depth', 'Search depth'))}
              hint={t(
                'tavily_search_mode',
                'Tavily uses the selected search depth with full page content. Fresh requests use news results from the past week.'
              )}
            >
              <Select
                id="ai-search-depth"
                disabled={usageMode !== data?.usageMode}
                label=""
                name="searchDepth"
                value={searchDepth}
                disableForm={true}
                hideErrors={true}
                onChange={(event: React.ChangeEvent<HTMLSelectElement>) => {
                  const next =
                    event.target.value === 'advanced' ? 'advanced' : 'basic';
                  setSearchDepth(next);
                  autosave({ searchDepth: next });
                }}
              >
                <option value="basic">{t('search_depth_basic', 'Basic')}</option>
                <option value="advanced">
                  {t('search_depth_advanced', 'Advanced')}
                </option>
              </Select>
            </LabelledField>
          </div>

          <div className="flex flex-wrap items-center gap-[8px]">
            <Button
              onClick={save}
              disabled={saving || !data || usageMode !== data.usageMode}
            >
              {t('save', 'Save')}
            </Button>
            <Hint label={words.hintFor(t('save', 'Save'))}>
              {words.autosaveNote}
            </Hint>
          </div>
        </SettingsSection>
      )}

      {showMedia && (
        <>
          <ElevenLabsSettings />
          <VideoProviderSettings />
        </>
      )}
    </>
  );
};

export default AiProviderComponent;
