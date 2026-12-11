import {load,save,blocked} from './offline-core.js';

export class Remote extends Error {
  constructor(reply,problem) {
    super(problem.message);
    this.code=problem.code;
    this.status=reply.status;
    this.facts=problem.facts;
  }
}

async function request(path,options) {
  const response=await fetch('/api/'+path,options);
  const data=await response.json();
  if(!response.ok) throw new Remote(response,data);
  return data;
}

export async function query(path,options) {
  const session=load();
  if(session) {
    const snapshot=session.cache[path];
    if(snapshot) return structuredClone(snapshot);
    throw blocked();
  }
  return request(path,options);
}

const headers={'content-type':'application/json'};
export function act(group,operation,key,body) {
  return request('group/'+group+'/'+operation,{
    method:'POST',headers:{...headers,'x-operation':key},body:JSON.stringify(body),
  });
}

// 离线返网核销与清账：同一操作号重发，服务端幂等返回逐批结果。
export async function syncUp(group,operation,key,body) {
  const data=await request('group/'+group+'/'+operation,{
    method:'POST',headers:{...headers,'x-operation':key},body:JSON.stringify(body),
  });
  if(operation==='sync') {
    const session=load();
    if(session) {session.synced=true;save(session);}
  }
  return data;
}
