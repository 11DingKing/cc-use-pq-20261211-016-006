import {query} from './api.js';
import {summaryCard,blockers} from './stage-summary.js';
import {actions,button,el,h,p,panel} from './ui.js';
import {sessionFor} from './offline.js';

function why(step) {
  if (step.done) return '已完成';
  if (step.allowed) return '可以开始';
  if (step.disputed?.length) return '待复核领料差异';
  if (step.waitingFor.length && step.missing.length) return '待前置环节和领取食材';
  if (step.waitingFor.length) return '待前置环节';
  if (step.missing.length) return '待领取食材';
  return '小组尚未锁定备料';
}

function discrepancyBanner(data,session) {
  const items=data.summary.discrepancies ?? [];
  if (session) {
    return panel(p('离线暂存中：本机批次尚未核销，演示不会按暂存批次放行。',
      {class:'error','data-offline-block':true}));
  }
  if (!items.length) return null;
  return panel(h(3,'演示已暂停 · 待复核领料差异',{'data-teaching-diff':true}),
    p('共 '+items.length+' 单差异未清账，清账后相关环节才能继续。',{class:'error'}),
    el('ul',{class:'checklist'},...items.map(item=>el('li',{},
      item.name+' · '+item.lot+' · 暂存 '+item.staged+' g / 现行计划 '+(item.planned||0)+' g · '+item.reasonText))));
}

export async function teaching(host,id,events) {
  const data=await query('group/'+id+'/stages',{signal:events.signal});
  if (events.signal.aborted) return;
  const session=sessionFor(id);
  const detail=el('div',{'aria-live':'polite'});
  let scoped;
  async function inspect(step) {
    scoped?.abort();
    scoped=new AbortController();
    const signal=AbortSignal.any([events.signal,scoped.signal]);
    detail.textContent='正在读取讲解…';
    try {
      const {explanation}=await import('./explain.js');
      if (!signal.aborted) await explanation(detail,id,step,signal,()=>{
        scoped.abort();
        detail.replaceChildren();
      });
    } catch(error) {
      if (!signal.aborted) detail.textContent=error.message;
    }
  }
  const complete=data.steps.every(step=>step.done);
  const openDiff=(data.summary.discrepancies ?? []).length>0;
  const cardList=data.steps.map(step=>panel(h(3,step.title),
    p(why(step),{'data-step-status':step.id}),
    p('演示 '+step.minutes+' 分钟',{class:'note'}),
    ...blockers(data.summary,step.id),
    actions(button('查看讲解',()=>inspect(step.id),{class:'alt','data-lesson':step.id}),
      button('确认演示完成',()=>events.submit('step',{step:step.id,revision:data.revision}),
        {disabled:!step.allowed,'data-step':step.id}))));
  host.replaceChildren(h(2,'演示环节',{'data-teaching':id}),...(session?[]:[summaryCard(data.summary)]),
    discrepancyBanner(data,session),...cardList,detail,
    actions(button('签发课后记录',()=>events.submit('finish',{revision:data.revision}),
      {'data-finish':true,disabled:!complete||data.state==='finished'||openDiff||Boolean(session)})));
}
