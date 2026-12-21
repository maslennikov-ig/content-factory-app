const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');

const root = 'libraries/nestjs-libraries/src/database/prisma/integrations';
const { deleteChannelWithPosts } = loadTypeScriptModule(`${root}/delete-channel.ts`);

test('explicit YouTube deletion revokes and purges before deleting authored posts', async () => {
  const calls = [];
  const integrations = {
    getIntegrationById: async () => ({ providerIdentifier: 'youtube' }),
    deleteChannel: jest.fn(),
    deleteYoutubeChannel: async (org, id, removePosts) => {
      calls.push(['revoke', org, id]);
      return { channel: { id }, posts: (await removePosts(org,id)).length };
    },
  };
  const posts = { deleteChannelPosts: async (org, id) => (calls.push(['posts', org, id]), ['p1']) };
  await expect(deleteChannelWithPosts({ integrations, posts }, 'org', 'yt')).resolves.toEqual({
    channel: { id: 'yt' }, posts: 1,
  });
  expect(calls).toEqual([['revoke', 'org', 'yt'], ['posts', 'org', 'yt']]);
  expect(integrations.deleteChannel).not.toHaveBeenCalled();
});

test('a failed YouTube revocation does not delete posts', async () => {
  const integrations = {
    getIntegrationById: async () => ({ providerIdentifier: 'youtube' }),
    deleteChannel: jest.fn(),
    deleteYoutubeChannel: jest.fn().mockRejectedValue(new Error('Revocation unavailable')),
  };
  const posts = { deleteChannelPosts: jest.fn() };
  await expect(deleteChannelWithPosts({ integrations, posts }, 'org', 'yt')).rejects.toThrow('Revocation unavailable');
  expect(posts.deleteChannelPosts).not.toHaveBeenCalled();
});

const { deleteYoutubeChannel, processYouTubeRemoval } = loadTypeScriptModule(root+'/youtube-channel-revocation.ts', {
  './youtube-purge': {
    youtubeChannelTombstone: loadTypeScriptModule(root+'/youtube-purge.ts').youtubeChannelTombstone,
    purgeAuthorizedData: (tx, org, id) => tx.purge(org, id),
  },
});
const { isInvalidGoogleGrant } = loadTypeScriptModule('libraries/nestjs-libraries/src/integrations/social/youtube-revoke.ts');
const { saveYouTubeRefresh } = loadTypeScriptModule(root+'/youtube-authorization.ts');
const { inspectYouTubeGrant } = loadTypeScriptModule(root+'/youtube-retention.ts');

function fixture(extra = {}) {
  const row = { id: 'yt', organizationId:'org', createdAt: new Date(), providerIdentifier: 'youtube', token: 'access',
    refreshToken:'secret', internalId:'channel', rootInternalId:'subject', deletedAt:null, disabled:false, ...extra };
  let ticket;
  const actions = {
    revoke: jest.fn(async () => {}), invalidGrant: jest.fn(async()=>false),
    clearCache: jest.fn(async()=>{}), removePosts: jest.fn(async()=>['a']),
  };
  const db = {
    purge: jest.fn(), $transaction: fn=>fn(db),
    integration: {
      findFirst: jest.fn(async ({where}) => where.organizationId === row.organizationId ? row : null),
      findFirstOrThrow: async () => row,
      count: jest.fn(async()=>0),
      updateMany: jest.fn(async ({data})=>{Object.assign(row,data); return {count:1}}),
      update: jest.fn(async ({data})=> Object.assign(row,data)),
    },
    youTubeGrantBarrier:{upsert: jest.fn(), update: jest.fn()},
    youTubeAuthorization: { findUnique: jest.fn(), upsert: jest.fn() },
    youTubeRemoval:{
      findUnique: async()=>ticket, create: async({data})=>(ticket={...data}),
      updateMany: async({data})=>{Object.assign(ticket,data);return {count:1}},
      findUniqueOrThrow: async()=>({...ticket}), update: async({data})=>Object.assign(ticket,data),
    },
  };
  return { db, row, actions, ticket:()=>ticket, remove:()=>deleteYoutubeChannel(db,'org','yt',actions) };
}

test('rejects unknown and shared grants before changing a row, including a sibling in another workspace',async()=>{
  for (const f of [fixture({rootInternalId:null}),fixture({rootInternalId:'channel'}),fixture()]) {
    f.db.integration.count.mockResolvedValue(1);
    await expect(f.remove()).rejects.toMatchObject({status:409,response:{code:'YOUTUBE_SHARED_GRANT'}});
    expect(f.actions.revoke).not.toHaveBeenCalled();
    expect(f.db.integration.updateMany).not.toHaveBeenCalled();
  }
});
test('refuses another tenant without revoking access',async()=>{
 const f=fixture({organizationId:'sibling'});
 await expect(f.remove()).rejects.toMatchObject({status:404});
 expect(f.actions.revoke).not.toHaveBeenCalled();
});
test('lost claim never sends a token', async()=>{
 const f=fixture();f.db.integration.updateMany.mockResolvedValue({count:0});
 await expect(f.remove()).rejects.toMatchObject({status:503});
 expect(f.actions.revoke).not.toHaveBeenCalled();
});
test.each(['secret',null])('revoke once and acknowledge only after purge, cache and posts (%s)',async refreshToken=>{
 const f=fixture({refreshToken});
 await expect(f.remove()).resolves.toMatchObject({posts:1,channel:{id:'yt'}});
 expect(f.actions.revoke).toHaveBeenCalledWith(refreshToken||'access');
 expect(f.db.purge).toHaveBeenCalledWith('org','yt');
 expect(f.actions.clearCache).toHaveBeenCalledWith('org','yt');
 expect(f.row).toMatchObject({token:'',refreshToken:null,disabled:true});
 expect(f.ticket().state).toBe('COMPLETE');
 expect(JSON.stringify(f.ticket())).not.toContain('secret');
 await f.remove();
 expect(f.actions.revoke).toHaveBeenCalledTimes(1);
});
test('unavailable provider leaves retryable removal but erases local content',async()=>{
 const f=fixture();
 f.actions.revoke.mockRejectedValueOnce(new Error('secret'));
 await expect(f.remove()).rejects.toMatchObject({status:503});
 expect(f.ticket().state).toBe('REVOKE');
 expect(f.row).toMatchObject({disabled:true,token:'',refreshToken:'secret'});
 expect(f.db.purge).toHaveBeenCalledTimes(1);
 await f.remove();
 expect(f.ticket().state).toBe('COMPLETE');
});
test('lost response and confirmed invalid grant leave no retry credential',async()=>{
 const f=fixture();
 f.actions.revoke.mockRejectedValueOnce(new Error('secret'));
 f.actions.invalidGrant.mockResolvedValue(true);
 await f.remove();
 expect(f.row.refreshToken).toBeNull();
 expect(f.ticket().state).toBe('COMPLETE');
});
test.each(['purge','cache'])('restart after a failed %s never repeats a confirmed revoke', async stage=>{
 const f=fixture();
 (stage==='purge'?f.db.purge:f.actions.clearCache).mockRejectedValueOnce(new Error('secret'));
 await expect(f.remove()).rejects.toMatchObject({status:503});
 expect(f.ticket().state).toBe(stage.toUpperCase());
 await f.remove();
 expect(f.actions.revoke).toHaveBeenCalledTimes(1);
 expect(f.ticket().state).toBe('COMPLETE');
});
test('quarantined restores never present success or contact Google',async()=>{
 const f=fixture();
 await expect(processYouTubeRemoval(f.db,{state:'QUARANTINED_RESTORE'},f.actions)).rejects.toMatchObject({status:503});
 expect(f.actions.revoke).not.toHaveBeenCalled();
});
test('a late refresh uses original credentials and id, never an upsert',async()=>{
 const f=fixture();f.db.integration.updateMany.mockResolvedValue({count:0});
 expect(await saveYouTubeRefresh(f.db,f.row,{accessToken:'late',expiresIn:3600})).toBe(false);
 expect(f.db.integration.updateMany.mock.calls[0][0].where).toMatchObject({
   organizationId:'org',id:'yt',token:'access',refreshToken:'secret',deletedAt:null,disabled:false,
 });
});
test('only an OAuth invalid_grant response can confirm persistent access loss',async()=>{
 const invalid={response:{status:400,data:{error:'invalid_grant'}}};
 for(const value of [new Error('invalid_grant'), {response:{status:401}}, {response:{status:400,data:{error:'invalid_client'}}}]) {
   expect(isInvalidGoogleGrant(value)).toBe(false);
 }
 expect(isInvalidGoogleGrant(invalid)).toBe(true);
 const f=fixture();
 const now=new Date('2042-03-05T05:30:00Z');
 const provider={refreshToken:jest.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValue(invalid)};
 f.row.createdAt=now;
 await inspectYouTubeGrant(f.db,f.row,provider,now);
 expect(f.db.integration.updateMany).not.toHaveBeenCalled();
 await inspectYouTubeGrant(f.db,f.row,provider,now);
 expect(f.ticket()).toBeUndefined();
 expect(f.db.youTubeAuthorization.upsert).toHaveBeenCalledTimes(1);
 f.db.youTubeAuthorization.findUnique.mockResolvedValue({invalidSince:now});
 await inspectYouTubeGrant(f.db,f.row,provider,new Date(+now+86400001));
 expect(f.ticket()).toMatchObject({reason:'EXTERNAL',state:'PURGE'});
 await processYouTubeRemoval(f.db,f.ticket(),f.actions);
 expect(f.actions.revoke).not.toHaveBeenCalled();
 expect(f.actions.removePosts).not.toHaveBeenCalled();
 expect(f.row.token).toBe('');
});

test('the official revocation request sends the credential in the POST body and only accepts HTTP 200', async () => {
  const { revokeYouTubeToken } = loadTypeScriptModule('libraries/nestjs-libraries/src/integrations/social/youtube-revoke.ts');
  const original = global.fetch;
  try {
    global.fetch = jest.fn().mockResolvedValue({ status: 200 });
    await expect(revokeYouTubeToken('test-token')).resolves.toBeUndefined();
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe('https://oauth2.googleapis.com/revoke');
    expect(options.method).toBe('POST');
    expect(options.body.get('token')).toBe('test-token');
    expect(options.redirect).toBe('error');
    global.fetch.mockResolvedValue({ status: 400 });
    await expect(revokeYouTubeToken('test-token')).rejects.toThrow('Google access revocation could not be confirmed');
    global.fetch.mockRejectedValue(new Error('test-token')); // error text must be sanitized
    await expect(revokeYouTubeToken('test-token')).rejects.toThrow('Google access revocation could not be confirmed');
  } finally { global.fetch = original; }
});

test('Redis purge visits all scan pages for just the channel', async () => {
  const { purgeYouTubeAnalyticsCache } = loadTypeScriptModule(`${root}/youtube-analytics-cache.ts`);
  const redis = {
    scan: jest.fn().mockResolvedValueOnce(['5', ['integration:org:yt:30']]).mockResolvedValueOnce(['0', ['integration:org:yt:7']]),
    del: jest.fn(),
  };
  await purgeYouTubeAnalyticsCache(redis, 'org', 'yt');
  expect(redis.scan.mock.calls).toEqual([
    ['0', 'MATCH', 'integration:org:yt:*', 'COUNT', 100],
    ['5', 'MATCH', 'integration:org:yt:*', 'COUNT', 100],
  ]);
  expect(redis.del.mock.calls).toEqual([['integration:org:yt:30'], ['integration:org:yt:7']]);
});

test('unconfirmed revocation cannot retain a credential indefinitely or report success',async()=>{
 const f=fixture();
 f.actions.revoke.mockRejectedValue(Error('timeout'));
 await expect(f.remove()).rejects.toMatchObject({status:503});
 f.ticket().requestedAt=new Date(Date.now()-6*86400000);
 await expect(f.remove()).rejects.toMatchObject({status:503});
 expect(f.row).toMatchObject({token:'',refreshToken:null,rootInternalId:null});
 expect(f.ticket().state).toBe('UNCONFIRMED');
});
