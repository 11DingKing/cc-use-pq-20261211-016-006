import {query,act,syncUp} from './api.js';
import {actions,button,el,h,p,states} from './ui.js';
import {load as offlineLoad} from './offline-core.js';
const top=document.getElementById('groups'),host=document.getElementById('work'),notice=document.getElementById('notice');
let list,active,pending,busy=false;

const views={
  prep:()=>import('./preparation.js'),
  materials:()=>import('./handout.js'),
  teaching:()=>import('./teaching.js'),
  history:()=>import('./history.js'),
  record:()=>import('./records.js'),
};
const labels={prep:'准备稿',materials:'领料',teaching:'演示',history:'流水',record:'课后记录'};

function inform(text,fail=false){
  notice.textContent=text;
  notice.className=fail?'error':'';
}
const retry=job=>button('重新确认',()=>settle(job),{class:'alt'});
const lost=job=>{inform('回执暂未收到。',true);notice.append(' ',retry(job));};

async function overview(){
  list=await query('groups');
  top.replaceChildren(el('ul',{class:'grid'},...list.groups.map(group=>el('li',{class:'card'},
    h(3,group.label),p(group.menu+' · '+group.count+' 人'),
    p(states[group.state],{'data-state':group.id}),
    actions(button('进入小组',()=>open(group.id,'prep'),{'data-group':group.id}))))));
}

function fresh(){
  active?.abort();
  active=new AbortController();
  host.hidden=false;
  host.textContent='打开中…';
  return active.signal;
}

async function open(id,kind){
  const scope=fresh();
  const card=list?.groups.find(group=>group.id===id);
  const work=el('div',{});
  const navigation=actions(...Object.entries(labels).map(([key,label])=>button(label,()=>open(id,key),
    {class:'alt','data-view':key,disabled:key==='record'&&card?.state!=='finished'})));
  host.replaceChildren(navigation,work);
  const events={signal:scope,
    submit:(operation,input)=>submit(scope,id,kind,operation,input),
    rerender:()=>open(id,kind),
    offlineSync:(gid,key,input)=>settle({sync:true,id:gid,key,input,signal:scope})};
  try{
    const chunk=await views[kind]();
    if(scope.aborted)return;
    const render={prep:()=>chunk.preparation(work,id,list.menus,events),
      materials:()=>chunk.handout(work,id,events),
      teaching:()=>chunk.teaching(work,id,events),
      history:()=>chunk.history(work,id,events)}[kind];
    if(render)await render();else await chunk.records(work,scope,id);
  }catch(error){
    if(!scope.aborted)work.textContent=error.message;
  }
}

async function external(kind){
  const signal=fresh();
  try{
    if(kind==='pantry'){
      const {pantry}=await import('./pantry.js');
      if(!signal.aborted)await pantry(host,signal);
    }else{
      const {records}=await import('./records.js');
      if(!signal.aborted)await records(host,signal);
    }
  }catch(error){
    if(!signal.aborted)host.textContent=error.message;
  }
}

function submit(signal,id,kind,operation,input){
  if(busy||pending||signal.aborted)return false;
  if(offlineLoad()){inform('离线暂存中，请先同步核销。',true);return false;}
  pending={id,kind,operation,input,signal,key:crypto.randomUUID()};
  return settle(pending);
}

// 网络错误保留原操作号重发，服务端幂等不重复扣减。
async function settle(job){
  if(busy)return false;
  busy=true;
  inform(job.sync?'正在同步…':'正在办理…');
  try{
    const response=job.sync
      ?await syncUp(job.id,'sync',job.key,job.input)
      :await act(job.id,job.operation,job.key,job.input);
    pending=null;
    await overview();
    if(!job.signal.aborted){
      if(job.sync)await open(job.id,'materials');
      else await open(job.id,job.operation==='finish'?'record':job.kind);
    }
    if(job.sync){
      const c=(response.confirmed??[]).length,d=(response.discrepancies??[]).length;
      inform((response.reused?'已取回原核销结果。':'核销完成。')
        +(response.reused?'':('确认 '+c+' 批，'))+'差异 '+d+' 单。',d>0);
    }else inform(response.reused?'已取回原结果。':'办理完成。');
    return true;
  }catch(error){
    if(!job.sync&&error.status&&error.status<500)pending=null;
    if(pending||job.sync)lost(job);
    else if(error.name!=='AbortError'){
      inform(error.message,true);
      if(error.code==='stale_group')notice.append(' ',button('刷新工作版',async()=>{
        await overview();await open(job.id,job.kind);
      },{class:'alt'}));
    }
    return false;
  }finally{busy=false;}
}

document.getElementById('pantry').addEventListener('click',()=>external('pantry'));
document.getElementById('records').addEventListener('click',()=>external('records'));
overview().catch(error=>inform(error.message,true));
