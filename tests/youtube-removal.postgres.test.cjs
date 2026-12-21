'use strict';
const { randomUUID } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const { loadTypeScriptModule: load } = require('./helpers/load-ts-module.cjs');
const root = 'libraries/nestjs-libraries/src/database/prisma/integrations';
const { deleteYoutubeChannel, processYouTubeRemoval } = load(root+'/youtube-channel-revocation.ts');
const { withYouTubeWriteFence } = load(root+'/youtube-write-fence.ts');
const { saveYouTubeRefresh, recordAuthorization } = load(root+'/youtube-authorization.ts');
const { admitGoogleConnection } = load(root+'/youtube-grant-barrier.ts');
const { exportRemovalReceipts, parseRemovalReceipts, sanitizeRestoredYoutube } = load('scripts/operations/youtube-restore-quarantine.ts');

const url = process.env.CF_YT_ERASURE_FIXTURE;
if (url && (process.env.CF_DOCKER_CI_DISPOSABLE_POSTGRES !== '1' ||
    !/^postgresql:\/\/postgres@127\.0\.0\.1:\d+\/yt_erase_fixture$/.test(url))) throw Error('Disposable YouTube fixture required');
const isolated = url ? test : test.skip;
isolated('real PostgreSQL: deletion, busy writer, failed cache, replay, restore, sibling isolation', async()=>{
 const db=new PrismaClient({datasourceUrl:url});
 const owner=randomUUID(), sibling=randomUUID(), id=randomUUID(), other=randomUUID();
 const keys=[id,other];
 const scope={integrationId:id,organizationId:owner};
 const seed=async(org,channel,root)=> {
   await db.organization.create({data:{id:org,name:org}});
   const row=await db.integration.create({data:{organizationId:org,id:channel,providerIdentifier:'youtube',
      type:'social',name:'test',rootInternalId:root,internalId:'remote-'+channel,token:'access-'+channel,refreshToken:'refresh-'+channel}});
   await db.$transaction(tx=>recordAuthorization(tx,row,'test-actor'));
   const fields={organizationId:org,integrationId:channel,platform:'youtube'};
   await db.audienceCommentThread.create({data:{...fields,latestCommentAt:new Date(),externalThreadId:'thread',externalPostId:'post',latestCommentText:'copy'}});
   await db.analyticsTrackedPost.create({data:{...fields,externalPostId:'post',publishedAt:new Date()}});
   return row;
 };
 const effects={revoke:jest.fn(),invalidGrant:jest.fn(),removePosts:jest.fn(async()=>[]),clearCache:jest.fn().mockRejectedValueOnce(Error('lost cache'))};
 try{
   const row=await seed(owner,id,id);
   await seed(sibling,other,id);
   await expect(deleteYoutubeChannel(db,owner,id,effects)).rejects.toMatchObject({status:409});
   expect(effects.revoke).not.toHaveBeenCalled();
   await db.integration.update({where:{id:other},data:{rootInternalId:other}});
   let release, entered;
   const locked=new Promise(resolve=>{entered=resolve});
   const unlocked=new Promise(resolve=>{release=resolve});
   const writer=withYouTubeWriteFence(db,owner,id,async tx=>{
     entered();await unlocked;
     await tx.integrationAnalyticsSnapshot.create({data:{integrationId:id,metric:'followers',value:1,bucket:new Date()}});
   });
   await locked;
   const deletion=deleteYoutubeChannel(db,owner,id,effects).catch(e=>e);
   release();
   await writer;
   expect((await deletion).status).toBe(503);
   const ticket=await db.youTubeRemoval.findUniqueOrThrow({where:{integrationId:id}});
   expect(ticket.state).toBe('CACHE');
   expect(await db.audienceCommentThread.count({where:scope})).toBe(0);
   expect(await db.analyticsTrackedPost.count({where:scope})).toBe(0);
   expect(await db.integrationAnalyticsSnapshot.count({where:{integrationId:id}})).toBe(0);
   expect(await db.youTubeAuthorization.count({where:scope})).toBe(0);
   await expect(withYouTubeWriteFence(db,owner,id,async()=>true)).rejects.toThrow();
   await expect(db.$transaction(tx=>admitGoogleConnection(tx,id,row.createdAt))).rejects.toThrow();
   expect(await saveYouTubeRefresh(db,row,{accessToken:'late',expiresIn:60})).toBe(false);
   await db.youTubeRemoval.update({where:{integrationId:id},data:{nextAttemptAt:new Date(0)}});
   await processYouTubeRemoval(db,ticket,effects);
   expect(effects.revoke).toHaveBeenCalledTimes(1);
   const receipts=parseRemovalReceipts(await exportRemovalReceipts(db));
   expect(receipts.find(r=>r.integrationId===id).state).toBe('COMPLETE');
   // Simulate restoring a copy predating the removal, in this fixture only.
   await db.youTubeRemoval.delete({where:{integrationId:id}});
   await db.integration.update({where:{id},data:{token:'stale',refreshToken:'old',deletedAt:null}});
   await sanitizeRestoredYoutube(db,receipts.filter(r=>r.integrationId===id),false);
   expect(await db.integration.findUnique({where:{id}})).toMatchObject({token:'',refreshToken:null,disabled:true,internalId:'removed:'+id});
   expect(await db.audienceCommentThread.count({where:{organizationId:sibling,integrationId:other}})).toBe(1);
   expect(await db.analyticsTrackedPost.count({where:{organizationId:sibling,integrationId:other}})).toBe(1);
 } finally {
   await db.youTubeRemoval.deleteMany({where:{integrationId:{in:keys}}});
   await db.youTubeAuthorization.deleteMany({where:{integrationId:{in:keys}}});
   await db.organization.deleteMany({where:{id:{in:[owner,sibling]}}});
   await db.$disconnect();
 }
},30000);
