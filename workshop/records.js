import {title} from '../ingredients/pantry.js';
import {lesson,recipe} from './menu.js';
import {demand} from './rules.js';
import {reasonText} from './discrepancies.js';

export function overview(record) {
  demand(record,'no_record','这个小组尚未结课',404);
  return {
    id:record.id,label:record.plan.label,count:record.plan.count,
    menu:recipe(record.plan.menu).title,at:record.at,revision:record.revision,
    ingredients:record.plan.rows.length,steps:Object.keys(record.done).length,
  };
}

export function detail(record) {
  const head = overview(record);
  return {...head,
    materials:record.plan.rows.map(row => ({
      ...row,lots:record.allocation.filter(item => item.food === row.food).map(({lot,issued}) => ({lot,issued})),
    })),
    discrepancies:(record.discrepancies ?? []).map(item => ({
      ...item,name:title(item.food),reasonText:reasonText(item.reason),
    })),
    completed:record.plan.steps.map(step => ({
      ...step,at:record.done[step.id],
      explanation:lesson(record.plan.menu,step.id).explanation,
    })),
  };
}

export function printable(record) {
  const summary = detail(record);
  const lines = [
    '中餐工坊 · 课后记录',summary.label,summary.menu+' · '+summary.count+' 人',
    '工作版 '+summary.revision,'签发 '+summary.at,'','备料明细',
  ];
  for (const row of summary.materials) {
    lines.push(row.name+' · '+row.grams+' g');
    for (const part of row.lots) lines.push('  '+part.lot+' · '+part.issued+' g');
  }
  const discrepancies = record.discrepancies ?? [];
  lines.push('','离线核销与差异清账');
  if (!discrepancies.length) lines.push('无领料差异。');
  for (const item of discrepancies) {
    lines.push(item.lot+' · '+title(item.food)+' · 暂存 '+item.staged+' g · 现行计划 '+(item.planned||0)+' g · '+reasonText(item.reason));
    if (item.status==='cleared') {
      const mode = item.resolution.mode === 'keep' ? '留用补锁' : '退回核认';
      lines.push('  清账 · '+mode+' · 入账 '+item.resolution.booked+' g · '+item.resolution.at);
    } else lines.push('  待复核');
  }
  lines.push('','演示记录');
  for (const step of summary.completed) lines.push(step.title+' · '+step.at,step.explanation);
  return lines.join('\n')+'\n';
}

export function actionLog(work) {
  return work.history.map(event => {
    if (event.kind === 'issue') {
      const row = work.allocation.find(item => item.lot===event.lot);
      return {...event,label:'领料 '+title(row.food)+' · '+row.grams+' g'};
    }
    if (event.kind === 'step') return {...event,label:'完成 '+lesson(work.plan.menu,event.step).title};
    if (event.kind === 'sync') {
      const count = event.confirmed.length;
      const diff = event.discrepancies.length;
      return {...event,label:'离线核销 · 确认 '+count+' 批 · 待复核差异 '+diff+' 单'};
    }
    if (event.kind === 'resolve') {
      const row = work.discrepancies?.find(item => item.id === event.id);
      const mode = event.mode === 'keep' ? '留用补锁' : '退回核认';
      return {...event,label:'差异清账 · '+title(event.food)+' · '+mode+' · 入账 '+event.booked+' g · '+reasonText(row?.reason)};
    }
    const labels = {plan:'调整准备稿',reserve:'锁定备料',cancel:'取消准备',finish:'签发课后记录'};
    return {...event,label:labels[event.kind]};
  });
}
