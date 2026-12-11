import {query} from './api.js';
import {actions,button,el,grams,h,p,panel,states} from './ui.js';
import {enable,addBatch,removeBatch,abandon,sessionFor} from './offline.js';

const note=(t,a={})=>p(t,{class:'note',...a});
const foods=['flour','water','greens','tofu','oil','vinegar','ginger'];

function diffPanel(work,refresh) {
  const items=work.discrepancies ?? [];
  if(!items.length)return null;
  const resolve=(item,mode)=>()=>refresh('resolve',
    {discrepancyId:item.id,mode,revision:work.revision});
  const rows=items.map(item=>el('li',{},
    h(3,item.name+' · '+item.lot),
    p(item.reasonText,{class:'error','data-diff-reason':item.id}),
    p('暂存 '+grams(item.staged)+' · 计划 '+grams(item.planned)
      +(item.delta?(' · 差 '+(item.delta>0?'+':'')+item.delta):''),
      {'data-diff-grams':item.id}),
    actions(
      button('退回核认',resolve(item,'return'),{class:'alt','data-diff-return':item.id}),
      button('留用补锁',resolve(item,'keep'),{'data-diff-keep':item.id}))));
  return panel(h(3,'待复核差异',{'data-diff-list':true}),
    p(items.length+' 单未清账，已暂停。',{class:'error'}),
    el('ol',{class:'rows'},...rows));
}

function manualPanel(id,refresh) {
  const food=el('select',{'data-manual-food':true},...foods.map(v=>el('option',{value:v},v)));
  const lot=el('input',{required:true,placeholder:'批次号','data-manual-lot':true});
  const g=el('input',{type:'number',min:1,required:true,placeholder:'克数','data-manual-grams':true});  return panel(h(3,'计划外批次'),
    note('不在列表的批次在此登记。'),
    el('label',{},'食材',food),el('label',{},'批次号',lot),el('label',{},'实发克数',g),
    actions(button('登记',()=>{
      const v=Number(g.value);
      if(!lot.value.trim()||!Number.isSafeInteger(v)||v<=0){lot.reportValidity();return;}
      addBatch(id,{lot:lot.value.trim(),food:food.value,grams:v});
      lot.value='';g.value='';refresh();
    },{'data-manual-add':true})));
}

function stagedPanel(session,id,refresh) {
  const rows=session.batches.map(batch=>el('li',{},
    p(batch.lot+' · '+grams(batch.grams),{'data-staged':batch.lot}),
    actions(button('撤销',()=>{removeBatch(id,batch.lot);refresh();},{class:'alt'}))));
  return panel(h(3,'离线暂存',{'data-offline-list':true}),
    note('已暂存 '+session.batches.length+' 批 · 零请求。'),
    session.batches.length?el('ol',{class:'rows'},...rows):note('逐批登记实发。'),
    manualPanel(id,refresh),
    actions(
      button('同步核销',()=>refresh('sync',{revision:session.revision,batches:session.batches}),
        {'data-sync':true}),
      button('放弃',()=>{abandon(id);refresh();},{class:'alt','data-abandon':true})));
}

export async function handout(host,id,events) {
  const work=await query('group/'+id+'/materials',{signal:events.signal});
  if(events.signal.aborted)return;
  let session=sessionFor(id);
  const active=['reserved','teaching'].includes(work.state);
  const refresh=(operation=null,input=null)=>{
    if(operation==='sync')return events.offlineSync(id,session.syncKey,input);
    if(operation==='resolve')return events.submit('resolve',input);
    return events.rerender();
  };
  async function goOffline() {
    const paths=['group/'+id+'/preview','group/'+id+'/materials',
      'group/'+id+'/stages','group/'+id+'/history'];
    session=await enable(id,work.revision,async()=>Object.fromEntries(
      await Promise.all(paths.map(async path=>[path,await query(path)]))));
    render();
  }
  function stage(part) {
    const v=Number(part.input.value);
    if(!Number.isSafeInteger(v)||v<=0){part.input.reportValidity();return;}
    addBatch(id,{lot:part.lot,food:part.food,grams:v});
    render();
  }
  function batchRow(part) {
    const staged=session?.batches.some(item=>item.lot===part.lot);
    const input=el('input',{type:'number',min:1,max:part.grams,required:true,value:part.grams,
      'data-grams':part.lot,disabled:!session||Boolean(part.issued)});
    const controls=session
      ?[actions(input,button(staged?'已暂存 · 重登':'登记实发',()=>stage({...part,input}),
          {disabled:Boolean(part.issued),'data-stage':part.lot}))]
      :[actions(button('确认发料',()=>events.submit('issue',{lot:part.lot,revision:work.revision}),
          {'data-issue':part.lot,disabled:!active||Boolean(part.issued)}))];
    return el('li',{},p(part.lot+' · 应领 '+grams(part.grams)+' · '
      +(part.issued===part.grams?'已发料':staged?'已暂存':'待领取')),...controls);
  }
  function totals(row) {
    const filled=el('progress',{class:'progress',max:row.grams,value:row.issued,'aria-label':row.name});
    return [h(3,row.name+(row.disputed?' · 待复核':''),row.disputed?{'data-disputed-food':row.food}:{}),
      p('已领 '+grams(row.issued)+' / 需 '+grams(row.grams)),filled];
  }
  function render() {
    session=sessionFor(id);
    const banner=session
      ?panel(p('离线暂存 · 不发请求',{class:'error','data-offline-banner':true}),
          note('切换视图保留暂存；核销前不放行。'))
      :null;
    const switcher=!session&&active
      ?actions(button('开启离线暂存',goOffline,{'data-offline-on':true}))
      :null;
    const rows=work.rows.map(row=>panel(...totals(row),
      row.lots.length?el('ol',{class:'rows'},...row.lots.map(batchRow)):note('尚未分配批次。')));
    const diff=diffPanel(work,refresh);
    host.replaceChildren(h(2,'分组领料',{'data-materials':id}),
      p(states[work.state]+' · 工作版 '+work.revision),
      ...(banner?[banner]:[]),...(switcher?[switcher]:[]),
      ...(session?[stagedPanel(session,id,refresh)]:[]),...(diff?[diff]:[]),...rows);
  }
  render();
}
