const KEY='prep-offline-v1';
export function load(){
  try{const v=JSON.parse(localStorage.getItem(KEY));return v&&!v.synced?v:null;}
  catch{return null;}
}
export function save(s){localStorage.setItem(KEY,JSON.stringify(s));}
export function drop(){localStorage.removeItem(KEY);}
export const blocked=()=>Object.assign(new Error('离线暂存中，禁止网络办理。'),{code:'offline_blocked'});
