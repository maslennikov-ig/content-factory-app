const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const root = 'libraries/nestjs-libraries/src/';
const policy = loadTypeScriptModule(root + 'integrations/youtube-data-policy.ts');
const { ResultsDashboardService } = loadTypeScriptModule(root + 'analytics-results/results-dashboard.service.ts', {
  '../integrations/youtube-data-policy': policy,
  '@contentfactory/nestjs-libraries/content-intelligence/materials/material-presentation': { materialCode: () => 'M1' },
  '@contentfactory/nestjs-libraries/content-intelligence/text-quality/slop-check': { slopCheck: () => ({ issues: [] }) },
  '@contentfactory/nestjs-libraries/content-intelligence/social-factory/measurement/youtube-analytics-grant': {
    youtubeDerivationPermitted: () => false, youtubeGrantId: id => id,
  },
  './results.repository': { AnalyticsResultsRepository: class {} },
  './results-statistics': {
    evaluateOrganizationPosts: posts => ({ posts, baselines: new Map() }),
    RESULTS_FORMATS: ['post'], RESULTS_AGE_BUCKETS: [],
  },
  './results-sync.service': { ResultsSyncService: class {} },
  './tracked-links.service': { TrackedLinksService: class {} },
});
const before = process.env.CF_YOUTUBE_RESTRICT_API_DATA;
const now = new Date('2026-02-20T08:30:00Z');
beforeEach(() => { process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'true'; });
afterEach(() => {
  if (before === undefined) delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  else process.env.CF_YOUTUBE_RESTRICT_API_DATA = before;
});
function fixture() {
  const channels = [
    { id: 'private', providerIdentifier: 'youtube', name: 'PRIVATE', refreshNeeded: true },
    { id: 'visible', providerIdentifier: 'vk', name: 'Allowed', refreshNeeded: false },
  ];
  const repo = {
    listOrganizationIntegrations: async () => channels,
    listOrganizationIntegrationsForHealth: async () => channels,
    listFailedNativePostsInWindow: async () => [
      { integrationId: 'private', content: 'PRIVATE', error: 'PRIVATE' },
      { integrationId: 'unknown', content: 'PRIVATE', error: 'PRIVATE' },
      { integrationId: 'visible', content: 'Allowed' },
    ],
    loadActiveEvaluationRecords: async () => ({
      rawTrackedPosts: [
        { id:'privatepost', integrationId:'private', platform:'youtube', title:'PRIVATE' },
        { id:'stale', integrationId:'visible', platform:'youtube', title:'PRIVATE' },
        { id:'ok', integrationId:'visible', platform:'vk', title:'Allowed', releaseGroupId:'mixed', releaseGroup:{title:'PRIVATE'}, publishedAt:now },
      ],
      releaseGroupRows: [],
      trackedLinks: [
        {id:'ok-link',trackedPostId:'ok',integrationId:'visible', totalClicks:4},
        {id:'private-link',trackedPostId:'privatepost',totalClicks:555},
        {id:'unclear',releaseGroupId:'mixed',totalClicks:555},
        {id:'wrong',trackedPostId:'ok',integrationId:'private',totalClicks:555},
      ],
    }),
    listNativePublishedPostsForChannels: async () => [],
    loadNativeTagsAndDerivations: async () => ({nativePostsWithTags:[],derivations:[]}),
    findTelegramMetricsForTokens: async () => [],
    findYoutubeAnalyticsGrants: async () => [],
    listFollowerSnapshotsInWindow: async () => [{integrationId:'private',value:999,bucket:now}],
    listDailyLinkClicksInWindow: async () => [
      {linkId:'ok-link',dayBucket:now, clicks:4},
      {linkId:'private-link',dayBucket:now, clicks:555},
    ],
    groupLastSyncedByChannel: async () => [],
  };
  return new ResultsDashboardService(repo, {}, undefined);
}
test('YouTube stays restricted with the old flag absent or disabled',()=>{
  expect(policy.isYouTubeDataRestricted('YouTube')).toBe(true);
  expect(policy.isYouTubeDataRestricted('telegram')).toBe(false);
  delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;
  expect(policy.isYouTubeDataRestricted('youtube')).toBe(true);
  process.env.CF_YOUTUBE_RESTRICT_API_DATA = 'false';
  expect(policy.isYouTubeDataRestricted('youtube')).toBe(true);
});
test('filter source records before health counters, including unresolved channels',async()=>{
  const service=fixture();
  const report=await service.getHealth('org',{excludeRestricted:true},now);
  expect(report.failedPostsCount).toBe(1);
  expect(report.reconnectChannels).toEqual([]);
  expect(JSON.stringify(report)).not.toContain('PRIVATE');
  expect((await service.getHealth('org',{},now)).failedPostsCount).toBe(3);
});
test('source restricted reports cannot include sibling titles or unresolved link clicks',async()=>{
  const dataset=await fixture().loadWorkspaceEvaluationDataset('org',now,true);
  expect(dataset.evaluatedPosts.map(p=>p.id)).toEqual(['ok']);
  expect(dataset.trackedLinks.map(l=>l.id)).toEqual(['ok-link']);
  expect(dataset.evaluatedPosts[0].linkClicks).toBe(4);
  expect(JSON.stringify(dataset)).not.toContain('PRIVATE');
});
