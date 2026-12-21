import { validateToolInput } from '@mastra/core/tools';
import { toStandardSchema } from '@mastra/core/schema';
import { AGENT_APPROVAL_SUMMARY_MAX } from './agent-parts.contract';
import { approvalFingerprint } from './approval-fingerprint';
import {
  mayAskApproval,
  toolNameOf,
  type CapabilityDeclaration,
  type CapabilityIdentity,
} from './capability.types';
import type { CapabilityServices } from './mastra.adapter';
import { personPreferencesSchema } from '../conductor/conductor.memory';
import { nativeSubagentInputSchema, type NativeSubagentInput } from '../conductor/native-subagent.input';
import { withoutSecretShapes } from '../conductor/secret-shapes';
import { assertYoutubeToolInput, containsRestrictedYoutubeData } from './youtube-tool-egress';

/**
 * The approval card's «what and where» (correctness review W1 F1, spec §5.1
 * `confirm`, §6.2).
 *
 * The fingerprint binds «Да» to the stored call; this makes the person see
 * that call. The words are the capability's own `describeApproval`, run over
 * the stored arguments parsed by the capability's schema, reading the entity
 * from the caller's organization — never text the model wrote.
 *
 * Mastra 1.71 has no native producer for an approval's reason: the
 * `tool-call-approval` chunk carries only the call, and the per-tool
 * `transform.display.approval` sees no request context, so it cannot read the
 * workspace for the caller. The door therefore puts the line on the native
 * AI SDK field (`tool-approval-request.reason` → `approval.requestReason`) and
 * on the thread's `pending` list.
 *
 * Only the browser reads it; it is never part of what the model reads.
 */

/** One line: control characters and runs of spaces folded, length capped. */
export const cleanApprovalSummary = (text: unknown): string | null => {
  if (typeof text !== 'string') return null;
  const line = text
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!line) return null;
  return line.length > AGENT_APPROVAL_SUMMARY_MAX
    ? `${line.slice(0, AGENT_APPROVAL_SUMMARY_MAX - 1).trimEnd()}…`
    : line;
};

/**
 * The summary of one pending approval call, or `null` for a tool that is not
 * a registry capability that may ask (`confirm`, or `asksInWebChat` — kcxz.45).
 * Invalid arguments or an unreadable scoped description return null. The
 * controller refuses approval without that contextual description; it cannot
 * authorize an unnamed action using a generic capability label.
 */
export const describeApprovalCall = async (
  capabilities: readonly CapabilityDeclaration[],
  services: CapabilityServices,
  identity: CapabilityIdentity,
  toolName: string | null | undefined,
  args: unknown
): Promise<string | null> => {
  if (!toolName) return null;
  const capability = capabilities.find(
    (candidate) => toolNameOf(candidate.id) === toolName
  );
  if (!capability) {
    // Old suspended snapshots and an explicit memory ask policy remain
    // answerable. Describe the exact native input without requiring a model.
    if (toolName === 'subagent') {
      const parsed = validateToolInput(toStandardSchema(nativeSubagentInputSchema), args);
      if (parsed.error) return null;
      const input = parsed.data as NativeSubagentInput;
      const task = cleanApprovalSummary(withoutSecretShapes(input.task ?? input.prompt ?? ''));
      if (!task || input.forked === true || (identity.role === 'USER' && input.agentType !== 'research')) return null;
      const roles = { research: 'Исследование', writing: 'Написание', review: 'Проверка' };
      const model = input.modelId ? withoutSecretShapes(input.modelId) : null;
      return cleanApprovalSummary(identity.language === 'ru'
        ? `Поручить агенту «${roles[input.agentType]}» в этом чате; ${model ? `запрошенная модель «${model}»` : 'модель по настройкам роли'}. Задание: ${task}`
        : `Delegate to the ${input.agentType} specialist in this chat; ${model ? `requested model “${model}”` : 'model from role settings'}. Task: ${task}`);
    }
    if (toolName === 'updateWorkingMemory') {
      const memory = args && typeof args === 'object' ? (args as Record<string, unknown>).memory : null;
      const parsed = personPreferencesSchema.safeParse(memory);
      if (!parsed.success || !Object.keys(parsed.data).length) return null;
      const values = JSON.stringify(parsed.data);
      return cleanApprovalSummary(identity.language === 'ru'
        ? `Запомнить предпочтения для ваших следующих разговоров: ${values}`
        : `Remember preferences for your future conversations: ${values}`);
    }
    const name = args && typeof args === 'object' ? cleanApprovalSummary((args as Record<string, unknown>).name) : null;
    if (toolName === 'skill' && name) return identity.language === 'ru'
      ? `Загрузить встроенную инструкцию «${name}» для этого разговора. Данные продукта не изменятся.`
      : `Load the bundled “${name}” instructions for this conversation. Product data will remain unchanged.`;
    return null;
  }
  if (!mayAskApproval(capability) && capability.risk !== 'read') return null;
  // Match admission and native execution, including optional model nulls.
  // Only the preview uses parsed data; approval fingerprints keep raw args.
  const parsed = validateToolInput(toStandardSchema(capability.input), args);
  if (parsed.error) return null;
  if (!capability.describeApproval) {
    const object = cleanApprovalSummary((parsed.data as Record<string, unknown>).pieceId ?? (parsed.data as Record<string, unknown>).researchId);
    return capability.risk === 'read' && object ? identity.language === 'ru'
      ? `${capability.label.ru}: «${object}». Операция только читает сохранённые данные.`
      : `${capability.label.en}: “${object}”. This operation only reads saved data.` : null;
  }
  try {
    await assertYoutubeToolInput({ ...identity, service: services }, capability.id, parsed.data);
    const line = await capability.describeApproval(
      { ...identity, service: services },
      parsed.data
    );
    if (containsRestrictedYoutubeData(line)) return null;
    return (
      cleanApprovalSummary(line)
    );
  } catch {
    return null;
  }
};

/**
 * The digest of what a `confirm` call would send out now (review W2 F4), or
 * `null` for a tool whose approval binds only its arguments. A value that
 * cannot be read digests as `null` content: the call's own checks refuse it.
 */
export const approvalContentDigest = async (
  capabilities: readonly CapabilityDeclaration[],
  services: CapabilityServices,
  identity: CapabilityIdentity,
  toolName: string | null | undefined,
  args: unknown
): Promise<string | null> => {
  if (!toolName) return null;
  const capability = capabilities.find(
    (candidate) => toolNameOf(candidate.id) === toolName
  );
  if (!capability || (capability.risk !== 'confirm' && !['video.launch', 'video.launch_v2', 'video.heygen_style_submit', 'video.heygen_voice_execute', 'post.publish_ready'].includes(capability.id)) || !capability.approvalContent) {
    return null;
  }
  const parsed = validateToolInput(toStandardSchema(capability.input), args);
  let content: unknown = null;
  if (!parsed.error) {
    try {
      await assertYoutubeToolInput({ ...identity, service: services }, capability.id, parsed.data);
      content = (await capability.approvalContent({ ...identity, service: services }, parsed.data)) ?? null;
      if (containsRestrictedYoutubeData(content)) return null;
    } catch {
      content = null;
    }
  }
  return approvalFingerprint(`content:${toolName}`, { content });
};

/**
 * The fingerprint of «Да» bound to what goes out: the call and the content
 * digest the card was shown with. Granted beside the call's own fingerprint;
 * the hook recomputes it when the call runs.
 */
export const approvalContentFingerprint = (toolName: string, args: unknown, digest: string) =>
  `${approvalFingerprint(toolName, args)}.${digest.slice(0, 32)}`;

/**
 * The label people read for a registry tool, or `null` for a tool that is not
 * a product action (Mastra's skill and memory tools). The live stream carries
 * no tool title while a stored message does; the door adds it so a card says
 * the same before and after a reload (`content-factory-next-kcxz.29`, D5).
 */
export const capabilityToolTitle = (
  capabilities: readonly CapabilityDeclaration[],
  toolName: string | null | undefined,
  language: 'ru' | 'en'
): string | null => {
  if (!toolName) return null;
  const capability = capabilities.find(
    (candidate) => toolNameOf(candidate.id) === toolName
  );
  return capability ? capability.label[language] : null;
};
