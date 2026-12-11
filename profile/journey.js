import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// 完整领料核销流程：准备稿/竞争组/讲解 -> 离线多批暂存（零 /api/ 请求）
// -> 断网重发幂等 -> 返网批量核销 -> 差异清账 -> 演示结课 -> 流水库存核对。
export async function walk(page, logger, origin, model) {
  const select = selector => page.locator(selector);
  const click = selector => select(selector).click();
  const see = selector => select(selector).waitFor({state: 'visible'});
  async function text(selector, expected) {
    await page.waitForFunction(({selector, expected}) =>
      document.querySelector(selector)?.textContent.includes(expected), {selector, expected});
  }
  async function view(name, marker, phase) {
    if (phase) logger.boundary(phase);
    await click('[data-view="' + name + '"]');
    await see(marker);
  }
  async function operation(selector, revision, group='morning') {
    await click(selector);
    await text('#notice', '办理完成。');
    assert.equal(model.group(group).revision, revision);
  }
  await page.goto(origin);
  await see('[data-group="morning"]');
  await page.waitForLoadState('networkidle');
  const initial = await logger.metrics();

  logger.boundary('preparation');
  await click('[data-group="morning"]');
  await see('[data-prep="morning"]');
  await select('[name="count"]').fill('4');
  assert.equal(await select('[data-reserve]').isDisabled(), true);

  logger.boundary('forecast');
  await click('[data-forecast]');
  await see('[data-forecast-ready="true"]');
  assert.equal(model.group('morning').revision, 0);
  await operation('[data-save]', 1);
  await text('[data-prep-version]', '1');
  await operation('[data-reserve]', 2);
  await text('[data-prep-version]', '2');
  assert.deepEqual(model.group('morning').allocation.filter(item => item.food === 'flour').map(item => [item.lot, item.grams]),
    [['F-A', 280], ['F-B', 40]]);

  logger.boundary('competing-plan');
  await click('[data-group="family"]');
  await see('[data-prep="family"]');
  await select('[name="count"]').fill('10');
  await click('[data-forecast]');
  await see('[data-forecast-ready="false"]');
  await operation('[data-save]', 1, 'family');
  await text('[data-prep-version]', '1');
  assert.equal(await select('[data-reserve]').isDisabled(), true);

  await click('[data-group="morning"]');
  await see('[data-prep="morning"]');
  await view('teaching', '[data-teaching]', 'stages');
  assert.equal(await select('[data-step="mix"]').isDisabled(), true);
  await text('[data-step-status="mix"]', '待领取食材');
  logger.boundary('explanation');
  await click('[data-lesson="mix"]');
  await see('[data-explanation="mix"]');
  await page.getByRole('button', {name:'查看英文'}).click();
  await page.getByText('Compare the labelled quantities.').waitFor();
  await page.getByRole('button', {name:'收起讲解'}).click();

  // 储料间断网：前厅在另一台终端把人数改少并重新锁定，服务端工作版号变化
  logger.boundary('competing-replan');
  model.submit('morning','cancel','front-cancel-offline',{revision:2});
  model.submit('morning','plan','front-plan-offline',{
    revision:3,count:3,menu:'folds',label:'晨间体验组',
  });
  model.submit('morning','reserve','front-lock-offline',{revision:4});
  assert.equal(model.group('morning').revision,5);

  await view('materials', '[data-materials="morning"]', 'materials');
  logger.boundary('offline');
  await click('[data-offline-on]');
  await see('[data-offline-banner]');
  // 离线暂存窗口起点：此后到返网同步前 /api/ 请求数必须为 0
  const offlineMark = logger.mark();
  // G-A、O-A 按现行计划克数秤，可直接确认；其余按旧 4 人稿秤，形成差异
  const listed = [
    ['F-A',280],['W-A',180],['G-A',120],['O-A',15],
  ];
  for (const [lot,grams] of listed) {
    await select('[data-grams="' + lot + '"]').fill(String(grams));
    await click('[data-stage="' + lot + '"]');
    await see('[data-staged="' + lot + '"]');
  }
  // 现行计划已改配，旧领料单上的 F-B、W-B 走手工登记
  for (const [food,lot,grams] of [['flour','F-B',40],['water','W-B',25]]) {
    await select('[data-manual-food]').selectOption(food);
    await select('[data-manual-lot]').fill(lot);
    await select('[data-manual-grams]').fill(String(grams));
    await click('[data-manual-add]');
    await see('[data-staged="' + lot + '"]');
  }
  // 在准备稿、演示、流水之间切换，暂存不丢且不发请求
  for (const name of ['prep','teaching','history','materials']) {
    await click('[data-view="' + name + '"]');
    await page.waitForTimeout(120);
  }
  await see('[data-offline-list]');
  const offlineCalls = logger.since(offlineMark).filter(row => row.path.startsWith('/api/'));
  assert.deepEqual(offlineCalls, []);
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('prep-offline-v1')));
  assert.equal(kept.batches.length, 6);

  // 首次同步请求的响应在网络层丢失：客户端只保留待重发，不重复扣减
  const syncUrl = origin + '/api/group/morning/sync';
  let intercepted = 0;
  await page.route(syncUrl, async route => {
    if (intercepted++) return route.continue();
    const reply = await route.fetch();
    assert.equal(reply.status(), 201);
    await route.abort('failed');
  });
  logger.boundary('reconcile');
  await click('[data-sync]');
  await text('#notice', '回执暂未收到。');
  assert.equal(model.group('morning').revision, 6);
  // 同一操作号重发，幂等返回逐批核销结果
  await page.getByRole('button', {name:'重新确认'}).click();
  await see('[data-diff-list]');
  await page.unroute(syncUrl);
  assert.equal(model.group('morning').revision, 6);
  assert.equal(model.group('morning').history.filter(event => event.kind === 'sync').length, 1);
  // 首次实际确认 2 批（G-A、O-A 与现行计划一致），其余 4 批进差异单
  const syncEvent = model.group('morning').history.find(event => event.kind === 'sync');
  assert.deepEqual(syncEvent.confirmed.sort(), ['G-A','O-A']);
  assert.equal(syncEvent.discrepancies.length, 4);
  const notice = await select('#notice').textContent();
  assert.ok(notice.includes('差异 4 单'), notice);
  // 演示环节明确提示待复核差异并阻塞
  await view('teaching', '[data-teaching-diff]', 'stages-after-sync');
  assert.equal(await select('[data-finish]').isDisabled(), true);
  assert.equal(await select('[data-step="mix"]').isDisabled(), true);

  // 逐条清账：flour 两批留用补锁，其余实物退回按现行计划核认
  await view('materials', '[data-diff-list]');
  const ids = await page.locator('[data-diff-reason]').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-diff-reason')));
  assert.equal(ids.length, 4);
  for (const id of ids) {
    const title = await page.locator('li:has([data-diff-reason="' + id + '"]) h3').textContent();
    const keep = title.includes('面粉');
    await click(keep ? '[data-diff-keep="' + id + '"]' : '[data-diff-return="' + id + '"]');
    await page.waitForFunction(id => !document.querySelector('[data-diff-return="' + id + '"]')
      && !document.querySelector('[data-diff-keep="' + id + '"]'), id);
  }
  await page.waitForFunction(() => !document.querySelector('[data-diff-list]'));
  assert.equal(model.materials('morning').discrepancies.length, 0);
  assert.equal(model.group('morning').state, 'teaching');

  // 差异清账后演示与结课恢复
  await view('teaching', '[data-teaching="morning"]', 'stages-cleared');
  await operation('[data-step="mix"]', 11);
  await operation('[data-step="fold"]', 12);
  await operation('[data-step="tell"]', 13);
  logger.boundary('record');
  await operation('[data-finish]', 14);
  await see('[data-record="morning"]');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', {name:'下载课后记录'}).click(),
  ]);
  const slip = await readFile(await download.path(), 'utf8');
  assert.ok(slip.includes('F-A') && slip.includes('280 g'));
  assert.ok(slip.includes('离线核销与差异清账'));
  assert.ok(slip.includes('留用补锁'));
  assert.ok(slip.includes('退回核认'));

  await view('history', '[data-history="morning"]', 'history');
  await page.getByText('离线核销 · 确认 2 批 · 待复核差异 4 单').waitFor();
  logger.boundary('pantry');
  await click('#pantry');
  await see('[data-pantry]');
  logger.boundary('stock-detail');
  await click('[data-food-detail="flour"]');
  await see('[data-food="flour"]');
  const flour = model.supply().find(row => row.id === 'flour');
  assert.deepEqual([flour.held, flour.issued, flour.free], [0, 320, 660]);

  logger.boundary('records-index');
  await click('#records');
  await click('[data-record-link="morning"]');
  await see('[data-record="morning"]');
  await page.waitForLoadState('networkidle');
  const end = await logger.metrics();
  return {
    requests: logger.rows(),
    initial,
    end,
    result: {
      group: model.group('morning'),
      record: model.record('morning'),
      slip,
      supply: model.supply(),
      competitor: model.group('family'),
      history: model.history('morning'),
    },
  };
}
