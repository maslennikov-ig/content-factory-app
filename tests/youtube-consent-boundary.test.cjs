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
  for (const purpose of ['agents', 'telegram']) await expect(change(purpose)).rejects.toThrow();
  await change('ai',false,'admin');
  expect(await read()).toMatchObject({ai:false,agents:false});
  expect(db.audienceCommentAuditLog.create).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(db.audienceCommentAuditLog.create.mock.calls)).not.toMatch(/1122334455|synthetic/);
  expect(await readYouTubeConsent(db,'other','channel')).toEqual({ai:false,telegram:false,agents:false});
});
test('legacy grants stay ineffective and can be withdrawn independently of AI', async () => {
  const {auth, change, read, view}=setup();
  await change('ai');
  const { choices } = auth.dataConsent;
  choices.agents = { ...choices.ai, audience: 'authenticated-workspace-mcp-read-only-v1' };
  choices.telegram = { ...choices.ai, audience: require('node:crypto').createHash('sha256')
    .update(JSON.stringify(['telegram', 'org', '1122334455'])).digest('hex') };
  expect(await read()).toMatchObject({ai:true,agents:false,telegram:false});
  expect(await read()).not.toHaveProperty('telegramChatId');
  expect(await view()).toMatchObject({agentsReady:false,telegramReady:false,pendingWithdrawal:['telegram','agents']});
  await change('telegram',false,'admin');
  await change('agents',false);
  expect(await view()).toMatchObject({ai:true,pendingWithdrawal:[]});
});

test('disabled, reassigned and revoked channels cannot use AI consent', async () => {
  const {auth,channel,change,read,view}=setup();
  await change('ai');
  channel.disabled=true;
  expect((await read()).ai).toBe(false);
  expect(await view()).toMatchObject({canGrant:false,canRevoke:true});
  channel.disabled=false;
  auth.invalidSince=new Date();
  expect((await read()).ai).toBe(false);
  auth.invalidSince=null;auth.authorizedBy='admin';
  expect((await read()).ai).toBe(false);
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
