import {load,save,drop} from './offline-core.js';

export const sessionFor=group=>{
  const session=load();
  return session&&session.group===group?session:null;
};
export async function enable(group,revision,fetchCache) {
  const session={group,revision,at:new Date().toISOString(),synced:false,
    syncKey:crypto.randomUUID(),batches:[],cache:await fetchCache()};
  save(session);
  return session;
}
export function addBatch(group,batch) {
  const session=sessionFor(group);
  if(session&&!session.batches.some(item=>item.lot===batch.lot)) {
    session.batches.push(batch);
    save(session);
  }
  return session;
}
export function removeBatch(group,lot) {
  const session=sessionFor(group);
  if(session){session.batches=session.batches.filter(item=>item.lot!==lot);save(session);}
  return session;
}
export const abandon=group=>{if(sessionFor(group))drop();};
