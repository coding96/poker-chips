'use strict';
/**
 * 德州扑克筹码规则引擎（纯函数）。
 * 每个导出函数都接收一个桌面状态，返回一个新的状态，不修改传入的对象。
 * 非法操作会抛出 GameError（中文提示，可直接显示给用户）。
 *
 * 座位编号 0..5，编号增大 = 顺时针。“X 的左手边” = X 顺时针方向的下一个座位。
 */

const MAX_SEATS = 6;
const BET_STREETS = ['preflop', 'flop', 'turn', 'river'];
const STREET_NAMES = {
  preflop: '翻牌前',
  flop: '翻牌',
  turn: '转牌',
  river: '河牌',
  showdown: '摊牌',
  done: '本手结束',
};
const LOG_LIMIT = 60;

class GameError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GameError';
  }
}
const fail = (msg) => {
  throw new GameError(msg);
};
const clone = (x) => structuredClone(x);

/* ------------------------------------------------------------------ 设置 */

function toInt(v, label, min) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) fail(`${label}必须是不小于 ${min} 的整数`);
  if (n > 1e9) fail(`${label}太大了`);
  return n;
}

function normalizeSettings(s = {}) {
  const buyIn = toInt(s.buyIn ?? 200, '带入筹码', 1);
  const sb = toInt(s.sb ?? 1, '小盲', 1);
  const bb = toInt(s.bb ?? 2, '大盲', 1);
  if (sb > bb) fail('小盲不能大于大盲');
  if (buyIn < bb) fail('带入筹码不能小于大盲');
  return { buyIn, sb, bb };
}

function createTable(settings) {
  return {
    settings: normalizeSettings(settings),
    seats: Array(MAX_SEATS).fill(null),
    button: -1,
    handNo: 0,
    hand: null,
    log: [],
    logSeq: 0,
  };
}

/* ------------------------------------------------------------------ 工具 */

function addLog(state, text) {
  state.logSeq += 1;
  state.log.push({ id: state.logSeq, text });
  if (state.log.length > LOG_LIMIT) state.log.splice(0, state.log.length - LOG_LIMIT);
}

const isLive = (state) => !!state.hand && state.hand.street !== 'done';
const nameOf = (state, seat) => (state.seats[seat] ? state.seats[seat].name : `座位${seat + 1}`);
const inLiveHand = (state, seat) => isLive(state) && !!state.hand.ps[seat];

function checkSeat(seat) {
  const n = Number(seat);
  if (!Number.isInteger(n) || n < 0 || n >= MAX_SEATS) fail('座位号不正确');
  return n;
}

/** 从 from 往顺时针数的距离（1..6），用于“左手边最近的人”排序。 */
const distFrom = (from, seat) => ((seat - from - 1 + MAX_SEATS) % MAX_SEATS) + 1;

function potName(i, count) {
  if (count === 1) return '底池';
  return i === 0 ? '主池' : `边池${i}`;
}

/* ------------------------------------------------------------------ 位置 */

/** order：本手参与者，从 BTN 开始顺时针。返回 seat -> 位置标签数组。 */
function computePositions(order) {
  const n = order.length;
  const pos = {};
  if (n === 2) {
    pos[order[0]] = ['BTN', 'SB'];
    pos[order[1]] = ['BB'];
    return pos;
  }
  const rest = { 0: [], 1: ['UTG'], 2: ['UTG', 'CO'], 3: ['UTG', 'HJ', 'CO'] }[n - 3];
  pos[order[0]] = ['BTN'];
  pos[order[1]] = ['SB'];
  pos[order[2]] = ['BB'];
  rest.forEach((label, i) => {
    pos[order[3 + i]] = [label];
  });
  return pos;
}

/* ------------------------------------------------------------------ 座位 */

function sit(prev, seat, player) {
  const state = clone(prev);
  seat = checkSeat(seat);
  if (!player || !player.id) fail('缺少玩家信息');
  if (state.seats[seat]) fail('这个座位已经有人了');
  if (state.seats.some((p) => p && p.id === player.id)) fail('你已经坐在别的座位上了');
  const name = String(player.name ?? '').trim().slice(0, 12);
  if (!name) fail('请先输入名字');
  const { buyIn } = state.settings;
  state.seats[seat] = { id: player.id, name, stack: buyIn, totalBuyIn: buyIn };
  addLog(state, `${name} 坐下，带入 ${buyIn}${isLive(state) ? '（下一手加入）' : ''}`);
  return state;
}

function leave(prev, seat) {
  const state = clone(prev);
  seat = checkSeat(seat);
  const p = state.seats[seat];
  if (!p) fail('这个座位是空的');
  if (inLiveHand(state, seat)) fail('这一手还没打完，只能在两手之间离座');
  state.seats[seat] = null;
  const net = p.stack - p.totalBuyIn;
  addLog(state, `${p.name} 离座（剩余 ${p.stack}，${net >= 0 ? '赢' : '输'} ${Math.abs(net)}）`);
  return state;
}

function rebuy(prev, seat) {
  const state = clone(prev);
  seat = checkSeat(seat);
  const p = state.seats[seat];
  if (!p) fail('这个座位是空的');
  if (inLiveHand(state, seat) && !state.hand.ps[seat].folded) fail('这一手还没打完，打完再补码');
  const { buyIn } = state.settings;
  p.stack += buyIn;
  p.totalBuyIn += buyIn;
  addLog(state, `${p.name} 补码 +${buyIn}（累计带入 ${p.totalBuyIn}）`);
  return state;
}

function updateSettings(prev, settings) {
  const state = clone(prev);
  if (isLive(state)) fail('这一手还没打完，打完再改设置');
  state.settings = normalizeSettings({ ...state.settings, ...settings });
  const { sb, bb, buyIn } = state.settings;
  addLog(state, `设置已更新：盲注 ${sb}/${bb}，带入 ${buyIn}`);
  return state;
}

/* ------------------------------------------------------------------ 发牌开局 */

function startHand(prev) {
  const state = clone(prev);
  if (isLive(state)) fail('这一手还没打完');
  const eligible = [];
  for (let i = 0; i < MAX_SEATS; i++) {
    if (state.seats[i] && state.seats[i].stack > 0) eligible.push(i);
  }
  if (eligible.length < 2) fail('至少需要 2 位有筹码的玩家才能开始');

  // BTN 顺时针移到下一位有筹码的玩家
  let button = eligible[0];
  for (let k = 1; k <= MAX_SEATS; k++) {
    const s = (state.button + k + MAX_SEATS) % MAX_SEATS;
    if (eligible.includes(s)) {
      button = s;
      break;
    }
  }
  const bi = eligible.indexOf(button);
  const order = eligible.slice(bi).concat(eligible.slice(0, bi));
  const n = order.length;
  const sbSeat = n === 2 ? order[0] : order[1];
  const bbSeat = n === 2 ? order[1] : order[2];
  const { sb, bb } = state.settings;

  state.button = button;
  state.handNo += 1;
  const ps = Array(MAX_SEATS).fill(null);
  for (const s of order) {
    ps[s] = {
      id: state.seats[s].id,
      bet: 0, // 本街已下注
      total: 0, // 本手总投入
      folded: false,
      allIn: false,
      acted: false, // 本街是否已主动行动
      actedLevel: 0, // 上次行动时的 currentBet，用来判断能否再加注
    };
  }
  state.hand = {
    no: state.handNo,
    street: 'preflop',
    button,
    sbSeat,
    bbSeat,
    order,
    ps,
    currentBet: bb,
    minRaise: bb, // 最小加注增量 = 上一次完整加注的增量
    toAct: null,
    pots: null,
    result: null,
    positions: computePositions(order),
  };
  addLog(state, `—— 第 ${state.handNo} 手 · BTN ${nameOf(state, button)} ——`);
  postBlind(state, sbSeat, sb, '小盲');
  postBlind(state, bbSeat, bb, '大盲');

  const next = nextToAct(state.hand, bbSeat);
  if (next === null) endStreet(state);
  else state.hand.toAct = next;
  return state;
}

function put(state, seat, amount) {
  const p = state.hand.ps[seat];
  const pl = state.seats[seat];
  pl.stack -= amount;
  p.bet += amount;
  p.total += amount;
  if (pl.stack === 0) p.allIn = true;
}

function postBlind(state, seat, amount, label) {
  const amt = Math.min(amount, state.seats[seat].stack);
  put(state, seat, amt);
  addLog(state, `${nameOf(state, seat)} ${label} ${amt}${state.hand.ps[seat].allIn ? '（全下）' : ''}`);
}

/* ------------------------------------------------------------------ 下注 */

function needsToAct(hand, p) {
  return !p.folded && !p.allIn && (!p.acted || p.bet < hand.currentBet);
}

function nextToAct(hand, from) {
  for (let k = 1; k <= MAX_SEATS; k++) {
    const s = (from + k) % MAX_SEATS;
    const p = hand.ps[s];
    if (p && needsToAct(hand, p)) return s;
  }
  return null;
}

/**
 * 能否加注：还没行动过，或自己上次行动之后，下注额又被抬高了至少一次完整加注。
 * （不足额全下不会重新开放加注；多个不足额全下累计够一次完整加注则重新开放。）
 */
function canReopen(hand, p) {
  return !p.acted || hand.currentBet - p.actedLevel >= hand.minRaise;
}

/** 当前行动者可以做什么（给前端显示用）。 */
function legalActions(state, seat) {
  if (!isLive(state) || !BET_STREETS.includes(state.hand.street) || state.hand.toAct !== seat) return null;
  const hand = state.hand;
  const p = hand.ps[seat];
  const stack = state.seats[seat].stack;
  const toCall = Math.max(0, hand.currentBet - p.bet);
  return {
    seat,
    toCall,
    callAmount: Math.min(toCall, stack),
    canCheck: toCall === 0,
    canRaise: stack > toCall && canReopen(hand, p),
    minRaiseTo: hand.currentBet + hand.minRaise,
    maxRaiseTo: p.bet + stack,
    currentBet: hand.currentBet,
    isBet: hand.currentBet === 0,
  };
}

function act(prev, seat, action) {
  const state = clone(prev);
  const hand = state.hand;
  if (!isLive(state) || !BET_STREETS.includes(hand.street)) fail('现在不是下注阶段');
  if (hand.toAct !== seat) fail('还没轮到你');
  const p = hand.ps[seat];
  const pl = state.seats[seat];
  const name = pl.name;
  const toCall = hand.currentBet - p.bet;
  let type = action && action.type;

  if (type === 'bet') type = 'raise';
  if (type === 'raise') {
    const to = Number(action.amount);
    if (!Number.isInteger(to)) fail('金额必须是整数');
    const maxTo = p.bet + pl.stack;
    if (to > maxTo) fail(`筹码不够，最多只能到 ${maxTo}`);
    if (to === maxTo) type = 'allin';
  }

  switch (type) {
    case 'fold':
      p.folded = true;
      addLog(state, `${name} 弃牌`);
      break;

    case 'check':
      if (toCall > 0) fail(`需要跟注 ${toCall}，不能过牌`);
      addLog(state, `${name} 过牌`);
      break;

    case 'call': {
      if (toCall <= 0) fail('现在不需要跟注，可以过牌');
      put(state, seat, Math.min(toCall, pl.stack));
      addLog(state, p.allIn ? `${name} 全下跟注 ${p.bet}` : `${name} 跟注 ${p.bet}`);
      break;
    }

    case 'raise': {
      const to = Number(action.amount);
      const verb = hand.currentBet === 0 ? '下注' : '加注';
      if (to <= hand.currentBet) fail(`${verb}金额必须大于 ${hand.currentBet}`);
      if (!canReopen(hand, p)) fail('之前的全下不足一次完整加注，你只能跟注或弃牌');
      const minTo = hand.currentBet + hand.minRaise;
      if (to < minTo) fail(`最少${verb}到 ${minTo}`);
      hand.minRaise = to - hand.currentBet;
      hand.currentBet = to;
      put(state, seat, to - p.bet);
      addLog(state, verb === '下注' ? `${name} 下注 ${to}` : `${name} 加注到 ${to}`);
      break;
    }

    case 'allin': {
      if (pl.stack <= 0) fail('你已经没有筹码了');
      const to = p.bet + pl.stack;
      if (to <= hand.currentBet) {
        put(state, seat, pl.stack);
        addLog(state, `${name} 全下跟注 ${to}`);
      } else {
        if (!canReopen(hand, p)) fail('之前的全下不足一次完整加注，你只能跟注或弃牌');
        const inc = to - hand.currentBet;
        const full = inc >= hand.minRaise;
        if (full) hand.minRaise = inc;
        hand.currentBet = to;
        put(state, seat, pl.stack);
        addLog(state, `${name} 全下 ${to}${full ? '' : '（不足一次完整加注）'}`);
      }
      break;
    }

    default:
      fail('未知操作');
  }

  p.acted = true;
  p.actedLevel = hand.currentBet;
  advance(state, seat);
  return state;
}

function advance(state, seat) {
  const hand = state.hand;
  const live = hand.order.filter((s) => !hand.ps[s].folded);
  if (live.length === 1) {
    winUncontested(state, live[0]);
    return;
  }
  const next = nextToAct(hand, seat);
  if (next !== null) {
    hand.toAct = next;
    return;
  }
  endStreet(state);
}

function endStreet(state) {
  const hand = state.hand;
  for (const s of hand.order) {
    const p = hand.ps[s];
    p.bet = 0;
    p.acted = false;
    p.actedLevel = 0;
  }
  hand.currentBet = 0;
  hand.minRaise = state.settings.bb;
  hand.toAct = null;

  const canBet = hand.order.filter((s) => !hand.ps[s].folded && !hand.ps[s].allIn);
  if (hand.street === 'river' || canBet.length <= 1) {
    if (hand.street !== 'river') addLog(state, '没有人还能继续下注，直接摊牌');
    toShowdown(state);
    return;
  }
  hand.street = BET_STREETS[BET_STREETS.indexOf(hand.street) + 1];
  addLog(state, `—— ${STREET_NAMES[hand.street]} ——`);
  hand.toAct = nextToAct(hand, hand.button);
}

/* ------------------------------------------------------------------ 底池 */

/** 没人跟的超额部分退回给下注最多的人。返回退回的金额。 */
function refundUncalled(state) {
  const hand = state.hand;
  const sorted = hand.order.map((s) => ({ s, t: hand.ps[s].total })).sort((a, b) => b.t - a.t);
  const top = sorted[0];
  const second = sorted[1] ? sorted[1].t : 0;
  const excess = top.t - second;
  if (excess > 0) {
    hand.ps[top.s].total -= excess;
    state.seats[top.s].stack += excess;
    addLog(state, `退回 ${nameOf(state, top.s)} 无人跟注的 ${excess}`);
  }
  return excess;
}

/**
 * 按每人本手总投入拆分主池/边池。
 * 返回 [{ amount, eligible: [seat...] }]，第 0 个是主池。弃牌者的钱进池但没有资格赢。
 */
function computePots(hand) {
  const contrib = hand.order.map((s) => ({ s, t: hand.ps[s].total, live: !hand.ps[s].folded }));
  const levels = [...new Set(contrib.filter((c) => c.live && c.t > 0).map((c) => c.t))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const c of contrib) amount += Math.max(0, Math.min(c.t, level) - prev);
    const eligible = contrib.filter((c) => c.live && c.t >= level).map((c) => c.s);
    pots.push({ amount, eligible });
    prev = level;
  }
  const leftover = contrib.reduce((sum, c) => sum + Math.max(0, c.t - prev), 0);
  if (leftover > 0 && pots.length) pots[pots.length - 1].amount += leftover;
  return pots.filter((p) => p.amount > 0);
}

function finishHand(state, won) {
  const hand = state.hand;
  hand.street = 'done';
  hand.toAct = null;
  hand.result = Object.entries(won)
    .map(([seat, amount]) => ({ seat: Number(seat), amount }))
    .filter((r) => r.amount > 0);
}

function winUncontested(state, seat) {
  const hand = state.hand;
  refundUncalled(state);
  const total = hand.order.reduce((sum, s) => sum + hand.ps[s].total, 0);
  state.seats[seat].stack += total;
  for (const s of hand.order) hand.ps[s].bet = 0;
  addLog(state, `${nameOf(state, seat)} 赢得底池 ${total}（其他人都弃牌了）`);
  finishHand(state, { [seat]: total });
}

function toShowdown(state) {
  const hand = state.hand;
  hand.toAct = null;
  hand.street = 'showdown';
  refundUncalled(state);
  const pots = computePots(hand);
  const contested = [];
  const won = {};
  for (const pot of pots) {
    if (pot.eligible.length === 1) {
      // 只有一个人有资格的池（例如别人弃牌留下的钱），直接给他
      const s = pot.eligible[0];
      state.seats[s].stack += pot.amount;
      won[s] = (won[s] || 0) + pot.amount;
      addLog(state, `${nameOf(state, s)} 获得无人争夺的 ${pot.amount}`);
    } else {
      contested.push(pot);
    }
  }
  hand.pots = contested;
  hand.preWon = won;
  addLog(
    state,
    `—— 摊牌 —— ${contested.map((p, i) => `${potName(i, contested.length)} ${p.amount}`).join('，')}`,
  );
}

/**
 * 摊牌结算。winners[i] 是第 i 个池的赢家座位数组（多个 = 平分）。
 * 平分除不尽的余数给 BTN 左手边最近的赢家。
 */
function settleShowdown(prev, winners) {
  const state = clone(prev);
  const hand = state.hand;
  if (!hand || hand.street !== 'showdown') fail('现在不是摊牌阶段');
  if (!Array.isArray(winners) || winners.length !== hand.pots.length) fail('请为每个池选择赢家');
  const won = { ...(hand.preWon || {}) };
  const n = hand.pots.length;
  hand.pots.forEach((pot, i) => {
    const ws = [...new Set((winners[i] || []).map(Number))];
    if (!ws.length) fail(`请选择${potName(i, n)}的赢家`);
    for (const w of ws) if (!pot.eligible.includes(w)) fail(`${nameOf(state, w)} 没有资格赢${potName(i, n)}`);
    ws.sort((a, b) => distFrom(hand.button, a) - distFrom(hand.button, b));
    const share = Math.floor(pot.amount / ws.length);
    const rem = pot.amount - share * ws.length;
    ws.forEach((w, j) => {
      const amt = share + (j === 0 ? rem : 0);
      state.seats[w].stack += amt;
      won[w] = (won[w] || 0) + amt;
    });
    const names = ws.map((w) => nameOf(state, w)).join('、');
    addLog(
      state,
      ws.length > 1
        ? `${names} 平分${potName(i, n)} ${pot.amount}${rem ? `（余 ${rem} 给 ${nameOf(state, ws[0])}）` : ''}`
        : `${names} 赢得${potName(i, n)} ${pot.amount}`,
    );
  });
  finishHand(state, won);
  return state;
}

module.exports = {
  MAX_SEATS,
  STREET_NAMES,
  GameError,
  createTable,
  normalizeSettings,
  sit,
  leave,
  rebuy,
  updateSettings,
  startHand,
  act,
  legalActions,
  settleShowdown,
  computePots,
  computePositions,
  addLog,
  isLive,
};
