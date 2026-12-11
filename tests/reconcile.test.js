import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {counter} from '../counter/book.js';
import {fixture,operator,reject,conservation} from './helpers.js';

// 构造“离线前锁定、前厅改稿、管料员按旧稿暂存”的场景。
function staleReserve(model,id,count,menu='folds',label='离线组') {
  const action=operator(model,id);
  action.plan(count,menu,id);
  action.action('reserve');
  const snapshot=model.group(id).allocation.map(item=>({...item}));
  action.action('cancel');
  action.plan(Math.max(1,count-1),menu,id);
  action.action('reserve');
  return snapshot;
}

test('offline sync ignores stale revision and splits matching lots from discrepancies',t=>{
  const model=fixture(t);
  const action=operator(model,'morning');
  action.action('reserve');
  // 前厅在另一台终端改稿：3 人 -> 2 人并重新锁定
  action.action('cancel');
  action.plan(2);
  action.action('reserve');
  const work=model.group('morning');
  // 管料员手里是旧 3 人稿的克数
  const batches=[
    {lot:'F-A',food:'flour',grams:240},
    {lot:'W-A',food:'water',grams:135},
    {lot:'G-A',food:'greens',grams:120},
    {lot:'O-A',food:'oil',grams:15},
  ];
  const result=model.submit('morning','sync','offline-sync-0001',{revision:1,batches});
  assert.equal(result.state,'reserved');
  assert.deepEqual(result.confirmed,[]);
  assert.equal(result.discrepancies.length,4);
  assert.deepEqual(result.discrepancies.map(item=>[item.reason,item.staged,item.planned,item.delta]),
    [['grams',240,160,80],['grams',135,90,45],['grams',120,80,40],['grams',15,10,5]]);
  assert.equal(model.group('morning').revision,work.revision+1);
  // 库存没有被盲目扣减
  assert.deepEqual(model.supply().find(row=>row.id==='flour').free,820);
  conservation(model);
});

test('matching staged batches confirm as issued and move the group into teaching',t=>{
  const model=fixture(t);
  const action=operator(model,'morning');
  action.action('reserve');
  const result=model.submit('morning','sync','offline-sync-0002',{revision:1,batches:[
    {lot:'F-A',food:'flour',grams:240},{lot:'W-A',food:'water',grams:135},
  ]});
  assert.deepEqual(result.confirmed.map(item=>item.lot),['F-A','W-A']);
  assert.deepEqual(result.discrepancies,[]);
  assert.equal(model.group('morning').state,'teaching');
  const materials=model.materials('morning');
  assert.equal(materials.rows[0].issued,240);
  assert.equal(materials.rows[0].ready,true);
  assert.equal(materials.discrepancies.length,0);
  conservation(model);
});

test('replaying the same x-operation returns the identical reconciliation without double deduction',t=>{
  const model=fixture(t);
  const action=operator(model,'morning');
  action.action('reserve');
  const body={revision:1,batches:[
    {lot:'F-A',food:'flour',grams:240},{lot:'W-A',food:'water',grams:135},
    {lot:'G-A',food:'greens',grams:120},{lot:'O-A',food:'oil',grams:15},
  ]};
  const first=model.submit('morning','sync','offline-sync-0003',body);
  const before=model.group('morning');
  const supplyBefore=model.supply();
  const again=model.submit('morning','sync','offline-sync-0003',body);
  assert.equal(again.reused,true);
  assert.deepEqual(again,{...first,reused:true});
  assert.deepEqual(model.group('morning'),before);
  assert.deepEqual(model.supply(),supplyBefore);
  // 同号不同内容拒绝
  reject('different_request',()=>model.submit('morning','sync','offline-sync-0003',
    {revision:1,batches:[{lot:'F-A',food:'flour',grams:240}]}));
  conservation(model);
});

test('lot released and relocked elsewhere becomes a lot discrepancy, unneeded food becomes unneeded',t=>{
  const model=fixture(t);
  const morning=operator(model,'morning');
  morning.action('reserve'); // F-A 240, W-A 135, G-A 120, O-A 15
  const staged=model.group('morning').allocation.map(item=>({
    lot:item.lot,food:item.food,grams:item.grams,
  }));
  morning.action('cancel');
  // family 先锁，占满 G-A（300 g），与改菜单后的 morning 争抢青菜批次
  const family=operator(model,'family');
  family.plan(8);
  family.action('reserve'); // G-A 300 g 全归 family，morning 只能改配 G-B
  // morning 改菜单为 cold 并锁定（tofu/greens/vinegar/ginger）
  morning.action('plan',{menu:'cold',count:3,label:'晨间体验组'});
  morning.action('reserve');
  const result=model.submit('morning','sync','offline-sync-0004',{revision:morning.group().revision-2,batches:staged});
  const byLot=Object.fromEntries(result.discrepancies.map(item=>[item.lot,item]));
  // flour、water、oil 已不在 cold 菜单中
  for (const lot of ['F-A','W-A','O-A']) assert.equal(byLot[lot].reason,'unneeded');
  assert.equal(byLot['O-A'].wanted,0);
  // greens 仍在新菜单：G-A 余量被 family 占去，morning 改配 G-B
  assert.equal(byLot['G-A'].reason,'lot');
  assert.equal(byLot['G-A'].wanted,150);
  assert.equal(result.confirmed.length,0);
  conservation(model);
});

test('open discrepancies block steps, finish, further issues, plan edits and cancellation',t=>{
  const model=fixture(t);
  const action=operator(model,'morning');
  action.action('reserve');
  // 前厅改稿后重锁，管料员按旧稿暂存；其中 O-A 与新稿一致可直接确认
  action.action('cancel');
  action.plan(2);
  action.action('reserve');
  const batches=[
    {lot:'F-A',food:'flour',grams:240},{lot:'W-A',food:'water',grams:135},
    {lot:'G-A',food:'greens',grams:120},{lot:'O-A',food:'oil',grams:10},
  ];
  model.submit('morning','sync','offline-sync-0005',{revision:1,batches});
  assert.equal(model.group('morning').state,'teaching');
  const stages=model.stages('morning');
  assert.equal(stages.steps[0].allowed,false);
  assert.deepEqual(stages.steps[0].disputed,['flour','water']);
  assert.equal(stages.summary.discrepancies.length,3);
  const revision=model.group('morning').revision;
  const lot=model.group('morning').allocation[0].lot;
  let seq=0;
  const blocked=(kind,input)=>reject('discrepancy_open',
    ()=>model.submit('morning',kind,'blocked-'+kind+'-'+(++seq),{revision,...input}));
  // 演示环节因食材涉差异而不允许（stage.allowed=false），step 被业务规则拦下
  reject('not_ready',()=>model.submit('morning','step','blocked-step-9',{revision,step:'mix'}));
  blocked('finish',{});
  blocked('issue',{lot});
  blocked('plan',{count:3,menu:'folds',label:'晨间体验组'});
  // 已进入受控演示状态后，预估入口本身按 inactive 拒绝
  reject('inactive',()=>model.forecast('morning',{menu:'folds',count:3,label:'晨间体验组'}));
  conservation(model);
});

test('return resolution books the planned grams; unneeded batch resolves to zero',t=>{
  const model=fixture(t);
  const snapshot=staleReserve(model,'morning',3);
  const sync=model.submit('morning','sync','offline-sync-0006',{revision:1,
    batches:snapshot.map(item=>({lot:item.lot,food:item.food,grams:item.grams}))});
  let remaining=sync.discrepancies.length;
  for (const item of sync.discrepancies) {
    const res=model.submit('morning','resolve','resolve-ret-'+item.id,{
      revision:model.group('morning').revision,discrepancyId:item.id,mode:'return',
    });
    assert.equal(res.openCount,--remaining);
  }
  const work=model.group('morning');
  assert.equal(work.state,'teaching');
  assert.ok(work.discrepancies.every(item=>item.status==='cleared'
    && item.resolution.mode==='return'));
  const flour=work.allocation.find(item=>item.food==='flour');
  assert.equal(flour.issued,160);
  const materials=model.materials('morning');
  assert.ok(materials.rows.every(row=>row.ready&&!row.disputed));
  assert.equal(model.stages('morning').steps[0].allowed,true);
  conservation(model);
});

test('keep resolution locks the positive delta when the lot can cover it',t=>{
  const model=fixture(t);
  const snapshot=staleReserve(model,'morning',3);
  const sync=model.submit('morning','sync','offline-sync-0007',{revision:1,
    batches:snapshot.map(item=>({lot:item.lot,food:item.food,grams:item.grams}))});
  const flour=sync.discrepancies.find(item=>item.food==='flour');
  const freeBefore=model.supply().find(row=>row.id==='flour').free;
  const res=model.submit('morning','resolve','resolve-keep-01',{
    revision:model.group('morning').revision,discrepancyId:flour.id,mode:'keep',
  });
  assert.equal(res.openCount,3);
  const row=model.group('morning').allocation.find(item=>item.lot===flour.lot);
  assert.deepEqual([row.grams,row.issued],[240,240]);
  // 补锁正差额 80 g
  assert.equal(model.supply().find(row=>row.id==='flour').free,freeBefore-80);
  const cleared=model.group('morning').discrepancies.find(item=>item.id===flour.id);
  assert.equal(cleared.resolution.mode,'keep');
  assert.equal(cleared.resolution.booked,240);
  conservation(model);
});

test('keep is refused with 409 when lot free balance cannot cover the delta',t=>{
  const model=fixture(t);
  // morning 先锁定含 F-A 的备料，随后释放；family 把 F-A（280 g）全部发掉
  const action=operator(model,'morning');
  action.plan(3);
  action.action('reserve');
  const held=model.group('morning').allocation.map(item=>({...item}));
  assert.ok(held.some(item=>item.lot==='F-A'));
  action.action('cancel');
  const family=operator(model,'family');
  family.plan(7);
  family.action('reserve');
  family.issueAll();
  assert.equal(model.stockDetail('flour').lots.find(lot=>lot.id==='F-A').free,0);
  // morning 重新锁定时面粉改配 F-B，管料员仍按旧稿暂存 F-A
  action.plan(2);
  action.action('reserve');
  assert.ok(!model.group('morning').allocation.some(item=>item.lot==='F-A'));
  const sync=model.submit('morning','sync','offline-sync-0008',{revision:1,
    batches:held.map(item=>({lot:item.lot,food:item.food,grams:item.grams}))});
  const flour=sync.discrepancies.find(item=>item.lot==='F-A');
  assert.equal(flour.reason,'lot');
  assert.equal(flour.delta,flour.staged);
  const before=model.group('morning');
  assert.throws(()=>model.submit('morning','resolve','resolve-keep-02',{
    revision:before.revision,discrepancyId:flour.id,mode:'keep',
  }),error=>{
    assert.equal(error.code,'shortage');
    assert.equal(error.status,409);
    assert.equal(error.facts.free,0);
    assert.equal(error.facts.extra,flour.staged);
    return true;
  });
  assert.deepEqual(model.group('morning'),before);
  // 余量不足时退回核认仍可行（现行计划无需该批次，实发归零）
  const res=model.submit('morning','resolve','resolve-ret-08',{
    revision:before.revision,discrepancyId:flour.id,mode:'return',
  });
  assert.equal(res.openCount,sync.discrepancies.length-1);
  conservation(model);
});

test('keep refuses food no longer on the current menu',t=>{
  const model=fixture(t);
  const morning=operator(model,'morning');
  morning.action('reserve');
  const staged=model.group('morning').allocation.map(item=>({...item}));
  morning.action('cancel');
  morning.action('plan',{menu:'cold',count:3,label:'晨间体验组'});
  morning.action('reserve');
  const sync=model.submit('morning','sync','offline-sync-0009',{revision:1,batches:staged});
  const oil=sync.discrepancies.find(item=>item.reason==='unneeded');
  reject('food_not_needed',()=>model.submit('morning','resolve','resolve-keep-03',{
    revision:model.group('morning').revision,discrepancyId:oil.id,mode:'keep',
  }));
  const res=model.submit('morning','resolve','resolve-ret-09',{
    revision:model.group('morning').revision,discrepancyId:oil.id,mode:'return',
  });
  assert.equal(res.openCount,sync.discrepancies.length-1);
  conservation(model);
});

test('after all discrepancies clear, demonstration and finish proceed and records retain results',t=>{
  const model=fixture(t);
  const snapshot=staleReserve(model,'morning',3);
  const sync=model.submit('morning','sync','offline-sync-0010',{revision:1,
    batches:snapshot.map(item=>({lot:item.lot,food:item.food,grams:item.grams}))});
  let n=0;
  for (const item of sync.discrepancies) {
    model.submit('morning','resolve','resolve-mix-'+item.id,{
      revision:model.group('morning').revision,discrepancyId:item.id,
      mode:item.food==='flour'?'keep':'return',
    });
    n++;
  }
  assert.equal(model.materials('morning').discrepancies.length,0);
  // 清账后用独立操作号完成演示与结课，避免与既有回执撞号
  for (const step of model.group('morning').plan.steps) {
    model.submit('morning','step','offline-step-'+step.id,{
      revision:model.group('morning').revision,step:step.id,
    });
  }
  const ending=model.submit('morning','finish','offline-finish-01',{
    revision:model.group('morning').revision,
  });
  assert.equal(ending.state,'finished');
  const record=model.record('morning');
  assert.equal(record.discrepancies.length,4);
  const flour=record.discrepancies.find(item=>item.food==='flour');
  assert.equal(flour.resolution.mode,'keep');
  const slip=model.printable('morning');
  assert.ok(slip.includes('离线核销与差异清账'));
  assert.ok(slip.includes('留用补锁'));
  assert.ok(slip.includes('退回核认'));
  const history=model.history('morning');
  assert.ok(history.some(event=>event.label.includes('离线核销')));
  assert.ok(history.filter(event=>event.kind==='resolve').length===4);
  conservation(model);
});

test('invalid sync payloads are rejected before any deduction',t=>{
  const model=fixture(t);
  operator(model,'morning').action('reserve');
  const before=model.group('morning');
  reject('bad_batch',()=>model.submit('morning','sync','offline-sync-0011',{revision:1,batches:[]}));
  reject('bad_batch',()=>model.submit('morning','sync','offline-sync-0012',{revision:1,
    batches:[{lot:'F-A',food:'flour',grams:0}]}));
  reject('bad_batch',()=>model.submit('morning','sync','offline-sync-0013',{revision:1,
    batches:[{lot:'F-A',food:'water',grams:10}]}));
  reject('bad_batch',()=>model.submit('morning','sync','offline-sync-0014',{revision:1,
    batches:[{lot:'F-A',food:'flour',grams:240},{lot:'F-A',food:'flour',grams:240}]}));
  reject('inactive',()=>model.submit('family','sync','offline-sync-0015',{revision:0,
    batches:[{lot:'T-A',food:'tofu',grams:210}]}));
  assert.deepEqual(model.group('morning'),before);
  reject('missing_discrepancy',()=>model.submit('morning','resolve','resolve-none-1',{
    revision:model.group('morning').revision,discrepancyId:'d9',mode:'return',
  }));
  reject('bad_mode',()=>model.submit('morning','resolve','resolve-bad-1',{
    revision:model.group('morning').revision,discrepancyId:'d1',mode:'discard',
  }));
  conservation(model);
});

test('reopened database keeps discrepancies, resolutions and idempotent receipts',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'workshop-offline-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const database=join(directory,'work.sqlite');
  const first=counter(database);
  const action=operator(first,'morning');
  action.action('reserve');
  action.action('cancel');
  action.plan(2);
  action.action('reserve');
  const staged=[
    {lot:'F-A',food:'flour',grams:240},{lot:'W-A',food:'water',grams:135},
    {lot:'G-A',food:'greens',grams:120},{lot:'O-A',food:'oil',grams:15},
  ];
  const sync=first.submit('morning','sync','persist-sync-001',{revision:1,batches:staged});
  first.submit('morning','resolve','persist-resolve-1',{
    revision:first.group('morning').revision,
    discrepancyId:sync.discrepancies[0].id,mode:'keep',
  });
  const work=first.group('morning');
  first.close();
  const second=counter(database);
  assert.deepEqual(second.group('morning').discrepancies,work.discrepancies);
  const replay=second.submit('morning','sync','persist-sync-001',{revision:1,batches:staged});
  assert.equal(replay.reused,true);
  assert.deepEqual(replay.discrepancies.map(item=>item.id),sync.discrepancies.map(item=>item.id));
  conservation(second);
  second.close();
});
