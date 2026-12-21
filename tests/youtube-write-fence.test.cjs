const { loadTypeScriptModule } = require('./helpers/load-ts-module.cjs');
const { withYouTubeWriteFence } = loadTypeScriptModule('libraries/nestjs-libraries/src/database/prisma/integrations/youtube-write-fence.ts');

test.each([null, 'removed', 'pending'])('refuses late work (%s) before persistence',async reason=>{
 const action = jest.fn();
 const tx = { integration: {findFirst: async()=> reason && {providerIdentifier:'youtube'}, updateMany: async()=>({count:0})} };
 const db = {$transaction: callback=> callback(tx)};
 await expect(withYouTubeWriteFence(db,'workspace','channel',action)).rejects.toThrow();
 expect(action).not.toHaveBeenCalled();
});
test('write is inside the same transaction as the scoped active row lock', async()=>{
 const events=[];
 const tx={integration:{findFirst:async()=>({providerIdentifier:'youtube'}),updateMany: async args=>{events.push(args.where);return {count:1}}}};
 const db={$transaction: async callback=>{const out=await callback(tx);events.push('commit');return out}};
 await expect(withYouTubeWriteFence(db,'org','yt',async t=>{expect(t).toBe(tx);events.push('write');return 5})).resolves.toBe(5);
 expect(events).toEqual([expect.objectContaining({id:'yt',organizationId:'org',deletedAt:null,disabled:false,refreshNeeded:false}),'write','commit']);
});
