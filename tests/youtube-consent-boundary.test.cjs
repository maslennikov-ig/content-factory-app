const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const root='libraries/nestjs-libraries/src/integrations/';
const {youtubeAiRecipient,youtubeDraftModel}=loadTypeScriptModule(root+'youtube-draft-provider.ts',{
  '@langchain/openai': {ChatOpenAI: class {constructor(o){this.options=o;}}},
  '../openai/ai.roles':{modelFor:(_,c)=>c.textModel},
});
const router={provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1',textModel:'openai/gpt-4.1',apiKey:'synthetic'};
const config=jest.fn(async()=>router);
const {readYouTubeConsent,consentView,decideYouTubeConsent}=loadTypeScriptModule(root+'youtube-data-consent.ts',{
  '../openai/ai.provider.config':{loadAiConfig:config},
  './youtube-draft-provider':{youtubeAiRecipient},
  '../database/prisma/integrations/youtube-grant-barrier':{lockGoogleChanges:jest.fn()},
});
const prev=process.env.CF_YOUTUBE_RESTRICT_API_DATA;
beforeEach(()=>{process.env.CF_YOUTUBE_RESTRICT_API_DATA='true';config.mockReset().mockResolvedValue(router);});
afterEach(()=>{if(prev===undefined)delete process.env.CF_YOUTUBE_RESTRICT_API_DATA;else process.env.CF_YOUTUBE_RESTRICT_API_DATA=prev;});

function setup(){
  const auth={authorizedBy:'connector',dataConsent:null,lastVerifiedAt:new Date(),invalidSince:null};
  const channel={disabled:false,inBetweenSteps:false,refreshNeeded:false};
  const member={role:'ADMIN',user:{telegramChatId:'1122334455'}};
  const db={
    integration:{findFirst:async({where})=>where.organizationId==='org'&&where.id==='channel'?channel:null},
    userOrganization:{findFirst:async({where})=>where.userId==='connector'?member:where.userId==='admin'?{role:'ADMIN',user:{}}:null},
    youTubeAuthorization:{findUnique:async()=>auth, updateMany:async({data})=>{Object.assign(auth,data);return{count:1};}},
    audienceCommentAuditLog:{create:jest.fn()},
    $transaction:cb=>cb(db),
  };
  const view=(user='connector')=>consentView(db,'org','channel',user);
  const read=()=>readYouTubeConsent(db,'org','channel');
  const change=async(purpose,granted=true,user='connector',rev)=>
    decideYouTubeConsent(db,'org','channel',user,{purpose,granted,revision:rev||(await view(user)).revision});
  return {db,member,auth,channel,view,read,change};
}
test('only the authorizing user can opt in, and each purpose requires a fresh revision',async()=>{
  const {db,view,read,change}=setup();
  const v=await view();
  expect(v).toMatchObject({canGrant:true,ai:false,telegram:false,agents:false,aiRecipient:'OpenRouter → OpenAI'});
  expect(JSON.stringify(v)).not.toMatch(/1122334455|synthetic/);
  await expect(change('agents',true,'admin')).rejects.toThrow();
  await change('ai');
  await expect(change('telegram',true,'connector',v.revision)).rejects.toThrow();
  expect(await read()).toMatchObject({ai:true,telegram:false,agents:false});
  await change('agents');
  await change('ai',false,'admin');
  expect(await read()).toMatchObject({ai:false,agents:true});
  expect(db.audienceCommentAuditLog.create).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(db.audienceCommentAuditLog.create.mock.calls)).not.toMatch(/1122334455|synthetic/);
  expect(await readYouTubeConsent(db,'other','channel')).toEqual({ai:false,telegram:false,agents:false});
});
test('reassignment, revoked grant and changed Telegram binding never inherit consent',async()=>{
  const {auth,channel,member,change,read,view}=setup();
  await change('telegram');
  expect((await read()).telegramChatId).toBe('1122334455');
  member.user.telegramChatId='998877';
  expect((await read()).telegram).toBe(false);
  expect((await view()).pendingWithdrawal).toContain('telegram');
  await change('agents');
  channel.disabled=true;
  expect((await read()).agents).toBe(false);
  expect(await view()).toMatchObject({canGrant:false,canRevoke:true});
  await change('telegram',false);
  channel.disabled=false;
  auth.invalidSince=new Date();
  expect((await read()).agents).toBe(false);
  auth.invalidSince=null;auth.authorizedBy='admin';
  expect((await read()).agents).toBe(false);
  auth.authorizedBy=null;
  expect((await view()).needsReconnect).toBe(true);
  await expect(change('ai')).rejects.toThrow();
});
test('recipient change invalidates grant; untrusted endpoint cannot be selected', async()=>{
  const {change,read,view}=setup();
  await change('ai');
  config.mockResolvedValue({provider:'openai',apiKey:'synthetic',textModel:'gpt-4.1'});
  expect((await read()).ai).toBe(false);
  config.mockResolvedValue({...router,baseUrl:'https://unknown.invalid/v1'});
  expect((await view()).aiRecipient).toBe('');
  await expect(change('ai')).rejects.toThrow();
  await change('ai',false);
});
test('only explicitly pinned routes have a model and no alternate endpoints or redirects',async()=>{
  const {options}=youtubeDraftModel(router);
  expect(options.maxRetries).toBe(0);
  expect(options.modelKwargs).toMatchObject({store:false,provider:{only:['openai'],allow_fallbacks:false,zdr:true,data_collection:'deny'}});
  await expect(options.configuration.fetch('https://unlisted.invalid/')).rejects.toThrow();
  for(const textModel of ['auto','openai/gpt-4.1:free','other/gpt-4.1'])expect(()=>youtubeDraftModel({...router,textModel})).toThrow();
});
