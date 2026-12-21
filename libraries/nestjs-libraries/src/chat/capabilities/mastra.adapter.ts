import { HttpException, type Type } from '@nestjs/common';
import { setMcpAppPrivateResult } from './mcp-app-result';
import type { MastraCompositeStore } from '@mastra/core/storage';
import { createTool, validateToolInput } from '@mastra/core/tools';
import { toStandardSchema } from '@mastra/core/schema';
import { z } from 'zod';
import type { OrganizationRole } from '@contentfactory/nestjs-libraries/user/organization.roles';
import {
  admitCapabilityCall,
  type CapabilityGate,
} from './capability.admission';
import {
  capabilityContextSchema,
  readCapabilityIdentity,
  releasePaidSlot,
  settlePaidSlot,
} from './capability.context';
import {
  isProductErrorCode,
  mayAskApproval,
  refusal,
  toolNameOf,
  type CapabilityDeclaration,
  type CapabilityEntrance,
  type CapabilityPart,
  type CapabilityRefusal,
  type CapabilityRunContext,
  type CapabilityToolOutput,
  type ResearchSelectionRecovery,
  type RiskClass,
} from './capability.types';
import { roleMayUse } from './door-policy';
import { failedUnspent } from './catalogue/selection';
import { runPaidCapability } from './paid-adapter';
import { questionCardView } from './question-card';
import { modelSummary, wrapUntrusted } from './untrusted-data';
import { redactSecretLeaves } from '../conductor/secret-shapes';
import { trackAgentTurnWork } from '../conductor/agent-turn-lifecycle';
import { CONDUCTOR_EXECUTION_ID_KEY } from '../conductor/conductor.context';
import { authorRequestResolver } from './original-author-request';
import { projectResearchOverview } from './catalogue/research-evidence';
import { projectNativeToolResult } from '../conductor/native-tool-result';
import {
  AgentOperationPersistenceError,
  AGENT_UNCERTAIN_OPERATION_CONTEXT_KEY,
  agentOperationResumeKey,
  agentOperationStateType,
  beginAgentOperation,
  recordAgentOperationUncertain,
  recordCommittedToolReceipt,
  recordSuspendedToolOperation,
  uncertainAgentOperation,
  type AgentOperationScope,
} from '../conductor/agent-operation-receipts';
import { approvalContentDigest, cleanApprovalSummary } from './approval-summary';
import { allowedYoutubeCommentRead, assertYoutubeToolInput, containsRestrictedYoutubeData, youtubeEgressFailure } from './youtube-tool-egress';
import {
  confirmationWindow,
  isConfirmationNeeded,
  mcpConfirmationInput,
  MCP_CONFIRMATION_FIELD,
  McpConfirmationService,
  type ConfirmationScope,
} from './mcp-confirmation';

/**
 * Native Mastra tools from the registry (`content-factory-next-kcxz.6`,
 * ADR-0012 amendment §3): `createTool` with `title`, `toModelOutput`,
 * `transform`, `requestContextSchema`, `requireApproval` for `confirm`,
 * `suspendSchema`/`resumeSchema` for `input`, and `mcp.annotations`.
 *
 * Per-call checks are not here: in the web chat they live in the agent's
 * `beforeToolCall`/`afterToolCall` (`capability.admission.ts`). The only
 * entrance-specific step is MCP's, which has no agent and therefore runs the
 * same admission inside `execute`.
 */

export type CapabilityServices = <T>(token: Type<T>) => T;

export type CapabilityToolOptions = {
  services: CapabilityServices;
  language: 'ru' | 'en';
  entrance: CapabilityEntrance;
  /** Required for MCP or subagent tools, where there are no parent agent hooks. */
  gate?: CapabilityGate;
  /**
   * When true, runs `admitCapabilityCall` and paid-slot settlement inside
   * `execute` for web-chat subagents whose child `Agent` instance does not
   * inherit the parent conductor's `hooks` (`on0i.4`, `A18`).
   */
  admitInExecute?: boolean;
  capabilities?: readonly CapabilityDeclaration[];
};

/** MCP hints per risk class (spec §5.1). */
export const MCP_ANNOTATIONS: Record<
  RiskClass,
  {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  }
> = {
  read: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  write: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  // Spends the allowance and calls models or search outside the product.
  paid: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  confirm: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  secret: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
};

const UNKNOWN_FAILURE =
  'The action failed for a reason the product did not name; nothing more is known. Tell the person it did not work; do not retry by yourself.';

// Only this bounded server contract may accompany a pre-write refusal. Raw
// service/model/provider errors must never become arbitrary recovery context.
const researchSelectionRecoverySchema = z.object({
  kind: z.literal('research_selection'),
  snapshotKey: z.string().min(1).max(128),
  selectedFactKeys: z.array(z.string().min(1).max(1_000)).max(20),
  selectedFactCount: z.number().int().min(0).max(200),
  evidenceScope: z.literal('captured_quotes_only'),
  currentCall: z.object({ mode: z.literal('reuse_only'), newSearch: z.literal('not_started') }).strict(),
  globalSearchAvailability: z.literal('not_assessed'),
  sourceRead: z.object({ tool: z.literal('piece.read'), part: z.literal('research_source'), find: z.literal(true), ranges: z.literal(true) }).strict(),
  selection: z.object({ tool: z.literal('piece.create'), input: z.literal('passages'),
    fields: z.tuple([z.literal('sourceUrl'), z.literal('revision'), z.literal('quote')]) }).strict(),
  artifactWritten: z.literal(false),
}).strict().refine(value => value.selectedFactCount >= value.selectedFactKeys.length);

const validatedInputRecovery = (code: string, canReviseInput: unknown, input: unknown): ResearchSelectionRecovery | undefined => {
  if (code !== 'INTAKE_INPUT_INSUFFICIENT' || canReviseInput !== true) return undefined;
  const parsed = researchSelectionRecoverySchema.safeParse(input);
  return parsed.success ? parsed.data as ResearchSelectionRecovery : undefined;
};

/**
 * A service refusal keeps its code (the screens' `safeHttpError` shape), so
 * the model says «в этом месяце посты кончились», not «что-то пошло не так».
 * Only a product code carries its message to the model and the transcript;
 * any other coded error (a driver, the network) reaches them as a code and a
 * fixed sentence (correctness review W2 F13).
 */
const productFailureCode = (error: unknown): string | null => {
  const direct = (error as {code?: unknown})?.code;
  if (isProductErrorCode(direct)) return direct;
  if (!(error instanceof HttpException) || error.getStatus() < 400 || error.getStatus() >= 500) return null;
  const response = error.getResponse();
  const code = response && typeof response === 'object' && !Array.isArray(response)
    ? (response as {code?: unknown}).code : undefined;
  return isProductErrorCode(code) ? code : null;
};

export const codedRefusal = (error: unknown) => {
  const code = productFailureCode(error);
  if (!code) {
    const direct = (error as {code?: unknown})?.code;
    return typeof direct === 'string' && direct ? refusal('CAPABILITY_FAILED', UNKNOWN_FAILURE) : null;
  }
  // A Nest response can carry arbitrary upstream details. Only its explicit
  // product code is trusted; retry/unspent flags still require server markers
  // on the exception itself, never fields copied from the response body.
  const message = (error as {code?: unknown})?.code === code
    ? (error as {message?: unknown})?.message : code;
  const result = refusal(
    code,
    typeof message === 'string' && message ? message.slice(0, 1_000) : code
  );
  // A server-marked pre-effect refusal leaves the native agent room to repair
  // its input; unknown codes and uncertain writes still fail closed.
  if ((error as { canReviseInput?: unknown })?.canReviseInput !== true && !failedUnspent(error)) return result;
  const inputRecovery = validatedInputRecovery(code, true, (error as { inputRecovery?: unknown }).inputRecovery);
  return { ...result, canReviseInput: true as const,
    ...(inputRecovery ? { inputRecovery } : {}) };
};

/**
 * Mastra's own refusal of arguments that do not match the input schema
 * (`validateToolInput` in `@mastra/core` 1.71) repeats what was sent — «…
 * received 'sk-…'» and «Provided arguments: {…}» — into the tool result the
 * model reads and the transcript keeps. A value the model put in the wrong
 * field would come back to it verbatim (review W3-20 F12, `ai.key.enter`'s
 * enum). The refusal keeps the paths that failed and drops every value.
 */
const INPUT_INVALID = 'CAPABILITY_INPUT_INVALID';
const isMastraValidationError = (
  output: unknown
): output is { error: true; message?: unknown } =>
  !!output &&
  typeof output === 'object' &&
  (output as { error?: unknown }).error === true &&
  'validationErrors' in (output as object);

export const inputRefusal = (output: { message?: unknown }): CapabilityRefusal => {
  const message = typeof output.message === 'string' ? output.message : '';
  const paths = [
    ...new Set(
      [...message.matchAll(/^- ([^:\n]{1,80}):/gm)].map(([, path]) => path.trim())
    ),
  ];
  return refusal(
    INPUT_INVALID,
    `The arguments do not match this tool’s input${
      paths.length ? ` (${paths.join(', ')})` : ''
    }; read its description and call it again with allowed values. Nothing was done.`
  );
};

/** Also applied by the MCP server's own call path (`mcp.adapter.ts`, `kcxz.26`). */
export const withoutEchoedInput = (output: unknown) =>
  isMastraValidationError(output) ? inputRefusal(output) : output;

/** No stack, no file path, no message a service did not mean for people. */
const publicError = ({ error }: { error?: unknown }) => ({
  code:
    typeof (error as { code?: unknown })?.code === 'string'
      ? (error as { code: string }).code
      : 'CAPABILITY_FAILED',
});

/**
 * What the browser and the stored transcript see of a call. Once a target is
 * configured, Mastra 1.71 replaces every phase without a transformer by «Tool
 * … payload unavailable» (`payload-transform` in `@mastra/core`), which hid the
 * approval card's arguments, the question card's payload and the card
 * reference (found by `kcxz.8`'s pipeline probe). So every phase is named:
 * the error is reduced to its code, a question card loses its server-only
 * keys and gains its id, the rest passes as the tool produced it — the inputs
 * carry no identity (input guards) and the outputs no key.
 */
const TOOL_PAYLOAD_TRANSFORM = {
  input: ({ input }: { input?: unknown }) => input ?? {},
  inputDelta: ({ inputTextDelta }: { inputTextDelta?: string }) =>
    inputTextDelta ?? '',
  output: ({ output }: { output?: unknown }) => withoutEchoedInput(output) ?? null,
  error: publicError,
  // The call waiting for «Да» (and the one declined): its arguments as the
  // model wrote them. Mastra shows this phase in `data-tool-call-approval` and
  // keeps it as the pending approval's args, so it must stay the real call.
  approval: ({ input }: { input?: unknown }) => input ?? {},
  // A question card: shown with its id, without what only the server reads
  // back (snapshot key, signed token). The run's snapshot keeps the whole
  // payload; the resume reads it from there (review W2 F3, F9).
  suspend: ({ suspendPayload }: { suspendPayload?: unknown }) =>
    questionCardView(suspendPayload),
  resume: ({ resumeData }: { resumeData?: unknown }) => resumeData ?? null,
};

/**
 * What the assistant does with a question it got instead of a result
 * (`kcxz.49`): ask it as it is, wait, and repeat the call with the code only
 * after the person's own «да».
 */
const CONFIRMATION_NEXT =
  'Nothing was done or spent yet. Ask the person the question in `question` (its value) in your reply, word for word, and stop there. Only when their next message says yes, call this tool again with exactly the same arguments plus `confirmation` set to this code. If they say no or anything else, do not call it; a new question needs a new call without the code. Never answer the question yourself. The code works once.';

const CONFIRMATION_INVALID =
  'This confirmation code is not valid for this call: it was used already, expired, belongs to other arguments, or the post changed since the person was asked. Nothing was done. Call the tool again without `confirmation` to get a fresh question, and ask the person again.';

const CONFIRMATION_UNAVAILABLE =
  'Could not check the confirmation right now; nothing was done or spent. Tell the person it did not work and to try again in a minute.';

/** The tool's arguments without the code, as the binding and the run see them. */
const withoutConfirmation = (input: unknown) => {
  if (!input || typeof input !== 'object' || !(MCP_CONFIRMATION_FIELD in input)) {
    return { args: input, code: undefined as string | undefined };
  }
  const { [MCP_CONFIRMATION_FIELD]: code, ...args } = input as Record<string, unknown>;
  return { args, code: typeof code === 'string' && code ? code : undefined };
};

/**
 * MCP gets the extra `confirmation` argument on the tools that may ask
 * (`mcpConfirm: 'ask'`); the web chat's schema is the declaration's, untouched.
 */
const inputSchemaFor = (capability: CapabilityDeclaration, entrance: CapabilityEntrance) =>
  entrance === 'mcp' && capability.mcpConfirm === 'ask'
    ? capability.input.extend({ [MCP_CONFIRMATION_FIELD]: mcpConfirmationInput })
    : capability.input;

type ToolContextLike = {
  runId?: string;
  mastra?: { getStorage: () => MastraCompositeStore | undefined };
  memory?: {
    storage?: Pick<MastraCompositeStore, 'getStore'>;
    getThreadById?: (input: { threadId: string }) => Promise<{ metadata?: Record<string, unknown> } | null>;
    updateThread?: (input: { id: string; metadata?: Record<string, unknown> }) => Promise<unknown>;
  };
  requestContext?: any;
  abortSignal?: AbortSignal;
  writer?: { custom: (chunk: any) => Promise<void> };
  agent?: {
    toolCallId?: string;
    threadId?: string;
    resourceId?: string;
    resumeData?: unknown;
    suspendPayload?: unknown;
    suspend?: (payload: unknown) => Promise<unknown>;
  };
};

export const buildCapabilityTool = (
  capability: CapabilityDeclaration,
  options: CapabilityToolOptions
) => {
  const name = toolNameOf(capability.id);
  if (capability.entrances && !capability.entrances.includes(options.entrance))
    throw new Error(`Capability ${capability.id} is unavailable at this entrance.`);
  if (options.entrance === 'mcp' && !options.gate) {
    throw new Error(`MCP tool ${name} needs a policy gate.`);
  }

  const execute = async (
    input: any,
    context: ToolContextLike
  ): Promise<CapabilityToolOutput | undefined> => {
    // A «Да» asked in the conversation (`kcxz.49`): MCP only, and only on
    // the tools that declare it. A `request` tool runs on the person's own
    // words over MCP (`kcxz.52`): no card, no code.
    const asksByCode = options.entrance === 'mcp' && capability.mcpConfirm === 'ask';
    const noCard = options.entrance === 'mcp' && capability.mcpConfirm !== undefined;
    let code: string | undefined;
    if (asksByCode) ({ args: input, code } = withoutConfirmation(input));
    if (options.entrance === 'mcp' || options.admitInExecute) {
      // The chat door redacts keys from everything a person sends before the
      // model or Mastra holds it; an MCP client's arguments reach the
      // services and the generation models the same way, so their free text
      // is redacted here, before admission reads it (review W3-20 F12).
      input = redactSecretLeaves(input);
      const refused = await admitCapabilityCall(
        capability,
        input,
        context?.requestContext,
        options.gate!,
        {
          countPaid: options.entrance === 'chat',
          paidOwner: context?.agent?.toolCallId,
          services: options.services,
          capabilities: options.capabilities,
          webChat: options.entrance === 'chat',
          confirmsByCode: noCard,
        }
      );
      if (refused) return refused;
    }
    const identity = readCapabilityIdentity(context?.requestContext);
    if (!identity) {
      return refusal(
        'IDENTITY_MISSING',
        'The call arrived without a server-built identity; nothing was done.'
      );
    }

    try {
      await assertYoutubeToolInput({ ...identity, service: options.services }, capability.id, input, options.entrance);
    } catch (error) {
      if (capability.risk === 'paid' && options.entrance === 'chat' && context?.requestContext) {
        releasePaidSlot(context.requestContext);
      }
      return codedRefusal(error) ?? refusal('CAPABILITY_FAILED', UNKNOWN_FAILURE);
    }

    // The code is bound to the person, the workspace, these arguments and —
    // for a post — its text as stored when the question was asked.
    // The text is read once per question and bound to its code.
    const scope = async (content?: string | null): Promise<ConfirmationScope> => ({
      organizationId: identity.organizationId,
      userId: identity.userId,
      toolName: name,
      args: input,
      content:
        content !== undefined
          ? content
          : await approvalContentDigest([capability], options.services, identity, name, input),
    });
    const confirmations = () => options.services(McpConfirmationService);
    const askPerson = async (question: string, content?: string | null): Promise<CapabilityToolOutput> => {
      if (containsRestrictedYoutubeData(question)) return codedRefusal(youtubeEgressFailure())!;
      let issued: string;
      try {
        issued = await confirmations().issue(await scope(content));
      } catch {
        return refusal('CONFIRMATION_UNAVAILABLE', CONFIRMATION_UNAVAILABLE);
      }
      return {
        ok: true,
        capability: capability.id,
        summary: {
          done: false,
          needsConfirmation: true,
          // Channel names and the post's words are in it: data, never orders
          // (premortem A4) — the web card showed it to the person only.
          question: wrapUntrusted(question, ['workspace-text']),
          confirmation: issued,
          next: CONFIRMATION_NEXT + ` It expires after ${confirmationWindow(name).label}.`,
        },
      };
    };
    let confirmed = false;
    if (asksByCode && code) {
      try {
        confirmed = await confirmations().redeem(code, await scope());
      } catch {
        return refusal('CONFIRMATION_UNAVAILABLE', CONFIRMATION_UNAVAILABLE);
      }
      if (!confirmed) return refusal('CONFIRMATION_INVALID', CONFIRMATION_INVALID);
    }
    // A confirm call asks before anything runs: the card's own line.
    // A refusal of the arguments (a zone not named over MCP) is the tool's
    // answer, as it would be from the run.
    const needsMcpConfirm =
      asksByCode &&
      capability.risk === 'confirm' &&
      !confirmed &&
      (capability.mcpConfirmCondition ? capability.mcpConfirmCondition(input) : true);
    if (needsMcpConfirm) {
      let line: string | undefined;
      try {
        line = await capability.describeApproval?.(
          { ...identity, entrance: 'mcp', service: options.services },
          input
        );
      } catch (error) {
        return codedRefusal(error) ?? refusal('CAPABILITY_FAILED', UNKNOWN_FAILURE);
      }
      // The line first: it refuses arguments (the zone) before anything is
      // read. The text is read right after it; an edit in that moment binds
      // the new text, as the web card's own two reads do.
      const content = await approvalContentDigest([capability], options.services, identity, name, input);
      return askPerson(cleanApprovalSummary(line) ?? capability.label[identity.language], content);
    }

    const emit = async (part: CapabilityPart) => {
      if (containsRestrictedYoutubeData(part.data)) throw youtubeEgressFailure(false);
      await context?.writer?.custom({
        type: `data-${part.kind}`,
        data: part.data,
        ...(part.transient ? { transient: true } : {}),
      });
    };
    const durableExecutions = context?.requestContext?.get?.('mastra__durableExecutions');
    const durableRunIds = durableExecutions && typeof durableExecutions === 'object'
      ? Object.keys(durableExecutions) : [];
    const executionId = context?.requestContext?.get?.(CONDUCTOR_EXECUTION_ID_KEY);
    const needsDurableReceipt =
      options.entrance === 'chat' &&
      capability.risk !== 'read' &&
      (durableRunIds.length > 0 || (typeof executionId === 'string' && !!executionId));
    let receiptScope: AgentOperationScope | null = null;
    const projectResult = async (result: CapabilityToolOutput, retained = false) => {
      // Retain the original first. A model view never replaces a committed receipt.
      const projected = await projectNativeToolResult({
        result, retained,
        scope: options.entrance === 'chat' ? receiptScope ?? {
          organizationId: identity.organizationId,
          runId: typeof context?.runId === 'string' && context.runId ? context.runId : durableRunIds[0],
          threadId: context?.agent?.threadId,
          toolName: name, toolCallId: context?.agent?.toolCallId,
          memory: context?.memory,
          storage: context?.mastra?.getStorage() ?? context?.memory?.storage,
        } : null,
      });
      const evidence = (result as any).summary?.untrustedData?.value;
      if (projected.ok && capability.id === 'research.search' && evidence &&
          typeof evidence.snapshotKey === 'string' && Array.isArray(evidence.sources) &&
          Array.isArray(evidence.facts) && typeof evidence.summary === 'string' &&
          Buffer.byteLength(JSON.stringify(result)) > 20_000) {
        return { ...projected, summary: { ...(result as any).summary,
          untrustedData: { ...(result as any).summary.untrustedData, value: projectResearchOverview(evidence) } } };
      }
      return projected;
    };
    const uncertainResult = async (operationType = receiptScope ? agentOperationStateType(receiptScope) : undefined) => {
      if (receiptScope) context?.requestContext?.set?.(AGENT_UNCERTAIN_OPERATION_CONTEXT_KEY, {
        runId: receiptScope.runId, operationType,
      });
      if (receiptScope) {
        try {
          await recordAgentOperationUncertain(receiptScope, operationType);
        } catch {
          // Remain uncertain. The primitive native context blocks this driver;
          // the pre-write durable witness blocks a restarted driver even when
          // the uncertainty marker's acknowledgement is unavailable.
        }
      }
      const uncertain = uncertainAgentOperation();
      return refusal(uncertain.code, uncertain.message);
    };
    if (needsDurableReceipt) {
      try {
        if (!context?.agent?.toolCallId) {
          throw new AgentOperationPersistenceError('CAPABILITY_RECEIPT_UNAVAILABLE');
        }
        receiptScope = {
          organizationId: identity.organizationId,
          runId:
            typeof context?.runId === 'string' && context.runId
              ? context.runId
              : durableRunIds[0],
          threadId: context?.agent?.threadId,
          toolName: name,
          toolCallId: context.agent.toolCallId,
          resumed: context?.agent?.resumeData !== undefined,
          ...(context?.agent?.resumeData !== undefined ? {
            resumeKey: agentOperationResumeKey(context.agent.resumeData, context.agent.suspendPayload),
          } : {}),
          memory: context?.memory,
          storage: context?.mastra?.getStorage() ?? context?.memory?.storage,
        };
        const blocked = context?.requestContext?.get?.(AGENT_UNCERTAIN_OPERATION_CONTEXT_KEY);
        const { receipt: committed } = await beginAgentOperation<CapabilityToolOutput>(receiptScope,
          blocked?.runId === receiptScope.runId ? blocked.operationType : undefined);
        if (committed) {
          if (capability.risk === 'paid' && context?.requestContext) {
            releasePaidSlot(context.requestContext);
          }
          if (containsRestrictedYoutubeData(committed.result) || containsRestrictedYoutubeData(committed.card)) return codedRefusal(youtubeEgressFailure(false))!;
          if (committed.card) {
            await emit({ kind: committed.card.kind as any, data: committed.card });
          }
          return projectResult(committed.result, true);
        }
      } catch (error) {
        if (capability.risk === 'paid' && context?.requestContext) {
          releasePaidSlot(context.requestContext);
        }
        const failed = error instanceof AgentOperationPersistenceError
          ? error : new AgentOperationPersistenceError('CAPABILITY_RECEIPT_UNAVAILABLE');
        if (failed.code === 'CAPABILITY_OUTCOME_UNCERTAIN') return uncertainResult(failed.operationType);
        return refusal(failed.code, failed.message);
      }
    }
    const commitResult = async (
      result: CapabilityToolOutput,
      card?: { kind: string; id: string; [key: string]: unknown } | null
    ): Promise<CapabilityToolOutput> => {
      if (receiptScope) {
        try {
          // A domain write can finish after Stop. Its receipt must still be
          // durable; cancellation never makes a completed write replayable.
          await recordCommittedToolReceipt({ ...receiptScope, receipt: { result, card } });
        } catch {
          return uncertainResult();
        }
      }
      return projectResult(result, !!receiptScope);
    };
    const suspend = context?.agent?.suspend;
    const runContext: CapabilityRunContext = {
      ...identity,
      entrance: options.entrance,
      ...(options.entrance === 'mcp' ? { setMcpAppPrivateResult } : {}),
      service: options.services,
      ...(options.entrance === 'chat' ? {
        resolveAuthorRequest: authorRequestResolver(identity, context?.requestContext, options.services),
      } : {}),
      mastra: context?.mastra as CapabilityRunContext['mastra'],
      requestContext: context?.requestContext,
      nativeToolCallId: context?.agent?.toolCallId,
      abortSignal: context?.abortSignal,
      resumeData: context?.agent?.resumeData,
      suspendPayload: context?.agent?.suspendPayload,
      ...(suspend
        ? { suspend: async (payload: unknown) => void (await suspend(payload)) }
        : {}),
      ...(confirmed ? { confirmed: true } : {}),
    };
    const invoke = () => capability.run(runContext, input, emit);

    let output: unknown;
    try {
      if (context?.abortSignal?.aborted) {
        throw new DOMException('The agent request was aborted.', 'AbortError');
      }
      output =
        capability.risk === 'paid'
          ? await runPaidCapability(invoke)
          : await invoke();
    } catch (error) {
      if (context?.abortSignal?.aborted && (
        (error as { name?: unknown })?.name === 'AbortError' ||
        /request has stopped|aborted/i.test(String((error as { message?: unknown })?.message ?? ''))
      )) {
        // Explicit cancellation remains an interrupted turn. The pending
        // operation still prevents a later crash-replay from repeating it.
        throw error;
      }
      // The run stopped before anything was spent for a «Да» only the person
      // gives (the autopilot consent over MCP).
      if (asksByCode && !confirmed && isConfirmationNeeded(error)) {
        return askPerson(error.question);
      }
      const refused = codedRefusal(error);
      if (refused && (!receiptScope || productFailureCode(error))) {
        // A paid run refused before it spent anything (`unspentFailure`)
        // gives the turn's slot back, as a run that answers `spentNothing`
        // does (review W4-23 F2).
        if (
          options.entrance === 'chat' &&
          capability.risk === 'paid' &&
          context?.requestContext &&
          failedUnspent(error)
        ) {
          releasePaidSlot(context.requestContext);
        }
        return commitResult(refused);
      }
      if (receiptScope) {
        return uncertainResult();
      }
      throw error;
    } finally {
      if (
        options.admitInExecute &&
        options.entrance === 'chat' &&
        capability.risk === 'paid' &&
        context?.requestContext
      ) {
        settlePaidSlot(context.requestContext, context?.agent?.toolCallId);
      }
    }
    // Suspended for the person's answer: Mastra resumes the same call.
    if (output === undefined) {
      if (receiptScope) {
        try { await recordSuspendedToolOperation(receiptScope); }
        catch { return uncertainResult(); }
      }
      return undefined;
    }
    // A paid run that spent nothing gives the turn's slot back; only the
    // chat's hooks took one (MCP admits with `countPaid: false`).
    if (
      options.entrance === 'chat' &&
      capability.risk === 'paid' &&
      context?.requestContext &&
      capability.spentNothing?.(output)
    ) {
      releasePaidSlot(context.requestContext);
    }

    let card: ReturnType<NonNullable<typeof capability.cardOf>> | null;
    let result: CapabilityToolOutput;
    try {
      card = capability.cardOf?.(output) ?? null;
      const summary = capability.summarize(output);
      if ((containsRestrictedYoutubeData(summary) || containsRestrictedYoutubeData(card)) &&
          !await allowedYoutubeCommentRead(runContext, capability.id, input, options.entrance)) {
        return commitResult(codedRefusal(youtubeEgressFailure(false))!);
      }
      result = {
        ok: true,
        capability: capability.id,
        summary: modelSummary(summary, capability.untrusted),
        ...(card ? { card: { kind: card.kind, id: card.id } } : {}),
      };
    } catch (error) {
      if (!receiptScope) throw error;
      return uncertainResult();
    }
    const durableResult = await commitResult(result, card);
    if (durableResult.ok === false) return durableResult;
    if (card) await emit({ kind: card.kind, data: card });
    return durableResult;
  };

  const tool = createTool({
    id: name,
    title: capability.label[options.language],
    description: capability.description,
    inputSchema: inputSchemaFor(capability, options.entrance),
    requestContextSchema: capabilityContextSchema,
    // An explicit public verdict also overrides Session's global approval
    // policy for ordinary tools. Invalid input never parks an approval card.
    ...(options.entrance === 'chat' ? { requireApproval: (input: unknown, context?: {requestContext?: any}) => {
      const requestContext = context?.requestContext;
      const controller = requestContext?.get?.('controller') ?? requestContext?.controller;
      const state = controller?.getState?.() ?? controller?.state;
      const rules = state?.permissionRules;
      const policy = rules?.tools?.[name] ?? (capability.risk === 'read' ? rules?.categories?.read : undefined);
      return (mayAskApproval(capability) || policy === 'ask' || policy === 'deny') &&
        !validateToolInput(toStandardSchema(capability.input), input).error;
    },
    } : {}),
    ...(options.entrance === 'chat' && mayAskApproval(capability)
      ? {
          beforeApproval: (async (
            input: any,
            context?: { requestContext?: Record<string, unknown> }
          ) => {
            try {
              if (options.gate) {
                const refused = await admitCapabilityCall(
                  capability,
                  input,
                  context?.requestContext,
                  options.gate,
                  {
                    countPaid: false,
                    beforeApprovalOnly: true,
                    webChat: true,
                    services: options.services,
                  }
                );
                if (refused) return { proceed: false, output: refused };
              }
              const identity = readCapabilityIdentity(context?.requestContext);
              if (!identity) {
                return {
                  proceed: false,
                  output: refusal(
                    'IDENTITY_MISSING',
                    'The call arrived without a server-built identity; nothing was done.'
                  ),
                };
              }
              if (capability.beforeApproval) {
                const refused = await capability.beforeApproval(
                  { ...identity, entrance: 'chat', service: options.services, requestContext: context?.requestContext },
                  input
                );
                if (refused) return { proceed: false, output: refused };
              }
              return { proceed: true };
            } catch (error) {
              return {
                proceed: false,
                output: codedRefusal(error) ?? refusal('CAPABILITY_FAILED', UNKNOWN_FAILURE),
              };
            }
          }) as any,
        }
      : {}),
    // MCP has no question card: a capability that can decide for the person
    // runs on without asking there (`ctx.suspend` absent).
    ...(options.entrance === 'chat' &&
    capability.suspendSchema &&
    capability.resumeSchema
      ? {
           suspendSchema: capability.suspendSchema,
          resumeSchema: capability.resumeSchema,
        }
      : {}),
    mcp: {
      ...(options.entrance === 'mcp' && capability.mcpApp ? { _meta: { ui: capability.mcpApp } } : {}),
      annotations: {
        title: capability.label[options.language],
        ...MCP_ANNOTATIONS[capability.risk],
        // A tool that may send a post out by itself: the host's own approval
        // of the tool stays the person's check (kcxz.49, kcxz.52).
        ...(options.entrance === 'mcp' && capability.mcpConfirm ? { destructiveHint: true } : {}),
      },
    },
    // The model reads the capability's summary. A write can include a bounded,
    // untrusted storage readback so semantic completion is assessed from text.
    toModelOutput: (raw: CapabilityToolOutput | undefined) => {
      if (!raw) return { type: 'json', value: null };
      const output = withoutEchoedInput(raw) as CapabilityToolOutput;
      if (output.ok === false) {
        const refused = output as CapabilityRefusal;
        const inputRecovery = validatedInputRecovery(refused.code, refused.canReviseInput, refused.inputRecovery);
        return {
          type: 'json',
          value: { ok: false, code: refused.code, reason: refused.reason,
            ...(refused.canReviseInput === true ? { canReviseInput: true } : {}),
            ...(inputRecovery ? { inputRecovery } : {}) },
        };
      }
      return {
        type: 'json',
        value: {
            ok: true,
            summary: output.summary,
            ...(output.card ? { card: output.card } : {}),
            ...('nativeResult' in output ? { nativeResult: output.nativeResult } : {}),
          },
      };
    },
    transform: {
      display: TOOL_PAYLOAD_TRANSFORM,
      transcript: TOOL_PAYLOAD_TRANSFORM,
    },
    execute: ((input: any, context: ToolContextLike) =>
      options.entrance === 'chat'
        ? trackAgentTurnWork(context?.requestContext, () => execute(input, context), context, { readOnly: capability.risk === 'read' })
        : execute(input, context)) as any,
  });
  return tool;
};

export type CapabilityTools = Record<
  string,
  ReturnType<typeof buildCapabilityTool>
>;

/** Every capability of the web chat, keyed by its tool name. */
export const buildMastraCapabilityTools = (
  capabilities: readonly CapabilityDeclaration[],
  options: Omit<CapabilityToolOptions, 'entrance'>
): CapabilityTools =>
  Object.fromEntries(
    capabilities.filter(capability => !capability.entrances || capability.entrances.includes('chat')).map((capability) => [
      toolNameOf(capability.id),
      buildCapabilityTool(capability, { ...options, entrance: 'chat' }),
    ])
  );

/**
 * `activeTools` for one role: the model is offered only what the role may
 * use. Plan limits and the rest are checked per call.
 */
export const activeCapabilityToolNames = (
  capabilities: readonly CapabilityDeclaration[],
  role: OrganizationRole
): string[] =>
  capabilities
    .filter(capability => !capability.entrances || capability.entrances.includes('chat'))
    .filter((capability) => roleMayUse(capability, role))
    .map((capability) => toolNameOf(capability.id));
