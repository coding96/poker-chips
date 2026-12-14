'use strict';
/** 端到端：真实启动服务器，用多个 socket.io 客户端模拟多台手机。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { server } = require('../server');

let url;
test.before(() => new Promise((r) => server.listen(0, () => ((url = `http://localhost:${server.address().port}`), r()))));
test.after(() => new Promise((r) => (server.closeAllConnections?.(), server.close(r))));

function client(token) {
  const sock = connect(url, { transports: ['websocket'], forceNew: true });
  const c = { sock, token, state: null, pid: null };
  sock.on('state', (s) => (c.state = s));
  c.emit = (ev, data) => new Promise((res) => sock.emit(ev, data || {}, res));
  c.waitState = (pred) =>
    new Promise((res) => {
      if (c.state && pred(c.state)) return res(c.state);
      const h = (s) => pred(s) && (sock.off('state', h), res(s));
      sock.on('state', h);
    });
  c.join = async (code) => {
    const r = await c.emit('join', { code, token });
    assert.ok(r.ok, r.error);
    c.pid = r.pid;
    return r;
  };
  c.seat = () => c.state.seats.findIndex((p) => p && p.id === c.pid);
  return c;
}
const settle = () => new Promise((r) => setTimeout(r, 60));

test('3 台手机：建房、入座、一手完整对局、同步、断线重连、撤销', async () => {
  const a = client('token-aaaaaaaa');
  const b = client('token-bbbbbbbb');
  const c = client('token-cccccccc');

  const created = await a.emit('create', { settings: { buyIn: 100, sb: 1, bb: 2 } });
  assert.ok(created.ok);
  const code = created.code;
  assert.match(code, /^\d{4}$/);

  for (const x of [a, b, c]) await x.join(code);
  assert.equal((await a.emit('sit', { seat: 0, name: '小明' })).ok, true);
  assert.equal((await b.emit('sit', { seat: 2, name: '小红' })).ok, true);
  const dup = await c.emit('sit', { seat: 2, name: '小刚' });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /已经有人/);
  assert.equal((await c.emit('sit', { seat: 4, name: '小刚' })).ok, true);
  await settle();

  // 所有客户端看到同样的座位
  for (const x of [a, b, c]) assert.deepEqual(x.state.seats.map((p) => p && p.name), ['小明', null, '小红', null, '小刚', null]);

  assert.equal((await b.emit('start')).ok, true);
  await settle();
  const h = a.state.hand;
  assert.equal(h.button, 0);
  assert.equal(h.toAct, 0, '3人局：BTN 翻牌前先行动');
  assert.equal(a.state.legal.seat, 0);

  // 不是自己的回合不能操作
  const early = await c.emit('action', { type: 'call' });
  assert.equal(early.ok, false);
  assert.match(early.error, /还没轮到你/);

  assert.ok((await a.emit('action', { type: 'raise', amount: 6 })).ok);
  assert.ok((await b.emit('action', { type: 'call' })).ok);

  // 小刚（BB）断线重连：同一个 token 回到同一个座位
  c.sock.disconnect();
  await settle();
  assert.equal(a.state.seats[4].online, false, '其他人看到小刚离线');
  const c2 = client('token-cccccccc');
  await c2.join(code);
  await settle();
  assert.equal(c2.pid, c.pid);
  assert.equal(c2.seat(), 4);
  assert.equal(a.state.seats[4].online, true);
  assert.equal(c2.state.hand.toAct, 4);

  assert.ok((await c2.emit('action', { type: 'raise', amount: 20 })).ok);
  await settle();
  assert.equal(a.state.log.at(-1).text, '小刚 加注到 20');

  // 撤销：回到小刚加注之前
  assert.ok((await a.emit('undo')).ok);
  await settle();
  assert.equal(c2.state.hand.toAct, 4);
  assert.equal(c2.state.hand.currentBet, 6);
  assert.match(c2.state.log.at(-1).text, /撤销/);

  assert.ok((await c2.emit('action', { type: 'call' })).ok);
  await settle();
  // 翻牌前下注结束：所有手机都看到“请发翻牌”，下注被锁住，直到有人点 OK
  for (const x of [a, b, c2]) assert.deepEqual(x.state.hand.pending, { next: 'flop', deal: ['flop'] });
  const locked = await b.emit('action', { type: 'check' });
  assert.equal(locked.ok, false);
  assert.match(locked.error, /请先确认发牌/);
  assert.ok((await c2.emit('confirm')).ok);
  await settle();
  assert.equal(a.state.hand.pending, null);
  assert.equal(a.state.hand.street, 'flop');
  assert.equal(a.state.hand.toAct, 2, '翻牌后从 BTN 左手边（SB）开始');

  // 中途有人坐下：下一手才加入
  const d = client('token-dddddddd');
  await d.join(code);
  assert.ok((await d.emit('sit', { seat: 5, name: '阿伟' })).ok);
  await settle();
  assert.equal(a.state.hand.ps[5], null);

  // 翻牌：小红下注，其余弃牌
  assert.ok((await b.emit('action', { type: 'bet', amount: 10 })).ok);
  assert.ok((await c2.emit('action', { type: 'fold' })).ok);
  assert.ok((await a.emit('action', { type: 'fold' })).ok);
  await settle();
  for (const x of [a, b, c2, d]) {
    assert.equal(x.state.hand.street, 'done');
    assert.deepEqual(x.state.seats.map((p) => p && p.stack), [94, null, 112, null, 94, 100]);
  }

  // 撤销能回到阿伟坐下之后（阿伟不会被踢掉）
  assert.ok((await d.emit('undo')).ok);
  await settle();
  assert.equal(a.state.hand.street, 'flop');
  assert.equal(a.state.seats[5].name, '阿伟');
  assert.ok((await a.emit('action', { type: 'fold' })).ok);
  await settle();
  assert.equal(a.state.hand.street, 'done');

  // 下一手：4 人，阿伟加入，BTN 顺时针移到小红
  assert.ok((await d.emit('start')).ok);
  await settle();
  assert.equal(a.state.hand.button, 2);
  assert.deepEqual(a.state.hand.order, [2, 4, 5, 0]);
  assert.deepEqual(a.state.hand.positions, { 2: ['BTN'], 4: ['SB'], 5: ['BB'], 0: ['UTG'] });

  // 本手进行中不能离座
  const lv = await a.emit('leave');
  assert.equal(lv.ok, false);

  // 加入不存在的房间
  const bad = client('token-eeeeeeee');
  const r = await bad.emit('join', { code: '0000', token: bad.token });
  assert.equal(r.ok, false);

  for (const x of [a, b, c2, d, bad]) x.sock.disconnect();
});

test('全下 + 边池 + 摊牌平分（经由服务器）', async () => {
  const xs = ['p1aaaaaaaa', 'p2aaaaaaaa', 'p3aaaaaaaa'].map(client);
  const { code } = await xs[0].emit('create', { settings: { buyIn: 100, sb: 5, bb: 10 } });
  for (const [i, x] of xs.entries()) {
    await x.join(code);
    assert.ok((await x.emit('sit', { seat: i, name: `玩家${i + 1}` })).ok);
  }
  await xs[0].emit('start');
  await settle();
  // BTN0 SB1 BB2，BTN 全下 100，SB 全下 100，BB 跟
  assert.ok((await xs[0].emit('action', { type: 'allin' })).ok);
  assert.ok((await xs[1].emit('action', { type: 'allin' })).ok);
  assert.ok((await xs[2].emit('action', { type: 'call' })).ok);
  await settle();
  assert.deepEqual(xs[2].state.hand.pending, { next: 'showdown', deal: ['flop', 'turn', 'river'] });
  assert.ok((await xs[0].emit('confirm')).ok);
  await settle();
  const s = xs[2].state;
  assert.equal(s.hand.street, 'showdown');
  assert.deepEqual(s.hand.pots, [{ amount: 300, eligible: [0, 1, 2] }]);
  const bad = await xs[1].emit('showdown', { winners: [[]] });
  assert.equal(bad.ok, false);
  assert.ok((await xs[1].emit('showdown', { winners: [[0, 2]] })).ok);
  await settle();
  assert.deepEqual(
    xs[0].state.seats.slice(0, 3).map((p) => p.stack),
    [150, 0, 150],
  );
  // 输光的人补码
  assert.ok((await xs[1].emit('rebuy', { seat: 1 })).ok);
  await settle();
  assert.equal(xs[0].state.seats[1].stack, 100);
  assert.equal(xs[0].state.seats[1].totalBuyIn, 200);
  assert.equal(xs[0].state.seats[1].rebuys, 1);
  for (const x of xs) x.sock.disconnect();
});


test('暂时离席、把离线的人设为暂离、新人接手座位', async () => {
  const [a, b, c] = ['awayaaaaaa', 'awaybbbbbb', 'awaycccccc'].map(client);
  const { code } = await a.emit('create', { settings: { buyIn: 100 } });
  for (const [i, x] of [a, b, c].entries()) {
    await x.join(code);
    assert.ok((await x.emit('sit', { seat: i, name: `玩家${i + 1}` })).ok);
  }
  // 在线的人不能被别人设为暂离
  const r1 = await a.emit('away', { seat: 1, away: true });
  assert.equal(r1.ok, false);
  assert.match(r1.error, /还在线/);
  // 自己暂离
  assert.ok((await b.emit('away', { away: true })).ok);
  await settle();
  assert.equal(a.state.seats[1].away, true);
  // c 离线后，a 可以把 c 设为暂离
  c.sock.disconnect();
  await settle();
  assert.ok((await a.emit('away', { seat: 2, away: true })).ok);
  await settle();
  assert.equal(a.state.seats[2].away, true);
  // 只剩 1 人在座，不能开始
  assert.equal((await a.emit('start')).ok, false);

  // 新人 d 接手 b 的座位（继承筹码），新人 e 接手 c 的座位（拿新筹码）
  const d = client('awaydddddd');
  const e = client('awayeeeeee');
  await d.join(code);
  await e.join(code);
  assert.ok((await d.emit('takeover', { seat: 1, mode: 'inherit', name: '阿德' })).ok);
  assert.ok((await e.emit('takeover', { seat: 2, mode: 'fresh', name: '阿怡' })).ok);
  await settle();
  assert.equal(a.state.seats[1].name, '阿德');
  assert.equal(a.state.seats[1].stack, 100);
  assert.equal(a.state.seats[2].name, '阿怡');
  assert.equal(a.state.seats[1].totalBuyIn, 100);
  assert.deepEqual(a.state.departed.map((x) => x.name), ['玩家3'], '继承座位不产生离场记录');
  // b 原来的 token 已经不在座位上了
  await settle();
  assert.equal(b.seat(), -1);
  assert.equal(d.seat(), 1);
  assert.ok((await a.emit('start')).ok);
  await settle();
  assert.deepEqual(a.state.hand.order, [0, 1, 2]);
  for (const x of [a, b, d, e]) x.sock.disconnect();
});


test('新开一桌：入座时填筹码和带入，修改自己的数字，非零和时 balance ≠ 0', async () => {
  const [a, b] = ['chipaaaaaa', 'chipbbbbbb'].map(client);
  const { code } = await a.emit('create', { settings: { buyIn: 200 } });
  await a.join(code);
  await b.join(code);
  assert.ok((await a.emit('sit', { seat: 0, name: '小明', stack: '350', totalBuyIn: '200' })).ok);
  await settle();
  assert.equal(b.state.seats[0].stack, 350);
  assert.equal(b.state.balance, 150, '只有一人入座：+150，不是零和');
  assert.ok((await b.emit('sit', { seat: 3, name: '小红', stack: 50, totalBuyIn: 200 })).ok);
  await settle();
  assert.equal(a.state.balance, 0, '两人都填完：+150 −150 = 0');
  // 改自己的
  assert.ok((await b.emit('adjust', { stack: 60, totalBuyIn: 200 })).ok);
  await settle();
  assert.equal(a.state.seats[3].stack, 60);
  assert.equal(a.state.balance, 10);
  // 撤销修改
  assert.ok((await a.emit('undo')).ok);
  await settle();
  assert.equal(a.state.seats[3].stack, 50);
  assert.equal(a.state.balance, 0);
  // 打牌中 balance 为 null
  assert.ok((await a.emit('start')).ok);
  await settle();
  assert.equal(a.state.balance, null);
  for (const x of [a, b]) x.sock.disconnect();
});
