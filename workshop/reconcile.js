import {stock} from '../ingredients/pantry.js';
import {inventory} from '../ingredients/allocation.js';
import {demand} from './rules.js';
import {openDiscrepancies, discrepancyView, reasonText} from './discrepancies.js';

export {openDiscrepancies, reasonText};

function validate(batches) {
  demand(Array.isArray(batches) && batches.length >= 1 && batches.length <= 20,
    'bad_batch', '离线暂存批次不正确', 400);
  const lots = new Set();
  const stocks = new Map(stock.map(batch => [batch.id, batch]));
  for (const batch of batches) {
    demand(batch && typeof batch.lot === 'string' && typeof batch.food === 'string'
      && Number.isSafeInteger(batch.grams) && batch.grams > 0,
      'bad_batch', '离线暂存批次不正确', 400);
    const lot = stocks.get(batch.lot);
    demand(lot && lot.food === batch.food && batch.grams <= lot.grams,
      'bad_batch', '暂存批次与库存不一致', 400);
    demand(!lots.has(batch.lot), 'bad_batch', '同一批次不能重复暂存', 400);
    lots.add(batch.lot);
  }
}

// 返网批量核销：不按工作版号一刀切，逐批对照现行计划分类，绝不盲扣库存。
export function reconcile(work, batches, works, at) {
  demand(['reserved', 'teaching'].includes(work.state), 'inactive', '小组当前不能办理离线核销', 409);
  validate(batches);
  demand(openDiscrepancies(work).length === 0, 'discrepancy_open', '请先清账既有领料差异', 409);
  let allocation = work.allocation.slice();
  const discrepancies = work.discrepancies ? work.discrepancies.slice() : [];
  const confirmed = [];
  const opened = [];
  for (const batch of batches) {
    const row = allocation.find(item => item.lot === batch.lot);
    if (row && row.food === batch.food && row.issued === 0 && row.grams === batch.grams) {
      allocation = allocation.map(item =>
        item.lot === batch.lot ? {...item, issued: item.grams} : item);
      confirmed.push({lot: batch.lot, food: batch.food, grams: batch.grams});
      continue;
    }
    demand(!row || row.issued === 0, 'lot_issued', '该批次已经发料，不能再核销', 409);
    const wanted = work.plan.rows.find(item => item.food === batch.food)?.grams ?? 0;
    const planned = row ? row.grams : 0;
    const reason = !row ? (wanted ? 'lot' : 'unneeded') : 'grams';
    const discrepancy = {
      id: 'd' + (discrepancies.length + 1),
      lot: batch.lot, food: batch.food,
      staged: batch.grams, planned, wanted,
      delta: batch.grams - planned, reason,
      status: 'open', resolution: null,
    };
    discrepancies.push(discrepancy);
    opened.push(discrepancy);
  }
  const next = {
    ...work, allocation, discrepancies,
    state: confirmed.length ? 'teaching' : work.state,
    revision: work.revision + 1,
    history: [...work.history, {
      kind: 'sync', at,
      confirmed: confirmed.map(item => item.lot),
      discrepancies: opened.map(item => item.id),
    }],
  };
  return {work: next, result: {confirmed, discrepancies: opened.map(discrepancyView)}};
}

// 逐条清账：实物退回按现行计划入账；留用须补锁正差额且同批次余量足够。
export function resolveDiscrepancy(work, id, mode, works, at) {
  demand(['reserved', 'teaching'].includes(work.state), 'inactive', '小组当前不能办理差异清账', 409);
  demand(mode === 'return' || mode === 'keep', 'bad_mode', '清账方式不正确', 400);
  const discrepancies = (work.discrepancies ?? []).slice();
  const index = discrepancies.findIndex(item => item.id === id && item.status === 'open');
  demand(index >= 0, 'missing_discrepancy', '没有这条待复核差异', 404);
  const discrepancy = discrepancies[index];
  let allocation = work.allocation.slice();
  const row = allocation.find(item => item.lot === discrepancy.lot);
  demand(!row || row.issued === 0, 'lot_issued', '该批次已经发料，不能再清账', 409);
  let booked;
  if (mode === 'return') {
    booked = row ? row.grams : 0;
    if (row) {
      allocation = allocation.map(item =>
        item.lot === row.lot ? {...item, issued: item.grams} : item);
    }
  } else {
    const wanted = work.plan.rows.find(item => item.food === discrepancy.food);
    demand(wanted, 'food_not_needed', '现行菜单不需要该食材，不能留用补锁', 409);
    demand(discrepancy.staged >= discrepancy.planned, 'bad_batch', '暂存克数不足，不能按留用清账', 409);
    const lot = inventory(works).find(item => item.id === discrepancy.lot);
    const extra = discrepancy.staged - discrepancy.planned;
    demand(lot && lot.free >= extra, 'shortage', '同批次可用余量不足，不能补锁', 409,
      {free: lot?.free ?? 0, extra});
    if (row) {
      allocation = allocation.map(item => item.lot === row.lot
        ? {...item, grams: discrepancy.staged, issued: discrepancy.staged} : item);
    } else {
      allocation.push({
        food: discrepancy.food, lot: discrepancy.lot,
        grams: discrepancy.staged, issued: discrepancy.staged,
      });
    }
    booked = discrepancy.staged;
  }
  discrepancies[index] = {...discrepancy, status: 'cleared', resolution: {mode, booked, at}};
  return {
    work: {
      ...work, allocation, discrepancies,
      state: 'teaching',
      revision: work.revision + 1,
      history: [...work.history, {
        kind: 'resolve', at, id, mode, booked,
        lot: discrepancy.lot, food: discrepancy.food,
      }],
    },
    openCount: openDiscrepancies({discrepancies}).length,
  };
}
