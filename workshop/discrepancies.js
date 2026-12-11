import {title} from '../ingredients/pantry.js';

export function openDiscrepancies(work) {
  return (work.discrepancies ?? []).filter(item => item.status === 'open');
}

const reasons = {
  grams: '现行计划克数有出入',
  unneeded: '现行菜单已不需要该食材',
  lot: '批次已释放或改配给其他小组',
};
export function reasonText(reason) {
  return reasons[reason] ?? reason;
}

export function discrepancyView(item) {
  return {...item, name: title(item.food), reasonText: reasonText(item.reason)};
}
