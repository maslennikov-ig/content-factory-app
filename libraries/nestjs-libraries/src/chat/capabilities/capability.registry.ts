import { assertYoutubeToolInput, containsRestrictedYoutubeData, youtubeEgressFailure } from './youtube-tool-egress';
import { NATIVE_CLIP_PREPRODUCTION_CAPABILITIES_V1 } from './catalogue/native-clip-preproduction.capabilities.v1';
import { NATIVE_CLIP_PRODUCTION_CAPABILITIES_V1 } from './catalogue/native-clip-production.capabilities.v1';
import { SOCIAL_FACTORY_CAPABILITIES } from './catalogue/social-factory.capabilities';
import {
  assertCapabilityInput,
  freeTextPaths,
} from './capability.input-guards';
import {
  QUESTION_RISKS,
  CAPABILITY_GROUPS,
  CARD_KINDS,
  RISK_CLASSES,
  mayAskApproval,
  toolNameOf,
  type CapabilityDeclaration,
} from './capability.types';
import { readDoorPolicies } from './door-policy';
import {
  avatarActivate,
  avatarAnalyse,
  avatarBind,
  avatarCreate,
  avatarDefault,
  avatarDelete,
  avatarLearn,
  avatarLearning,
  avatarList,
  avatarManual,
  avatarManualField,
  avatarOverview,
  avatarPassport,
  avatarPassportField,
  avatarProposal,
  avatarProposalField,
  avatarRename,
  avatarRetire,
  avatarRuleForget,
  avatarSamples,
  avatarSamplesAdd,
  avatarSamplesDelete,
} from './catalogue/avatar.capabilities';
import {
  adaptationDelete,
  adaptationEdit,
  adaptationImage,
  adaptationReview,
  adaptationRewrite,
  channelWritingRemember,
  pieceAdapt,
  pieceSeriesResume,
} from './catalogue/adaptation.capabilities';
import {
  pieceCheckFacts,
  pieceCoreEdit,
  pieceCoreRebuild,
  pieceCoreRestore,
  pieceMaterialAdd,
  pieceResearch,
  pieceResearchApply,
  pieceRewrite,
} from './catalogue/core.capabilities';
import {
  channelAutopilot,
  channelBotRename,
  channelConnect,
  channelDelete,
  channelDisable,
  channelOpen,
  channelPlan,
  channelPosts,
  channelTimes,
  channelWriting,
} from './catalogue/channel.capabilities';
import { channelsList, workspaceSnapshot } from './catalogue/overview.capabilities';
import {
  aiKeyClear,
  aiKeyEnter,
  aiMode,
  aiSearchKeyClear,
  aiSettings,
  aiUsage,
} from './catalogue/ai-settings.capabilities';
import {
  ideasArchive,
  ideasCheck,
  ideasDismiss,
  ideasFeedAdd,
  ideasList,
  ideasQueue,
  ideasTake,
  ideasTopicAdd,
} from './catalogue/idea.capabilities';
import {
  factsAdd,
  factsList,
  factsRestore,
  factsRetract,
} from './catalogue/fact.capabilities';
import { textSlopCheck, textsRelated } from './catalogue/text.capabilities';
import { pieceRead } from './catalogue/material-read.capabilities';
import { researchSearch } from './catalogue/research.capabilities';
import {
  analyticsChannel,
  analyticsInsights,
  analyticsOverview,
  analyticsPosts,
  analyticsProduction,
  analyticsReleaseLink,
} from './catalogue/analytics.capabilities';
import {
  planAhead,
  planApply,
  planCalendar,
  planMove,
  planPlace,
  planPublishNow,
  planReady,
  planSchedule,
  planUnschedule,
} from './catalogue/plan.capabilities';
import { VIDEO_ACCESS_CAPABILITIES_V2 } from './catalogue/video-access.capabilities.v2';
import { VIDEO_CAPABILITIES_V1 } from './catalogue/video.capabilities';
import { ELEVENLABS_CAPABILITIES } from './catalogue/elevenlabs.capabilities';
import { AUDIENCE_COMMENTS_CAPABILITIES } from './catalogue/audience-comments.capabilities';
import { mediaGenerate, mediaKeep, mediaLibrary } from './catalogue/media.capabilities';
import { MEDIA_UPLOAD_CAPABILITIES_V1 } from './catalogue/media-upload.capabilities.v1';
import {
  telegramBusinessConnect,
  telegramBusinessConnections,
  telegramPublicationStatus,
  telegramPublishReady,
} from './catalogue/telegram-publication.capabilities';
import {
  postCancel,
  postEdit,
  postPublicationStatus,
  postPublishReady,
  postReschedule,
} from './catalogue/post-publication.capabilities';
import {
  pieceAnswer,
  pieceArchive,
  pieceCreate,
  pieceCreateFromResearch,
  pieceDelete,
  pieceList,
  pieceOpen,
  pieceRename,
} from './catalogue/piece.capabilities';

/**
 * The catalogue (`content-factory-next-kcxz.6`, spec §5.2). W1 proved every
 * risk class but `secret` end to end at the unit level; the rest of the
 * catalogue lands group by group in its own tasks (`kcxz.12`: content intake,
 * questions, list, open, archive; `kcxz.13`: the core; `kcxz.14`: adaptations;
 * `kcxz.15`: the plan; `kcxz.18`: avatars; `kcxz.19`: channels; `kcxz.20`:
 * AI settings, the first `secret` capability; `kcxz.23`: ideas; `kcxz.24`:
 * facts, own texts on a topic, the cliché check, analytics; `kcxz.25`: the
 * media library and generating a picture).
 */
export const CAPABILITY_CATALOGUE: readonly CapabilityDeclaration[] = [
  ...MEDIA_UPLOAD_CAPABILITIES_V1 as readonly CapabilityDeclaration[],
  telegramPublishReady as CapabilityDeclaration,
  telegramPublicationStatus as CapabilityDeclaration,
  telegramBusinessConnections as CapabilityDeclaration,
  telegramBusinessConnect as CapabilityDeclaration,
  postPublishReady as CapabilityDeclaration,
  postPublicationStatus as CapabilityDeclaration,
  postCancel as CapabilityDeclaration,
  postReschedule as CapabilityDeclaration,
  postEdit as CapabilityDeclaration,
  ...NATIVE_CLIP_PREPRODUCTION_CAPABILITIES_V1 as readonly CapabilityDeclaration[],
  ...NATIVE_CLIP_PRODUCTION_CAPABILITIES_V1 as readonly CapabilityDeclaration[],
  ...SOCIAL_FACTORY_CAPABILITIES as readonly CapabilityDeclaration[],
  ...VIDEO_CAPABILITIES_V1 as readonly CapabilityDeclaration[],
  ...VIDEO_ACCESS_CAPABILITIES_V2 as readonly CapabilityDeclaration[],
  ...ELEVENLABS_CAPABILITIES as readonly CapabilityDeclaration[],
  ...AUDIENCE_COMMENTS_CAPABILITIES as readonly CapabilityDeclaration[],
  workspaceSnapshot as CapabilityDeclaration,
  channelsList as CapabilityDeclaration,
  pieceList as CapabilityDeclaration,
  pieceOpen as CapabilityDeclaration,
  pieceRead as CapabilityDeclaration,
  researchSearch as CapabilityDeclaration,
  pieceRename as CapabilityDeclaration,
  pieceArchive as CapabilityDeclaration,
  pieceCreate as CapabilityDeclaration,
  pieceCreateFromResearch as CapabilityDeclaration,
  pieceAnswer as CapabilityDeclaration,
  pieceCoreEdit as CapabilityDeclaration,
  pieceMaterialAdd as CapabilityDeclaration,
  pieceCoreRestore as CapabilityDeclaration,
  pieceCoreRebuild as CapabilityDeclaration,
  pieceResearch as CapabilityDeclaration,
  pieceResearchApply as CapabilityDeclaration,
  pieceCheckFacts as CapabilityDeclaration,
  pieceRewrite as CapabilityDeclaration,
  pieceAdapt as CapabilityDeclaration,
  pieceSeriesResume as CapabilityDeclaration,
  channelWritingRemember as CapabilityDeclaration,
  adaptationReview as CapabilityDeclaration,
  adaptationRewrite as CapabilityDeclaration,
  adaptationEdit as CapabilityDeclaration,
  adaptationImage as CapabilityDeclaration,
  adaptationDelete as CapabilityDeclaration,
  pieceDelete as CapabilityDeclaration,
  planAhead as CapabilityDeclaration,
  planCalendar as CapabilityDeclaration,
  planReady as CapabilityDeclaration,
  planPlace as CapabilityDeclaration,
  planUnschedule as CapabilityDeclaration,
  planSchedule as CapabilityDeclaration,
  planPublishNow as CapabilityDeclaration,
  planMove as CapabilityDeclaration,
  planApply as CapabilityDeclaration,
  avatarList as CapabilityDeclaration,
  avatarOverview as CapabilityDeclaration,
  avatarPassport as CapabilityDeclaration,
  avatarPassportField as CapabilityDeclaration,
  avatarProposal as CapabilityDeclaration,
  avatarManual as CapabilityDeclaration,
  avatarSamples as CapabilityDeclaration,
  avatarLearning as CapabilityDeclaration,
  avatarCreate as CapabilityDeclaration,
  avatarRename as CapabilityDeclaration,
  avatarDefault as CapabilityDeclaration,
  avatarBind as CapabilityDeclaration,
  avatarSamplesAdd as CapabilityDeclaration,
  avatarProposalField as CapabilityDeclaration,
  avatarManualField as CapabilityDeclaration,
  avatarAnalyse as CapabilityDeclaration,
  avatarLearn as CapabilityDeclaration,
  avatarActivate as CapabilityDeclaration,
  avatarSamplesDelete as CapabilityDeclaration,
  avatarDelete as CapabilityDeclaration,
  avatarRuleForget as CapabilityDeclaration,
  avatarRetire as CapabilityDeclaration,
  channelOpen as CapabilityDeclaration,
  channelPosts as CapabilityDeclaration,
  channelWriting as CapabilityDeclaration,
  channelPlan as CapabilityDeclaration,
  channelTimes as CapabilityDeclaration,
  channelAutopilot as CapabilityDeclaration,
  channelConnect as CapabilityDeclaration,
  channelBotRename as CapabilityDeclaration,
  channelDisable as CapabilityDeclaration,
  channelDelete as CapabilityDeclaration,
  aiSettings as CapabilityDeclaration,
  aiUsage as CapabilityDeclaration,
  aiMode as CapabilityDeclaration,
  aiKeyEnter as CapabilityDeclaration,
  aiKeyClear as CapabilityDeclaration,
  aiSearchKeyClear as CapabilityDeclaration,
  ideasList as CapabilityDeclaration,
  ideasQueue as CapabilityDeclaration,
  ideasFeedAdd as CapabilityDeclaration,
  ideasTopicAdd as CapabilityDeclaration,
  ideasArchive as CapabilityDeclaration,
  ideasCheck as CapabilityDeclaration,
  ideasDismiss as CapabilityDeclaration,
  ideasTake as CapabilityDeclaration,
  factsList as CapabilityDeclaration,
  factsAdd as CapabilityDeclaration,
  factsRetract as CapabilityDeclaration,
  factsRestore as CapabilityDeclaration,
  textsRelated as CapabilityDeclaration,
  textSlopCheck as CapabilityDeclaration,
  analyticsProduction as CapabilityDeclaration,
  analyticsChannel as CapabilityDeclaration,
  analyticsOverview as CapabilityDeclaration,
  analyticsPosts as CapabilityDeclaration,
  analyticsInsights as CapabilityDeclaration,
  analyticsReleaseLink as CapabilityDeclaration,
  mediaLibrary as CapabilityDeclaration,
  mediaGenerate as CapabilityDeclaration,
  mediaKeep as CapabilityDeclaration,
].map((capability): CapabilityDeclaration => ({
  ...capability,
  // Legacy consumers may call run directly, outside the Mastra admission and output hooks.
  run: async (ctx, input, emit) => {
    await assertYoutubeToolInput(ctx, capability.id, input);
    const output = await capability.run(ctx, input, async part => {
      if (containsRestrictedYoutubeData(part.data)) throw youtubeEgressFailure(false);
      await emit(part);
    });
    if (containsRestrictedYoutubeData(output)) throw youtubeEgressFailure(false);
    return output;
  },
}));

/**
 * Refuses a catalogue that breaks a rule of the registry. Run when the agent
 * and the MCP server are built, and by the guard in `tests/`.
 */
export const assertCapabilityRegistry = (
  capabilities: readonly CapabilityDeclaration[]
) => {
  const ids = new Set<string>();
  const tools = new Set<string>();
  for (const capability of capabilities) {
    const { id } = capability;
    if (ids.has(id)) throw new Error(`Capability ${id} is declared twice.`);
    ids.add(id);
    const tool = toolNameOf(id);
    if (tools.has(tool)) {
      throw new Error(`Capability ${id} collides with another tool name ${tool}.`);
    }
    tools.add(tool);

    if (!RISK_CLASSES.includes(capability.risk)) {
      throw new Error(`Capability ${id} has no risk class.`);
    }
    if (!CAPABILITY_GROUPS.includes(capability.group)) {
      throw new Error(`Capability ${id} names an unknown group.`);
    }
    if (capability.card && !CARD_KINDS.includes(capability.card)) {
      throw new Error(`Capability ${id} names an unknown card kind.`);
    }
    if (capability.cardOf && !capability.card) {
      throw new Error(`Capability ${id} builds a card without a card kind.`);
    }
    if (!capability.label?.ru || !capability.label?.en || !capability.description) {
      throw new Error(`Capability ${id} lacks a label or a description.`);
    }

    const policies = readDoorPolicies(capability.door);
    if (capability.risk !== 'read' && !policies.length) {
      throw new Error(
        `Capability ${id} changes something through a door without @CheckPolicies.`
      );
    }

    // Every input capability asks; a paid one may pause for the person's
    // choice mid-run (spec §5.2, intake «paid + input»); nothing else asks.
    const asks = !!(capability.suspendSchema && capability.resumeSchema);
    const halfAsks = !asks && !!(capability.suspendSchema || capability.resumeSchema);
    if (
      halfAsks ||
      (capability.risk === 'input' && !asks) ||
      (asks && !QUESTION_RISKS.includes(capability.risk))
    ) {
      throw new Error(
        `Capability ${id}: every input capability, and only an input or a paid one, carries suspend and resume schemas.`
      );
    }
    // The secret card posts the value straight to the door; the tool that
    // opens it has nowhere a key could be typed (spec §1.5).
    if (capability.risk === 'secret' && freeTextPaths(capability.input).length) {
      throw new Error(
        `Capability ${id}: a secret capability takes no free text; the value never passes through the model.`
      );
    }

    // A card unless the person asked (kcxz.45) is a web-chat guard on a
    // write action; a confirm one always asks.
    // Asking in the web chat (kcxz.45) is a guard on a write action; a
    // confirm one always asks.
    if (capability.asksInWebChat && capability.risk !== 'write' &&
        !(['video.launch', 'video.launch_v2', 'video.heygen_style_submit', 'video.heygen_voice_execute'].includes(capability.id) && capability.risk === 'paid')) {
      throw new Error(
        `Capability ${id}: only a write capability asks in the web chat on top of its class.`
      );
    }
    // The approval card says what and where (spec §5.1): every capability
    // whose call may wait for «Да» describes it, and nothing else pretends to.
    if (mayAskApproval(capability) !== !!capability.describeApproval) {
      throw new Error(
        `Capability ${id}: only a capability that may ask for approval (confirm, or asking in the web chat), and every one of them, describes its approval card.`
      );
    }

    assertCapabilityInput(capability);
  }
  return capabilities;
};
