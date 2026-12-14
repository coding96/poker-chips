'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine');

/** 建一张桌子：players = { seat: stack } */
function table(players, settings = { sb: 1, bb: 2, buyIn: 200 }) {
  let s = E.createTable(settings);
  for (const [seat, stack] of Object.entries(players)) {
    s = E.sit(s, Number(seat), { id: `p${seat}`, name: `P${seat}` });
    s.seats[seat].stack = stack;
    s.seats[seat].totalBuyIn = stack;
  }
  return s;
}
const stacks = (s) => s.seats.map((p) => (p ? p.stack : null));
const potTotal = (s) => s.hand.order.reduce((a, x) => a + s.hand.ps[x].total, 0);
/** 下注并自动点掉“发牌确认”（专门测试确认流程的用例直接调用 E.act） */
const act = (s, seat, type, amount) => {
  let n = E.act(s, seat, { type, amount });
  while (n.hand.pending) n = E.confirmStreet(n);
  return n;
};

test('6人局：位置标签、翻牌前加注 + 再加注（3-bet）+ 最小再加注', () => {
  let s = table({ 0: 200, 1: 200, 2: 200, 3: 200, 4: 200, 5: 200 });
  s = E.startHand(s);
  const h = s.hand;
  assert.equal(h.button, 0);
  assert.deepEqual(h.positions, { 0: ['BTN'], 1: ['SB'], 2: ['BB'], 3: ['UTG'], 4: ['HJ'], 5: ['CO'] });
  assert.equal(s.seats[1].stack, 199);
  assert.equal(s.seats[2].stack, 198);
  assert.equal(h.toAct, 3, '翻牌前从 BB 左手边（UTG）开始');

  // 最小加注到 4
  assert.throws(() => act(s, 3, 'raise', 3), /最少加注到 4/);
  s = act(s, 3, 'raise', 6); // UTG 加注到 6（增量 4）
  assert.equal(s.hand.minRaise, 4);
  s = act(s, 4, 'fold');
  assert.equal(E.legalActions(s, 5).minRaiseTo, 10);
  assert.throws(() => act(s, 5, 'raise', 9), /最少加注到 10/);
  s = act(s, 5, 'raise', 18); // CO 3-bet 到 18（增量 12）
  s = act(s, 0, 'fold');
  s = act(s, 1, 'fold');
  s = act(s, 2, 'fold');
  assert.equal(s.hand.toAct, 3);
  assert.equal(E.legalActions(s, 3).minRaiseTo, 30, '4-bet 至少到 18+12=30');
  assert.throws(() => act(s, 3, 'raise', 25), /最少加注到 30/);
  s = act(s, 3, 'raise', 40); // 4-bet 到 40
  assert.equal(E.legalActions(s, 5).minRaiseTo, 62);
  s = act(s, 5, 'call');
  assert.equal(s.hand.street, 'flop');
  assert.equal(potTotal(s), 1 + 2 + 40 + 40);
  assert.equal(s.hand.toAct, 3, '翻牌后从 BTN 左手边第一个未弃牌的人开始（SB/BB 已弃牌）');
  assert.equal(s.hand.currentBet, 0);
  assert.ok(s.log.some((l) => l.text === 'P3 加注到 40'));

  // 翻牌：下注 10，最少加注到 20
  s = act(s, 3, 'bet', 10);
  assert.throws(() => act(s, 5, 'raise', 19), /最少加注到 20/);
  s = act(s, 5, 'raise', 20);
  s = act(s, 3, 'call');
  assert.equal(s.hand.street, 'turn');
  s = act(s, 3, 'check');
  s = act(s, 5, 'check');
  assert.equal(s.hand.street, 'river');
  s = act(s, 3, 'check');
  s = act(s, 5, 'bet', 50);
  s = act(s, 3, 'fold');
  assert.equal(s.hand.street, 'done');
  // P5 的 50 无人跟注被退回，赢得 1+2+60+60 = 123
  assert.equal(s.seats[5].stack, 200 - 60 + 123);
  assert.equal(s.seats[3].stack, 140);
  assert.equal(stacks(s).reduce((a, b) => a + b, 0), 1200);
});

test('翻牌前大家平跟，BB 仍有加注/过牌的选择权', () => {
  let s = table({ 0: 100, 1: 100, 2: 100 });
  s = E.startHand(s); // BTN0 SB1 BB2
  assert.equal(s.hand.toAct, 0);
  s = act(s, 0, 'call');
  s = act(s, 1, 'call');
  assert.equal(s.hand.toAct, 2, 'BB 有选择权');
  const legal = E.legalActions(s, 2);
  assert.equal(legal.canCheck, true);
  assert.equal(legal.canRaise, true);
  s = act(s, 2, 'raise', 6);
  assert.equal(s.hand.street, 'preflop');
  assert.equal(s.hand.toAct, 0);
});

test('多人全下产生主池 + 两个边池，按投入自动拆分', () => {
  let s = table({ 0: 50, 1: 100, 2: 200, 3: 300 });
  s = E.startHand(s); // BTN0 SB1 BB2 UTG3
  s = act(s, 3, 'allin'); // 300
  s = act(s, 0, 'allin'); // 50
  s = act(s, 1, 'allin'); // 100
  s = act(s, 2, 'allin'); // 200（跟注不足额全下）
  assert.equal(s.hand.street, 'showdown', '所有人全下后直接摊牌');
  // P3 投入 300，第二多是 200，超出的 100 退回
  assert.equal(s.seats[3].stack, 100);
  assert.deepEqual(
    s.hand.pots.map((p) => [p.amount, p.eligible]),
    [
      [200, [0, 1, 2, 3]], // 主池 50×4
      [150, [1, 2, 3]], // 边池1 50×3
      [200, [2, 3]], // 边池2 100×2
    ],
  );
  assert.throws(() => E.settleShowdown(s, [[0], [0], [2]]), /没有资格/);
  assert.throws(() => E.settleShowdown(s, [[0], [], [2]]), /请选择/);
  // 短码赢主池，P1 赢边池1，P3 赢边池2
  s = E.settleShowdown(s, [[0], [1], [3]]);
  assert.equal(s.hand.street, 'done');
  assert.deepEqual(stacks(s).slice(0, 4), [200, 150, 0, 300]);
  assert.equal(stacks(s).slice(0, 4).reduce((a, b) => a + b), 650);
});

test('弃牌者的钱留在池里；短码全下后其他人继续在边池下注', () => {
  let s = table({ 0: 30, 1: 200, 2: 200, 3: 200 });
  s = E.startHand(s); // BTN0 SB1 BB2 UTG3
  s = act(s, 3, 'raise', 10);
  s = act(s, 0, 'allin'); // 30
  s = act(s, 1, 'fold'); // 留下 1
  s = act(s, 2, 'call'); // 30
  s = act(s, 3, 'call'); // 30
  assert.equal(s.hand.street, 'flop');
  assert.equal(s.hand.toAct, 2, 'BTN 全下，SB 弃牌，从 BB 开始');
  s = act(s, 2, 'bet', 50);
  s = act(s, 3, 'call');
  s = act(s, 2, 'check');
  s = act(s, 3, 'check');
  s = act(s, 2, 'check');
  s = act(s, 3, 'check');
  assert.equal(s.hand.street, 'showdown');
  assert.deepEqual(
    s.hand.pots.map((p) => [p.amount, p.eligible]),
    [
      [91, [0, 2, 3]], // 30×3 + SB 的 1
      [100, [2, 3]],
    ],
  );
  s = E.settleShowdown(s, [[0], [3]]);
  assert.deepEqual(stacks(s).slice(0, 4), [91, 199, 120, 220]);
});

test('2人单挑：BTN 就是 SB，翻牌前 BTN 先行动，翻牌后 BB 先行动', () => {
  let s = table({ 1: 100, 4: 100 });
  s = E.startHand(s);
  assert.equal(s.hand.button, 1);
  assert.deepEqual(s.hand.positions, { 1: ['BTN', 'SB'], 4: ['BB'] });
  assert.equal(s.hand.sbSeat, 1);
  assert.equal(s.hand.bbSeat, 4);
  assert.equal(s.seats[1].stack, 99);
  assert.equal(s.seats[4].stack, 98);
  assert.equal(s.hand.toAct, 1, '翻牌前 BTN(SB) 先行动');
  s = act(s, 1, 'call');
  assert.equal(s.hand.toAct, 4, 'BB 有选择权');
  s = act(s, 4, 'check');
  assert.equal(s.hand.street, 'flop');
  assert.equal(s.hand.toAct, 4, '翻牌后 BB 先行动');
  s = act(s, 4, 'bet', 4);
  s = act(s, 1, 'fold');
  assert.equal(s.hand.street, 'done');
  assert.deepEqual([s.seats[1].stack, s.seats[4].stack], [98, 102]);

  // 下一手 BTN 移到 4，4 是 SB
  s = E.startHand(s);
  assert.equal(s.hand.button, 4);
  assert.equal(s.hand.sbSeat, 4);
  assert.equal(s.hand.bbSeat, 1);
  assert.equal(s.hand.toAct, 4);
});

test('平分底池：余数给 BTN 左手边最近的赢家', () => {
  let s = table({ 0: 100, 1: 100, 2: 100 });
  s = E.startHand(s); // BTN0 SB1 BB2
  s = act(s, 0, 'call');
  s = act(s, 1, 'fold'); // 留下 1，底池 5
  s = act(s, 2, 'check');
  for (const street of ['flop', 'turn', 'river']) {
    assert.equal(s.hand.street, street);
    assert.equal(s.hand.toAct, 2);
    s = act(s, 2, 'check');
    s = act(s, 0, 'check');
  }
  assert.equal(s.hand.street, 'showdown');
  assert.deepEqual(s.hand.pots, [{ amount: 5, eligible: [0, 2] }]);
  s = E.settleShowdown(s, [[0, 2]]);
  // 5 平分：每人 2，余 1 给 BTN 左手边最近的赢家（座位2；座位1 已弃牌）
  assert.equal(s.seats[2].stack, 98 + 3);
  assert.equal(s.seats[0].stack, 98 + 2);
  assert.equal(s.seats[1].stack, 99);
  assert.ok(s.log.at(-1).text.includes('平分底池 5'));
});

test('三人平分边池 + 主池单独一人赢', () => {
  let s = table({ 0: 10, 1: 100, 2: 100, 3: 100 });
  s = E.startHand(s);
  s = act(s, 3, 'call');
  s = act(s, 0, 'allin'); // 10
  s = act(s, 1, 'call');
  s = act(s, 2, 'call');
  s = act(s, 3, 'call');
  assert.equal(s.hand.street, 'flop');
  s = act(s, 1, 'bet', 11);
  s = act(s, 2, 'call');
  s = act(s, 3, 'call');
  for (let i = 0; i < 2; i++) {
    s = act(s, 1, 'check');
    s = act(s, 2, 'check');
    s = act(s, 3, 'check');
  }
  assert.deepEqual(s.hand.pots, [
    { amount: 40, eligible: [0, 1, 2, 3] },
    { amount: 33, eligible: [1, 2, 3] },
  ]);
  s = E.settleShowdown(s, [[0], [1, 2, 3]]);
  assert.deepEqual(stacks(s).slice(0, 4), [40, 90, 90, 90]);
});

test('不足额全下不重新开放加注；累计够一次完整加注才重新开放', () => {
  let s = table({ 0: 15, 1: 200, 2: 200, 3: 200 });
  s = E.startHand(s); // BTN0 SB1 BB2 UTG3
  s = act(s, 3, 'raise', 10); // 增量 8
  s = act(s, 0, 'allin'); // 到 15，增量 5 < 8，不足额
  assert.equal(s.hand.currentBet, 15);
  assert.equal(s.hand.minRaise, 8);
  s = act(s, 1, 'fold');
  // BB 还没行动过，可以加注，最少到 15+8=23
  assert.equal(E.legalActions(s, 2).canRaise, true);
  assert.equal(E.legalActions(s, 2).minRaiseTo, 23);
  s = act(s, 2, 'call');
  // UTG 已经行动过，面对不足额全下只能跟注或弃牌
  const legal = E.legalActions(s, 3);
  assert.equal(legal.canRaise, false);
  assert.equal(legal.toCall, 5);
  assert.throws(() => act(s, 3, 'raise', 40), /只能跟注或弃牌/);
  assert.throws(() => act(s, 3, 'allin'), /只能跟注或弃牌/);
  s = act(s, 3, 'call');
  assert.equal(s.hand.street, 'flop');
});

test('全部弃牌：最后一人赢走底池，超额下注退回', () => {
  let s = table({ 0: 100, 1: 100, 2: 100 });
  s = E.startHand(s);
  s = act(s, 0, 'raise', 8);
  s = act(s, 1, 'fold');
  s = act(s, 2, 'fold');
  assert.equal(s.hand.street, 'done');
  assert.deepEqual(stacks(s).slice(0, 3), [103, 99, 98]);
  assert.deepEqual(s.hand.result, [{ seat: 0, amount: 5 }]);
});

test('非法操作：没轮到、不能过牌、筹码不够', () => {
  let s = table({ 0: 100, 1: 100, 2: 100 });
  s = E.startHand(s);
  assert.throws(() => act(s, 1, 'fold'), /还没轮到你/);
  assert.throws(() => act(s, 0, 'check'), /不能过牌/);
  assert.throws(() => act(s, 0, 'raise', 101), /筹码不够/);
  assert.throws(() => act(s, 0, 'raise', 3.5), /整数/);
  // 加注金额等于全部筹码 = 全下
  s = act(s, 0, 'raise', 100);
  assert.equal(s.hand.ps[0].allIn, true);
});

test('位置标签随人数调整', () => {
  assert.deepEqual(E.computePositions([2, 5, 0]), { 2: ['BTN'], 5: ['SB'], 0: ['BB'] });
  assert.deepEqual(E.computePositions([0, 1, 2, 3]), { 0: ['BTN'], 1: ['SB'], 2: ['BB'], 3: ['UTG'] });
  assert.deepEqual(E.computePositions([0, 1, 2, 3, 4]), {
    0: ['BTN'], 1: ['SB'], 2: ['BB'], 3: ['UTG'], 4: ['CO'],
  });
});

test('BTN 跳过输光的人；中途坐下的人从下一手开始', () => {
  let s = table({ 0: 100, 2: 100, 4: 0 });
  s = E.startHand(s);
  assert.deepEqual(s.hand.order, [0, 2], '输光的人不发牌');
  s = E.sit(s, 3, { id: 'new', name: '新人' });
  assert.equal(s.hand.ps[3], null, '中途坐下不参与本手');
  assert.throws(() => E.leave(s, 0), /两手之间/);
  s = act(s, 0, 'fold');
  assert.equal(s.hand.street, 'done');
  assert.throws(() => E.sit(s, 3, { id: 'x', name: 'x' }), /已经有人/);
  assert.throws(() => E.sit(s, 5, { id: 'new', name: 'x' }), /别的座位/);
  s = E.rebuy(s, 4);
  assert.equal(s.seats[4].stack, 200);
  s = E.startHand(s);
  assert.equal(s.hand.button, 2, 'BTN 顺时针移一位');
  assert.deepEqual(s.hand.order, [2, 3, 4, 0]);
  assert.equal(s.hand.toAct, 0, 'UTG = BB(4) 左手边');
  s = E.updateSettings(E.leave(E.act(E.act(E.act(s, 0, { type: 'fold' }), 2, { type: 'fold' }), 3, { type: 'fold' }), 0), {
    sb: 5,
    bb: 10,
  });
  assert.equal(s.seats[0], null);
  assert.equal(s.settings.bb, 10);
});

test('大盲不够时全下，翻牌前所有人全下直接摊牌', () => {
  let s = table({ 0: 100, 1: 100, 2: 1 });
  s = E.startHand(s); // BB2 只有 1
  assert.equal(s.hand.ps[2].allIn, true);
  s = act(s, 0, 'call'); // 跟 2
  s = act(s, 1, 'call');
  assert.equal(s.hand.street, 'flop', 'BB 全下，其余两人继续');
  s = act(s, 1, 'check');
  s = act(s, 0, 'check');
  s = act(s, 1, 'check');
  s = act(s, 0, 'check');
  s = act(s, 1, 'check');
  s = act(s, 0, 'check');
  assert.deepEqual(s.hand.pots, [
    { amount: 3, eligible: [0, 1, 2] },
    { amount: 2, eligible: [0, 1] },
  ]);
  s = E.settleShowdown(s, [[2], [0]]);
  assert.deepEqual(stacks(s).slice(0, 3), [100, 98, 3]);
});

test('纯函数：不修改传入的状态', () => {
  const s0 = E.startHand(table({ 0: 100, 1: 100 }));
  const snap = JSON.stringify(s0);
  E.act(s0, s0.hand.toAct, { type: 'raise', amount: 10 });
  assert.equal(JSON.stringify(s0), snap);
});

test('两个不足额全下累计达到一次完整加注，重新开放加注', () => {
  let s = table({ 0: 15, 1: 20, 2: 200, 3: 200 });
  s = E.startHand(s); // BTN0 SB1 BB2 UTG3
  s = act(s, 3, 'raise', 10); // 增量 8
  s = act(s, 0, 'allin'); // 15（+5）
  s = act(s, 1, 'allin'); // 20（+5），累计比 UTG 上次多 10 ≥ 8
  s = act(s, 2, 'fold');
  const legal = E.legalActions(s, 3);
  assert.equal(legal.canRaise, true);
  assert.equal(legal.minRaiseTo, 28);
  s = act(s, 3, 'call');
  assert.equal(s.hand.street, 'showdown');
});


test('每轮下注结束都暂停，确认后才进入下一街；河牌后确认才摊牌', () => {
  let s = table({ 0: 100, 1: 100, 2: 100 });
  s = E.startHand(s);
  s = E.act(s, 0, { type: 'call' });
  s = E.act(s, 1, { type: 'call' });
  s = E.act(s, 2, { type: 'check' });
  assert.equal(s.hand.street, 'preflop', '确认之前仍停在翻牌前');
  assert.deepEqual(s.hand.pending, { next: 'flop', deal: ['flop'] });
  assert.equal(s.hand.toAct, null);
  assert.equal(E.legalActions(s, 1), null);
  assert.throws(() => E.act(s, 1, { type: 'check' }), /请先确认发牌/);
  assert.throws(() => E.startHand(s), /还没打完/);
  assert.match(s.log.at(-1).text, /翻牌前下注结束，请发翻牌/);

  s = E.confirmStreet(s, 'P2');
  assert.equal(s.hand.street, 'flop');
  assert.equal(s.hand.pending, null);
  assert.equal(s.hand.toAct, 1);
  assert.ok(s.log.some((l) => l.text === 'P2 点了确认'));
  assert.throws(() => E.confirmStreet(s), /不需要确认/);

  for (const [street, next] of [['flop', 'turn'], ['turn', 'river']]) {
    for (const seat of [1, 2, 0]) s = E.act(s, seat, { type: 'check' });
    assert.equal(s.hand.street, street);
    assert.deepEqual(s.hand.pending, { next, deal: [next] });
    assert.match(s.log.at(-1).text, new RegExp(`${E.STREET_NAMES[street]}圈下注结束，请发${E.STREET_NAMES[next]}`));
    s = E.confirmStreet(s);
    assert.equal(s.hand.street, next);
  }
  for (const seat of [1, 2, 0]) s = E.act(s, seat, { type: 'check' });
  assert.equal(s.hand.street, 'river');
  assert.deepEqual(s.hand.pending, { next: 'showdown', deal: [] });
  assert.match(s.log.at(-1).text, /河牌圈下注结束，请亮牌/);
  s = E.confirmStreet(s);
  assert.equal(s.hand.street, 'showdown');
  assert.equal(s.hand.pots[0].amount, 6);
});

test('翻牌前全下：一次确认，提示发完翻牌、转牌、河牌', () => {
  let s = table({ 0: 50, 1: 100 });
  s = E.startHand(s);
  s = E.act(s, 0, { type: 'allin' });
  s = E.act(s, 1, { type: 'call' });
  assert.deepEqual(s.hand.pending, { next: 'showdown', deal: ['flop', 'turn', 'river'] });
  assert.match(s.log.at(-1).text, /请发完翻牌、转牌、河牌后亮牌/);
  s = E.confirmStreet(s);
  assert.equal(s.hand.street, 'showdown');
  assert.equal(s.seats[1].stack, 50, '超额部分已退回');
});

test('有人弃牌只剩一人时直接结束，不需要确认', () => {
  let s = table({ 0: 100, 1: 100 });
  s = E.startHand(s);
  s = E.act(s, 0, { type: 'fold' });
  assert.equal(s.hand.street, 'done');
  assert.equal(s.hand.pending, null);
});

test('暂时离席：保留座位和筹码，不发牌；可以回来', () => {
  let s = table({ 0: 100, 1: 100, 2: 150 });
  s = E.setAway(s, 2, true);
  assert.equal(s.seats[2].away, true);
  assert.equal(s.seats[2].stack, 150);
  assert.throws(() => E.setAway(s, 2, true), /已经是暂离/);
  s = E.startHand(s);
  assert.deepEqual(s.hand.order, [0, 1], '暂离的人不发牌');
  // 本手进行中，在手里的人不能暂离；弃牌后可以
  assert.throws(() => E.setAway(s, 0, true), /弃牌或打完/);
  s = E.setAway(s, 2, false);
  assert.equal(s.seats[2].away, false);
  assert.ok(s.log.at(-1).text.includes('下一手加入'));
  s = E.act(s, 0, { type: 'fold' });
  s = E.startHand(s);
  assert.deepEqual(s.hand.order, [1, 2, 0], '回来后下一手发牌');

  // 只剩一个不在暂离的人时不能开始
  let t2 = table({ 0: 100, 1: 100 });
  t2 = E.setAway(t2, 1, true);
  assert.throws(() => E.startHand(t2), /至少需要 2 位/);
});

test('接手暂离的座位：继承 = 整个座位改名；拿新筹码 = 原玩家结算离场', () => {
  let s = table({ 0: 100, 1: 100, 2: 100 });
  s.seats[2].stack = 260; // P2 赢了 160
  assert.throws(() => E.takeOver(s, 2, { id: 'n1', name: '新人' }, 'inherit'), /不是暂离/);
  s = E.setAway(s, 2, true);
  assert.throws(() => E.takeOver(s, 2, { id: 'p0', name: 'x' }, 'inherit'), /别的座位/);
  assert.throws(() => E.takeOver(s, 2, { id: 'n1', name: '新人' }, 'zzz'), /请选择/);

  s.seats[2].rebuys = 1;
  const inherited = E.takeOver(s, 2, { id: 'n1', name: '新人' }, 'inherit');
  // 筹码、累计带入、补码次数都原样保留，只换名字和身份；不产生离场记录
  assert.deepEqual(inherited.seats[2], { id: 'n1', name: '新人', stack: 260, totalBuyIn: 100, rebuys: 1, away: false });
  assert.deepEqual(inherited.departed, []);
  assert.match(inherited.log.at(-1).text, /新人 接手 P2 的座位和 260 筹码/);

  const fresh = E.takeOver(s, 2, { id: 'n1', name: '新人' }, 'fresh');
  assert.equal(fresh.seats[2].stack, 200);
  assert.equal(fresh.seats[2].totalBuyIn, 200);
  assert.deepEqual(fresh.departed, [{ name: 'P2', stack: 260, totalBuyIn: 100, net: 160 }]);

  // 本手进行中也可以接手（暂离的人不在手里），从下一手开始
  let live = E.startHand(s);
  live = E.takeOver(live, 2, { id: 'n1', name: '新人' }, 'fresh');
  assert.equal(live.hand.ps[2], null);
  assert.ok(live.log.at(-1).text.includes('下一手加入'));

  // 筹码为 0 也可以继承（接着补码，带入记录连续）
  let busted = table({ 0: 100, 1: 0 });
  busted = E.setAway(busted, 1, true);
  busted = E.takeOver(busted, 1, { id: 'n2', name: 'x' }, 'inherit');
  assert.equal(busted.seats[1].stack, 0);
  assert.equal(busted.seats[1].totalBuyIn, 0);
});

test('补码次数记录；离座会留下结算记录', () => {
  let s = table({ 0: 0, 1: 100 });
  assert.equal(s.seats[0].rebuys, 0);
  s = E.rebuy(s, 0);
  s = E.rebuy(s, 0);
  assert.equal(s.seats[0].rebuys, 2);
  assert.equal(s.seats[0].totalBuyIn, 400);
  assert.match(s.log.at(-1).text, /第 2 次/);
  s = E.leave(s, 0);
  assert.deepEqual(s.departed, [{ name: 'P0', stack: 400, totalBuyIn: 400, net: 0 }]);
});

test('入座时可以填自己的筹码和带入（接着之前的牌局）', () => {
  let s = E.createTable({ buyIn: 200 });
  s = E.sit(s, 0, { id: 'a', name: '小明' }, { stack: 350, totalBuyIn: 200 });
  assert.deepEqual(s.seats[0], { id: 'a', name: '小明', stack: 350, totalBuyIn: 200, rebuys: 0, away: false });
  assert.match(s.log.at(-1).text, /小明 坐下，筹码 350，带入 200（赢 150）/);
  // 不填就用默认带入
  s = E.sit(s, 1, { id: 'b', name: '小红' }, { stack: '', totalBuyIn: '' });
  assert.equal(s.seats[1].stack, 200);
  assert.equal(s.seats[1].totalBuyIn, 200);
  assert.match(s.log.at(-1).text, /小红 坐下，带入 200$/);
  assert.throws(() => E.sit(s, 2, { id: 'c', name: 'x' }, { stack: -1 }), /筹码必须/);
  assert.throws(() => E.sit(s, 2, { id: 'c', name: 'x' }, { stack: 1.5 }), /筹码必须/);
  assert.throws(() => E.sit(s, 2, { id: 'c', name: 'x' }, { totalBuyIn: 'abc' }), /带入必须/);
});

test('修改自己的筹码 / 带入；打牌中（未弃牌）不能改', () => {
  let s = table({ 0: 100, 1: 100 });
  s = E.adjustChips(s, 0, { stack: 120, totalBuyIn: 150 });
  assert.equal(s.seats[0].stack, 120);
  assert.equal(s.seats[0].totalBuyIn, 150);
  assert.match(s.log.at(-1).text, /P0 修改了自己的筹码 100 → 120，带入 100 → 150/);
  assert.throws(() => E.adjustChips(s, 0, { stack: 120, totalBuyIn: 150 }), /没有变化/);
  s = E.adjustChips(s, 0, { totalBuyIn: 120 });
  assert.equal(s.seats[0].stack, 120, '只改带入时筹码不变');
  s = E.startHand(s);
  const actor = s.hand.toAct;
  assert.throws(() => E.adjustChips(s, actor, { stack: 1 }), /这一手还没打完/);
  s = E.act(s, actor, { type: 'fold' });
  s = E.adjustChips(s, actor, { stack: 500 });
  assert.equal(s.seats[actor].stack, 500);
});

test('零和检查：所有人（含已离场）的盈亏合计；打牌中不检查', () => {
  let s = table({ 0: 100, 1: 100, 2: 100 });
  assert.equal(E.netBalance(s), 0);
  s = E.startHand(s);
  assert.equal(E.netBalance(s), null, '打牌中筹码在底池里，不检查');
  s = E.act(s, s.hand.toAct, { type: 'raise', amount: 10 });
  s = E.act(s, s.hand.toAct, { type: 'fold' });
  s = E.act(s, s.hand.toAct, { type: 'fold' });
  assert.equal(E.netBalance(s), 0, '打完一手仍然是零和');
  s = E.leave(s, 1);
  assert.equal(E.netBalance(s), 0, '离场的人也算在内');
  s = E.adjustChips(s, 0, { stack: s.seats[0].stack + 50 });
  assert.equal(E.netBalance(s), 50);
  s = E.sit(s, 1, { id: 'n', name: '新人' }, { stack: 50, totalBuyIn: 100 });
  assert.equal(E.netBalance(s), 0, '有人输 50、有人赢 50，合计回到 0');
});

test('操作气泡文字和公共牌张数', () => {
  let s = table({ 0: 100, 1: 100, 2: 100 });
  s = E.startHand(s);
  assert.equal(s.hand.board, 0);
  assert.equal(s.hand.ps[1].last.text, '小盲 1');
  assert.equal(s.hand.ps[2].last.text, '大盲 2');
  s = E.act(s, 0, { type: 'raise', amount: 6 });
  assert.equal(s.hand.ps[0].last.text, '加注到 6');
  const id0 = s.hand.ps[0].last.id;
  s = E.act(s, 1, { type: 'call' });
  assert.equal(s.hand.ps[1].last.text, '跟注 6');
  assert.ok(s.hand.ps[1].last.id > id0, 'id 递增，前端据此判断是不是新操作');
  s = E.act(s, 2, { type: 'call' });
  assert.equal(s.hand.board, 0, '确认前还没发翻牌');
  s = E.confirmStreet(s);
  assert.equal(s.hand.board, 3);
  s = E.act(s, 1, { type: 'check' });
  assert.equal(s.hand.ps[1].last.text, '过牌');
  s = E.act(s, 2, { type: 'bet', amount: 10 });
  assert.equal(s.hand.ps[2].last.text, '下注 10');
  s = E.act(s, 0, { type: 'fold' });
  assert.equal(s.hand.ps[0].last.text, '弃牌');
  s = E.act(s, 1, { type: 'allin' });
  assert.equal(s.hand.ps[1].last.text, '全下 94');
  s = E.act(s, 2, { type: 'call' });
  assert.equal(s.hand.ps[2].last.text, '全下 94');
  assert.deepEqual(s.hand.pending.deal, ['turn', 'river']);
  s = E.confirmStreet(s);
  assert.equal(s.hand.board, 5, '全下后一次发完，板面 5 张');
});
