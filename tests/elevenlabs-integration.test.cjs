'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const NEST_COMMON_STUB = {
  Injectable: () => () => {},
  Inject: () => () => {},
  Optional: () => () => {},
  forwardRef: (fn) => fn,
  HttpException: class HttpException extends Error {
    constructor(response, status) {
      super(typeof response === 'string' ? response : response?.message || 'HttpException');
      this.response = response;
      this.status = status;
    }
    getResponse() {
      return this.response;
    }
    getStatus() {
      return this.status;
    }
  },
  HttpStatus: {
    BAD_REQUEST: 400,
    UNAUTHORIZED: 401,
    FORBIDDEN: 403,
    CONFLICT: 409,
    BAD_GATEWAY: 502,
  },
};

function createFakeSocialFactoryStore() {
  const rows = new Map();
  const makeKey = (orgId, kind, id) => `${orgId}::${kind}::${id}`;

  const api = {
    rows,
    async read(orgId, kind, id) {
      const row = rows.get(makeKey(orgId, kind, id));
      if (!row || row.deletedAt) return null;
      return structuredClone(row);
    },
    async list(orgId, options = {}) {
      const out = [];
      for (const row of rows.values()) {
        if (row.organizationId !== orgId || row.deletedAt) continue;
        if (options.kind && row.kind !== options.kind) continue;
        out.push(structuredClone(row));
      }
      return out;
    },
    async put({ organizationId, kind, id, payload, expectedRevision }) {
      const key = makeKey(organizationId, kind, id);
      const existing = rows.get(key);
      if (expectedRevision !== undefined) {
        if (expectedRevision === 0 && existing) {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        if (expectedRevision > 0 && (!existing || existing.revision !== expectedRevision)) {
          const err = new Error('Revision mismatch');
          err.code = 'STALE_REVISION';
          throw err;
        }
      }
      const next = {
        organizationId,
        kind,
        id,
        revision: (existing?.revision ?? 0) + 1,
        payload: structuredClone(payload),
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        deletedAt: null,
      };
      rows.set(key, next);
      return structuredClone(next);
    },
    async remove(orgId, kind, id) {
      const key = makeKey(orgId, kind, id);
      const existing = rows.get(key);
      if (!existing) return null;
      existing.deletedAt = new Date().toISOString();
      return structuredClone(existing);
    },
    async transact(fn) {
      return fn({
        read: (orgId, kind, id) => api.read(orgId, kind, id),
        list: (orgId, options) => api.list(orgId, options),
        put: (entry) => api.put(entry),
        remove: (orgId, kind, id) => api.remove(orgId, kind, id),
      });
    },
  };
  return api;
}

function createFakeMediaService() {
  const saved = [];
  let seq = 1;
  return {
    saved,
    async saveFile(orgId, name, filePath) {
      const rec = {
        id: `media-${seq++}`,
        organizationId: orgId,
        name,
        path: filePath,
      };
      saved.push(rec);
      return rec;
    },
    async getMediaById(orgId, id) {
      return saved.find((item) => item.organizationId === orgId && item.id === id) || null;
    },
  };
}

function createFakeClient(overrides = {}) {
  const calls = [];
  return {
    calls,
    async getSubscription(apiKey) {
      calls.push({ op: 'getSubscription', apiKey });
      if (overrides.invalidKey && apiKey === overrides.invalidKey) {
        const err = new Error('ElevenLabs API key was rejected.');
        err.response = { code: 'ELEVENLABS_KEY_INVALID', message: 'Invalid ElevenLabs API key.' };
        throw err;
      }
      return {
        tier: 'creator',
        characterCount: 1200,
        characterLimit: 100000,
        canUseInstantVoiceCloning: overrides.canUseIvc ?? true,
        voiceLimit: 30,
        checkedAt: new Date('2026-12-07T00:00:00Z').toISOString(),
      };
    },
    async listVoices(apiKey) {
      calls.push({ op: 'listVoices', apiKey });
      return [
        { voiceId: 'voice-1', name: 'Rachel', category: 'premade' },
        { voiceId: 'voice-pvc', name: 'Owner PVC', category: 'professional' },
      ];
    },
    async createInstantVoiceClone(apiKey, input) {
      calls.push({ op: 'createInstantVoiceClone', apiKey, input });
      return { voiceId: 'voice-cloned-1', requiresVerification: false };
    },
    async isolateAudio(apiKey, input) {
      calls.push({ op: 'isolateAudio', apiKey, fileName: input.fileName });
      return Buffer.from('ISOLATED_MP3_BYTES');
    },
    async transcribeScribe(apiKey, input) {
      calls.push({ op: 'transcribeScribe', apiKey, fileName: input.fileName, mimeType: input.mimeType });
      return { text: 'Расшифрованная заметка для поста.', languageCode: 'ru', audioDurationSecs: 4.2 };
    },
    async synthesizeWithTimestamps(apiKey, input) {
      calls.push({ op: 'synthesizeWithTimestamps', apiKey, input });
      if (overrides.onSynthesize) {
        return overrides.onSynthesize(input);
      }
      const chars = [...'Hello world.'].filter(Boolean);
      return {
        audioBuffer: Buffer.from(`OggS-FAKE-${input.outputFormat}`),
        alignment: {
          characters: chars,
          characterStartTimesSeconds: chars.map((_, idx) => idx * 0.25),
          characterEndTimesSeconds: chars.map((_, idx) => (idx + 1) * 0.25),
        },
      };
    },
    async generateSoundEffect(apiKey, input) {
      calls.push({ op: 'generateSoundEffect', apiKey, input });
      return Buffer.from('ID3-AMBIENT-BYTES');
    },
    async createPronunciationDictionary(apiKey, input) {
      calls.push({ op: 'createPronunciationDictionary', apiKey, input });
      return { dictionaryId: 'dict-1', versionId: 'ver-1' };
    },
  };
}

function loadElevenLabsServiceHarness(clientOverrides = {}) {
  const store = createFakeSocialFactoryStore();
  const media = createFakeMediaService();
  const client = createFakeClient(clientOverrides);
  const uploads = [];
  const uploadPort = {
    async uploadAudioBuffer(input) {
      uploads.push({ fileName: input.fileName, mimeType: input.mimeType, size: input.buffer.length });
      return {
        name: input.fileName,
        path: `/uploads/2026/12/07/${uploads.length}-${input.fileName}`,
      };
    },
  };

  const authStub = {
    AuthService: {
      fixedEncryption: (value) => `cipher:${Buffer.from(value, 'utf8').toString('base64')}`,
      fixedDecryption: (cipher) =>
        cipher.startsWith('cipher:')
          ? Buffer.from(cipher.slice(7), 'base64').toString('utf8')
          : '',
    },
  };

  const svcModule = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/elevenlabs/elevenlabs.service.ts',
    {
      '@nestjs/common': NEST_COMMON_STUB,
      '@contentfactory/helpers/auth/auth.service': authStub,
      '../database/prisma/media/media.service': { MediaService: class {} },
      '../upload/upload.factory': { UploadFactory: {} },
      '../content-intelligence/social-factory/social-factory.repository': {
        SocialFactoryRepository: class {},
      },
      '../videos/local-reel/local-composition.v2': loadTypeScriptModule(
        'libraries/nestjs-libraries/src/videos/local-reel/local-composition.v2.ts'
      ),
    },
    {
      sources: {
        './elevenlabs.types': 'libraries/nestjs-libraries/src/elevenlabs/elevenlabs.types.ts',
        './elevenlabs-captions': 'libraries/nestjs-libraries/src/elevenlabs/elevenlabs-captions.ts',
        './elevenlabs-audio-probe': 'libraries/nestjs-libraries/src/elevenlabs/elevenlabs-audio-probe.ts',
      },
    }
  );

  const service = new svcModule.ElevenLabsService(store, media, client, uploadPort);
  return { service, store, media, client, uploads };
}

test('1. Workspace ElevenLabs config encrypts keys, isolates tenants, stays independent from AI usageMode, and supports clear+reenter', async () => {
  const { service, store } = loadElevenLabsServiceHarness();

  const savedA = await service.saveWorkspaceSettings('org-a', {
    apiKey: 'sk_org_a_secret_key_value_123456',
    enabled: true,
    monthlyCharLimit: 50000,
  });

  assert.equal(savedA.configured, true);
  assert.equal(savedA.enabled, true);
  assert.equal(savedA.monthlyCharLimit, 50000);
  assert.equal(savedA.accountSnapshot.tier, 'creator');
  assert.ok(!JSON.stringify(savedA).includes('sk_org_a_secret'));

  const storedRow = await store.read('org-a', 'elevenlabs_workspace_config', 'workspace');
  assert.ok(storedRow);
  assert.notEqual(storedRow.payload.encryptedApiKey, 'sk_org_a_secret_key_value_123456');

  // Tenant B remains completely unconfigured (no shared fallback, independent of text AI usageMode).
  const statusB = await service.getWorkspaceStatus('org-b');
  assert.equal(statusB.configured, false);
  assert.equal(statusB.enabled, false);

  // Clearing key does not break re-entering a new key (avoids soft-delete PK conflict).
  const cleared = await service.clearWorkspaceKey('org-a');
  assert.equal(cleared.configured, false);
  assert.equal(cleared.enabled, false);

  const reentered = await service.saveWorkspaceSettings('org-a', {
    apiKey: 'sk_org_a_second_key_999999',
    enabled: true,
    monthlyCharLimit: 25000,
  });
  assert.equal(reentered.configured, true);
  assert.equal(reentered.monthlyCharLimit, 25000);
});

test('2. Invalid ElevenLabs key is rejected before saving credentials', async () => {
  const { service, store } = loadElevenLabsServiceHarness({ invalidKey: 'sk_bad_key_12345' });

  await assert.rejects(
    () =>
      service.saveWorkspaceSettings('org-a', {
        apiKey: 'sk_bad_key_12345',
        enabled: true,
      }),
    (err) => err?.response?.code === 'ELEVENLABS_KEY_INVALID'
  );

  const storedRow = await store.read('org-a', 'elevenlabs_workspace_config', 'workspace');
  assert.equal(storedRow, null);
});

test('3. Monthly workspace character quota blocks synthesis before hitting ElevenLabs API', async () => {
  const { service, client } = loadElevenLabsServiceHarness();
  await service.saveWorkspaceSettings('org-a', {
    apiKey: 'sk_quota_test_key_123456',
    enabled: true,
    monthlyCharLimit: 100,
  });

  // First 60-char call succeeds
  await service.selectAvatarVoice('org-a', 'avatar-1', {
    voiceId: 'voice-1',
    voiceName: 'Rachel',
    generatePreview: false,
  });
  await service.synthesizePostAudio('org-a', {
    text: 'A'.repeat(60),
    avatarId: 'avatar-1',
  });

  const synthCallsBefore = client.calls.filter((c) => c.op === 'synthesizeWithTimestamps').length;
  assert.equal(synthCallsBefore, 1);

  // Next 50-char call exceeds 100 limit (60 + 50 = 110 > 100) -> rejected BEFORE SDK call
  await assert.rejects(
    () =>
      service.synthesizePostAudio('org-a', {
        text: 'B'.repeat(50),
        avatarId: 'avatar-1',
      }),
    (err) => err?.response?.code === 'ELEVENLABS_QUOTA_EXCEEDED'
  );

  const synthCallsAfter = client.calls.filter((c) => c.op === 'synthesizeWithTimestamps').length;
  assert.equal(synthCallsAfter, 1);
});

test('4. IVC cloning enforces consentConfirmed, checks plan gate, saves audition preview, and passes noise probe', async () => {
  const { service, media, client } = loadElevenLabsServiceHarness();
  await service.saveWorkspaceSettings('org-a', {
    apiKey: 'sk_clone_test_key_123456',
    enabled: true,
  });

  // Missing consent -> 400 before ElevenLabs calls
  await assert.rejects(
    () =>
      service.cloneAvatarVoice('org-a', 'user-1', 'avatar-1', {
        audioBuffer: Buffer.from('ID3FAKEAUDIO'),
        mimeType: 'audio/mpeg',
        voiceName: 'My Voice',
        consentConfirmed: false,
      }),
    (err) => err?.response?.code === 'ELEVENLABS_CONSENT_REQUIRED'
  );

  // Free plan denial
  const freeHarness = loadElevenLabsServiceHarness({ canUseIvc: false });
  await freeHarness.service.saveWorkspaceSettings('org-a', {
    apiKey: 'sk_free_key_123456',
    enabled: true,
  });
  await assert.rejects(
    () =>
      freeHarness.service.cloneAvatarVoice('org-a', 'user-1', 'avatar-1', {
        audioBuffer: Buffer.from('ID3FAKEAUDIO'),
        mimeType: 'audio/mpeg',
        voiceName: 'My Voice',
        consentConfirmed: true,
      }),
    (err) => err?.response?.code === 'ELEVENLABS_CLONING_UNAVAILABLE_ON_PLAN'
  );

  // Valid clone -> creates voice + audition media + saves binding
  const cloned = await service.cloneAvatarVoice('org-a', 'user-1', 'avatar-1', {
    audioBuffer: Buffer.from('ID3FAKEAUDIO'),
    mimeType: 'audio/mpeg',
    voiceName: 'Igor Voice',
    consentConfirmed: true,
    locale: 'ru',
  });

  assert.equal(cloned.voiceId, 'voice-cloned-1');
  assert.equal(cloned.origin, 'cloned');
  assert.ok(cloned.previewMediaId);
  assert.ok(cloned.previewUrl);
  assert.equal(media.saved.length, 2); // sample + audition preview
  const ivcCall = client.calls.find((c) => c.op === 'createInstantVoiceClone');
  assert.equal(typeof ivcCall.input.removeBackgroundNoise, 'boolean');
});

test('5. Pronunciation dictionary updates bind dictionary locator to subsequent avatar synthesis', async () => {
  const { service, client } = loadElevenLabsServiceHarness();
  await service.saveWorkspaceSettings('org-a', {
    apiKey: 'sk_dict_key_123456',
    enabled: true,
  });
  await service.selectAvatarVoice('org-a', 'avatar-1', {
    voiceId: 'voice-1',
    voiceName: 'Rachel',
    generatePreview: false,
  });

  const updated = await service.updatePronunciationRules('org-a', 'avatar-1', [
    { stringToReplace: 'Helixa', alias: 'Хеликса' },
  ]);
  assert.equal(updated.pronunciationDictionaryId, 'dict-1');
  assert.equal(updated.pronunciationVersionId, 'ver-1');

  await service.synthesizePostAudio('org-a', {
    text: 'Helixa builds automation',
    avatarId: 'avatar-1',
  });

  const synthCall = client.calls.find((c) => c.op === 'synthesizeWithTimestamps');
  assert.deepEqual(synthCall.input.pronunciationDictionaryLocators, [
    { pronunciationDictionaryId: 'dict-1', versionId: 'ver-1' },
  ]);
});

test('6. buildSpeechCuesFromAlignment + CampaignLocalCompositionServiceV2 enforce server alignment evidence across tenants', async () => {
  const crypto = require('node:crypto');
  const captions = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/elevenlabs/elevenlabs-captions.ts',
    {},
    {
      sources: {
        '../videos/local-reel/local-composition.v2':
          'libraries/nestjs-libraries/src/videos/local-reel/local-composition.v2.ts',
      },
    }
  );
  const localCompV2 = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/videos/local-reel/local-composition.v2.ts'
  );

  const transcript = 'One two three four. Five six seven!';
  const alignment = {
    characters: [...transcript],
    characterStartTimesSeconds: Array.from({ length: transcript.length }, (_, i) => i * 0.2),
    characterEndTimesSeconds: Array.from({ length: transcript.length }, (_, i) => (i + 1) * 0.2),
  };
  const cues = captions.buildSpeechCuesFromAlignment(alignment, 10);
  assert.ok(cues.length >= 2);
  for (const cue of cues) {
    assert.equal(cue.role, 'speech_caption');
    assert.ok(cue.endSeconds > cue.startSeconds);
  }

  const videoSha = crypto.createHash('sha256').update('VIDEO').digest('hex');
  const audioSha = crypto.createHash('sha256').update('AUDIO').digest('hex');
  const revSha = crypto.createHash('sha256').update('REV').digest('hex');
  const textSha = crypto.createHash('sha256').update('TEXT').digest('hex');

  const evidence = captions.buildAlignmentEvidenceV1({
    evidenceId: 'ev-1',
    audioMediaId: 'media-audio-1',
    audioSha256: audioSha,
    transcript,
    cues,
  });

  const store = createFakeSocialFactoryStore();
  await store.put({
    organizationId: 'org-a',
    kind: 'elevenlabs_alignment_evidence',
    id: 'ev-1',
    payload: evidence,
  });

  const prevUploadDir = process.env.UPLOAD_DIRECTORY;
  const prevStorage = process.env.STORAGE_PROVIDER;
  const prevFrontend = process.env.FRONTEND_URL;
  process.env.UPLOAD_DIRECTORY = '/tmp/cf-uploads-test';
  process.env.STORAGE_PROVIDER = 'local';
  process.env.FRONTEND_URL = 'https://app.test';

  try {
    const renderedInputs = [];
    const compositionSvcModule = loadTypeScriptModule(
      'libraries/nestjs-libraries/src/content-intelligence/social-factory/editorial/local-composition.service.v2.ts',
      {
        '@nestjs/common': NEST_COMMON_STUB,
        '../../../database/prisma/media/media.service': { MediaService: class {} },
        '../../../videos/local-reel/local-composition.v2': localCompV2,
        '../../../upload/local-composition-upload.v2': {
          createLocalCompositionUploadIntentV2: () => ({ id: 'up-1', fileName: 'out.mp4' }),
          uploadLocalCompositionV2: async () => ({ stage: 'done', uploaded: { name: 'out.mp4', path: 'https://app.test/uploads/2026/12/07/out.mp4', bytes: 1024 } }),
        },
        '../social-factory.repository': { SocialFactoryRepository: class {} },
        './local-composition-assets.v2': {
          localCompositionOwnedReferenceV2: async (org, row) => ({
            organizationId: org,
            mediaId: row.id,
            absolutePath: `/tmp/cf-uploads-test/${row.id}`,
            bytes: 1024,
            sha256: row.id === 'media-audio-1' ? audioSha : videoSha,
          }),
        },
        './local-composition-evidence.v2': {
          localCompositionEvidenceV2: () => ({}),
          localCompositionMaterialDigestV2: () => revSha,
        },
      },
      {
        sources: {
          './local-composition.operation.v2':
            'libraries/nestjs-libraries/src/content-intelligence/social-factory/editorial/local-composition.operation.v2.ts',
        },
      }
    );

    const stopAtRenderPort = {
      async inspectVideo() {
        return {
          source: 'mp4_bytes',
          sha256: videoSha,
          width: 1080,
          height: 1920,
          durationSeconds: 10,
          videoTrackId: 1,
          audio: false,
          rotationDegrees: 0,
        };
      },
      async inspectAudio() {
        return {
          source: 'local_audio_probe',
          sha256: audioSha,
          durationSeconds: 10,
          sampleRate: 48000,
          channels: 1,
        };
      },
      async render(input) {
        renderedInputs.push(input);
        throw new Error('RENDER_STOP_ASSERTED');
      },
    };

    const fakeMediaSvc = {
      async mediaInWorkspace(_org, ids) {
        return ids.map((id) => ({
          id,
          path: `https://app.test/uploads/2026/12/07/${id}.${id === 'media-audio-1' ? 'mp3' : 'mp4'}`,
        }));
      },
    };

    const svc = new compositionSvcModule.CampaignLocalCompositionServiceV2(
      fakeMediaSvc,
      stopAtRenderPort,
      store
    );

    const source = {
      organizationId: 'org-a',
      contentDigest: textSha,
      ref: { kind: 'piece', pieceId: 'piece-1', revision: revSha },
    };
    const material = { sourceArtifact: source.ref };
    const manifest = {
      version: 3,
      kind: 'local_owned_composition',
      source: { pieceId: 'piece-1', revision: revSha, textSha256: textSha },
      title: 'Test Reel',
      locale: 'ru',
      funding: { kind: 'local_compute', scope: 'final_only' },
      settings: {
        width: 1080,
        height: 1920,
        fps: 30,
        fit: 'contain_pad',
        transition: 'hard_cut',
        captions: 'authored_timed_text',
      },
      scenes: [{ id: 's1', mediaId: 'vid-1', durationSeconds: 10, sourceAudio: 'silent' }],
      narration: { mediaId: 'media-audio-1', mode: 'replace', gain: 1, offsetSeconds: 0 },
      timedText: { origin: 'authored_timed_text', cues, alignmentEvidenceId: 'ev-1' },
    };

    // Valid same-org alignment passes verification and injects server_evidence into port.render input
    await assert.rejects(
      () => svc.produce('org-a', source, material, manifest, {}, async () => {}, {}, 'op-1'),
      /RENDER_STOP_ASSERTED/
    );
    assert.equal(renderedInputs.length, 1);
    assert.equal(renderedInputs[0].timedText.alignment.kind, 'server_evidence');
    assert.equal(renderedInputs[0].timedText.alignment.evidenceId, 'ev-1');

    // Cross-tenant attempt using org-a's evidenceId in org-b rejects before render
    const sourceB = { ...source, organizationId: 'org-b' };
    await assert.rejects(
      () => svc.produce('org-b', sourceB, material, manifest, {}, async () => {}, {}, 'op-2'),
      /LOCAL_COMPOSITION_ALIGNMENT_EVIDENCE_UNAVAILABLE/
    );

    // Tampered cues fail hash verification before render
    const tamperedManifest = structuredClone(manifest);
    tamperedManifest.timedText.cues[0].text = 'TAMPERED';
    await assert.rejects(
      () => svc.produce('org-a', source, material, tamperedManifest, {}, async () => {}, {}, 'op-3'),
      /LOCAL_COMPOSITION_ALIGNMENT_EVIDENCE_UNAVAILABLE/
    );
  } finally {
    if (prevUploadDir === undefined) delete process.env.UPLOAD_DIRECTORY;
    else process.env.UPLOAD_DIRECTORY = prevUploadDir;
    if (prevStorage === undefined) delete process.env.STORAGE_PROVIDER;
    else process.env.STORAGE_PROVIDER = prevStorage;
    if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontend;
  }
});

test('7. MastraService.transcribeVoice routes to ElevenLabs Scribe when enabled and falls back cleanly otherwise', async () => {
  const { service: elevenLabs, client } = loadElevenLabsServiceHarness();
  await elevenLabs.saveWorkspaceSettings('org-configured', {
    apiKey: 'sk_stt_key_123456',
    enabled: true,
  });

  const noopProxy = new Proxy(
    function () {},
    {
      get(_target, prop) {
        if (prop === '__esModule') return true;
        return noopProxy;
      },
      apply() {
        return noopProxy;
      },
      construct() {
        return noopProxy;
      },
    }
  );

  let fallbackCalls = 0;
  const mastraModule = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/chat/mastra.service.ts',
    {
      '@nestjs/common': NEST_COMMON_STUB,
      '@contentfactory/nestjs-libraries/elevenlabs/elevenlabs.service': {
        ElevenLabsService: class {},
      },
      '@contentfactory/nestjs-libraries/openai/ai.clients': {
        getRoutedMastraModelEntries: () => [],
        getMastraVoice: async () => ({
          listen: async () => {
            fallbackCalls += 1;
            return 'Fallback transcript';
          },
        }),
      },
      '@contentfactory/nestjs-libraries/chat/capabilities/agent-parts.contract': {
        AGENT_VOICE_MAX_BYTES: 15 * 1024 * 1024,
        AGENT_VOICE_MEDIA_TYPES: [
          'audio/ogg',
          'audio/webm',
          'audio/mpeg',
          'audio/wav',
          'audio/mp4',
          'audio/flac',
        ],
      },
      '@contentfactory/nestjs-libraries/chat/conductor/agent-chat.request': {
        AgentChatRequestError: class AgentChatRequestError extends Error {
          constructor(code, status, message) {
            super(message);
            this.code = code;
            this.status = status;
          }
        },
        openProposalTargets: () => [],
      },
      '@contentfactory/nestjs-libraries/chat/conductor/secret-shapes': {
        withoutSecretShapes: (text) => String(text ?? ''),
      },
    },
    {
      resolve(request) {
        if (
          request === '@nestjs/common' ||
          request.startsWith('@contentfactory/nestjs-libraries/elevenlabs/') ||
          request === '@contentfactory/nestjs-libraries/openai/ai.clients' ||
          request === '@contentfactory/nestjs-libraries/chat/capabilities/agent-parts.contract' ||
          request === '@contentfactory/nestjs-libraries/chat/conductor/agent-chat.request' ||
          request === '@contentfactory/nestjs-libraries/chat/conductor/secret-shapes'
        ) {
          return undefined;
        }
        return noopProxy;
      },
    }
  );

  const fakeMastraSelf = {
    elevenLabs,
    aiUsage: {
      executeAiOperation: async (_orgId, _feature, work) => work(),
    },
  };

  // Configured workspace -> goes through isolateAudio + Scribe, 0 fallback calls
  const sttConfigured = await mastraModule.MastraService.prototype.transcribeVoice.call(
    fakeMastraSelf,
    { organizationId: 'org-configured', userId: 'u1' },
    { buffer: Buffer.from('OggSFAKEVOICE'), mimeType: 'audio/ogg; codecs=opus' }
  );
  assert.equal(sttConfigured.text, 'Расшифрованная заметка для поста.');
  assert.equal(fallbackCalls, 0);
  assert.equal(client.calls.some((c) => c.op === 'transcribeScribe'), true);

  // Unconfigured workspace -> gracefully falls back to getMastraVoice
  const sttFallback = await mastraModule.MastraService.prototype.transcribeVoice.call(
    fakeMastraSelf,
    { organizationId: 'org-unconfigured', userId: 'u2' },
    { buffer: Buffer.from('OggSFAKEVOICE'), mimeType: 'audio/ogg' }
  );
  assert.equal(sttFallback.text, 'Fallback transcript');
  assert.equal(fallbackCalls, 1);
});

test('8. Synthesize threshold splits <=1200 OGG voice vs >1200 MP3 audio, and TelegramProvider calls sendVoice vs sendAudio', async () => {
  const { service } = loadElevenLabsServiceHarness();
  await service.saveWorkspaceSettings('org-a', {
    apiKey: 'sk_tg_key_123456',
    enabled: true,
  });
  await service.selectAvatarVoice('org-a', 'avatar-1', {
    voiceId: 'voice-1',
    voiceName: 'Rachel',
    generatePreview: false,
  });

  const shortAudio = await service.synthesizePostAudio('org-a', {
    text: 'Короткий голосовой пост для Telegram.',
    avatarId: 'avatar-1',
    purpose: 'auto',
  });
  assert.equal(shortAudio.formatKind, 'telegram_voice');
  assert.equal(shortAudio.mimeType, 'audio/ogg');

  const longAudio = await service.synthesizePostAudio('org-a', {
    text: 'А'.repeat(1250),
    avatarId: 'avatar-1',
    purpose: 'auto',
  });
  assert.equal(longAudio.formatKind, 'telegram_audio');
  assert.equal(longAudio.mimeType, 'audio/mpeg');

  const sentCalls = [];
  class FakeTelegramBot {
    async getChat() {
      return { username: 'testchan' };
    }
    async sendVoice(chatId, media, options, fileOptions) {
      sentCalls.push({ method: 'sendVoice', chatId, media, fileOptions });
      return { message_id: 101, chat: { username: 'testchan' } };
    }
    async sendAudio(chatId, media, options, fileOptions) {
      sentCalls.push({ method: 'sendAudio', chatId, media, fileOptions });
      return { message_id: 102, chat: { username: 'testchan' } };
    }
    async sendMessage(chatId, text) {
      sentCalls.push({ method: 'sendMessage', chatId, text });
      return { message_id: 103, chat: { username: 'testchan' } };
    }
  }

  const tgStub = new Proxy(
    function () {},
    {
      get(_t, prop) {
        if (prop === '__esModule') return true;
        return tgStub;
      },
      apply() {
        return tgStub;
      },
      construct() {
        return tgStub;
      },
    }
  );

  const tgModule = loadTypeScriptModule(
    'libraries/nestjs-libraries/src/integrations/social/telegram.provider.ts',
    {
      'node-telegram-bot-api': FakeTelegramBot,
      mime: {
        default: {
          getType: (p) =>
            p.endsWith('.opus') ? 'audio/opus' : p.endsWith('.mp3') ? 'audio/mpeg' : null,
        },
        getType: (p) =>
          p.endsWith('.opus') ? 'audio/opus' : p.endsWith('.mp3') ? 'audio/mpeg' : null,
      },
      './media-upload-sources': {
        openMediaUploadStreams: async (mediaList) => ({
          sources: (mediaList || []).map((m) => ({ stream: `STREAM:${m.path}` })),
          close: async () => {},
        }),
      },
      './telegram-formatting': {
        TELEGRAM_CAPTION_LIMIT: 1024,
        telegramHtml: (s) => String(s ?? ''),
      },
      './provider-error-diagnostic': {
        providerErrorDiagnostic: (_id, err) => {
          throw err;
        },
      },
      '@contentfactory/nestjs-libraries/integrations/social.abstract': {
        SocialAbstract: class SocialAbstract {},
        BadBody: class BadBody extends Error {},
        RefreshToken: class RefreshToken extends Error {},
      },
    },
    {
      resolve(request) {
        if (
          request === 'node-telegram-bot-api' ||
          request === 'mime' ||
          request === './media-upload-sources' ||
          request === './telegram-formatting' ||
          request === './provider-error-diagnostic' ||
          request === '@contentfactory/nestjs-libraries/integrations/social.abstract'
        ) {
          return undefined;
        }
        return tgStub;
      },
    }
  );

  const provider = new tgModule.TelegramProvider();
  const voiceRaw = [{ path: 'https://cdn.test/uploads/post-voice.opus' }];
  const voiceMedia = provider.processMedia(voiceRaw, [{ stream: 'VOICE_STREAM' }]);
  assert.equal(voiceMedia[0].type, 'voice');
  assert.equal(voiceMedia[0].fileOptions.contentType, 'audio/ogg');
  assert.equal(voiceMedia[0].fileOptions.filename, 'post-voice.ogg');

  const audioRaw = [{ path: 'https://cdn.test/uploads/post-podcast.mp3' }];
  const audioMedia = provider.processMedia(audioRaw, [{ stream: 'AUDIO_STREAM' }]);
  assert.equal(audioMedia[0].type, 'audio');
  assert.equal(audioMedia[0].fileOptions.contentType, 'audio/mpeg');

  await provider.post(
    'chat-1',
    'bot-token',
    [{ message: 'Голосовой выпуск', media: voiceRaw }],
    { internalId: 'chat-1' }
  );
  await provider.post(
    'chat-1',
    'bot-token',
    [{ message: 'Аудиовыпуск', media: audioRaw }],
    { internalId: 'chat-1' }
  );

  assert.equal(sentCalls.some((c) => c.method === 'sendVoice'), true);
  assert.equal(sentCalls.some((c) => c.method === 'sendAudio'), true);
});

test('9. Workspace limit 0 normalizes to unlimited (null), while values 1..99 are rejected', async () => {
  const { service } = loadElevenLabsServiceHarness();

  const unlimited = await service.saveWorkspaceSettings('org-limit', {
    apiKey: 'sk_org_limit_secret_123456',
    enabled: true,
    monthlyCharLimit: 0,
  });
  assert.equal(unlimited.configured, true);
  assert.equal(unlimited.enabled, true);
  assert.equal(unlimited.monthlyCharLimit, null);

  await assert.rejects(
    () =>
      service.saveWorkspaceSettings('org-limit', {
        monthlyCharLimit: 50,
      }),
    (err) => err?.response?.code === 'ELEVENLABS_LIMIT_INVALID'
  );
});
