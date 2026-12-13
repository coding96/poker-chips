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
const act = (s, seat, type, amount) => E.act(s, seat, { type, amount });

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
