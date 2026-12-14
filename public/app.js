(() => {
  'use strict';

  const STREET = { preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌', showdown: '摊牌', done: '本手结束' };
  const CHIPS = [1, 5, 25, 100];
  // 显示槽位（百分比坐标）：0 = 正下方（自己），之后在屏幕上顺时针：左下、左上、正上、右上、右下
  const SLOTS = [[50, 87], [12, 67], [12, 30], [50, 10], [88, 30], [88, 67]];

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const sum = (a) => a.reduce((x, y) => x + y, 0);

  /* ------------------------------------------------------------ 本地身份 */
  const LS = { token: 'pc_token', name: 'pc_name', room: 'pc_room' };
  const randomId = () => {
    const a = new Uint8Array(16);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  };
  let token = localStorage.getItem(LS.token);
  if (!token) {
    token = randomId();
    localStorage.setItem(LS.token, token);
  }
  const getName = () => (localStorage.getItem(LS.name) || '').trim();
  const setName = (n) => localStorage.setItem(LS.name, n.trim().slice(0, 12));

  /* ------------------------------------------------------------ 状态 */
  let code = null; // 当前房间
  let pid = null; // 我在这个房间的公开 id
  let S = null; // 服务器下发的房间状态
  let put = 0; // “这次放入”的金额
  let turnKey = '';
  let sdKey = '';
  let sdSel = [];
  let busy = false;
  let wasMyTurn = false;

  /* ------------------------------------------------------------ 网络 */
  const socket = io();

  function emit(event, data) {
    return new Promise((resolve) => {
      socket.timeout(8000).emit(event, data || {}, (err, res) => {
        if (err) {
          toast('网络超时，请重试');
          resolve({ ok: false, timeout: true });
        } else {
          if (!res.ok) toast(res.error);
          resolve(res);
        }
      });
    });
  }

  socket.on('connect', () => {
    $('#conn').hidden = true;
    if (code) joinRoom(code);
  });
  socket.on('disconnect', () => {
    if (code) $('#conn').hidden = false;
  });
  socket.on('state', (s) => {
    if (s.code !== code) return;
    S = s;
    render();
  });

  /* ------------------------------------------------------------ 页面切换 */
  function codeFromUrl() {
    const m = location.pathname.match(/^\/r\/(\d{4})\/?$/);
    if (m) return m[1];
    const q = new URLSearchParams(location.search).get('room');
    return q && /^\d{4}$/.test(q) ? q : null;
  }

  function showLobby() {
    code = null;
    S = null;
    pid = null;
    $('#room').hidden = true;
    $('#lobby').hidden = false;
    $('#nameIn').value = getName();
    const last = localStorage.getItem(LS.room);
    $('#backBtn').hidden = !last;
    if (last) $('#backBtn').textContent = `回到房间 ${last}`;
    if (location.pathname !== '/') history.replaceState(null, '', '/');
  }

  function enterRoom(c) {
    code = c;
    S = null;
    $('#lobby').hidden = true;
    $('#room').hidden = false;
    $('#code').textContent = c;
    $('#board').innerHTML = '';
    $('#fx').innerHTML = '';
    prevS = null;
    lastActId = null;
    $('#panel').innerHTML = '<div class="big-msg">连接中…</div>';
    $('#log').innerHTML = '';
    if (location.pathname !== `/r/${c}`) history.replaceState(null, '', `/r/${c}`);
    if (socket.connected) joinRoom(c);
  }

  async function joinRoom(c) {
    const r = await emit('join', { code: c, token });
    if (c !== code) return;
    if (r.ok) {
      pid = r.pid;
      localStorage.setItem(LS.room, c);
      render(); // 状态可能比 pid 先到，拿到 pid 后重画一次

    } else if (!r.timeout) {
      if (localStorage.getItem(LS.room) === c) localStorage.removeItem(LS.room);
      showLobby();
    }
  }

  /* ------------------------------------------------------------ 首页 */
  function lobbyName() {
    const n = $('#nameIn').value.trim();
    if (n) setName(n);
    return n;
  }
  $('#nameIn').addEventListener('change', lobbyName);
  $('#backBtn').onclick = () => {
    lobbyName();
    enterRoom(localStorage.getItem(LS.room));
  };
  $('#codeIn').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
  });
  $('#codeIn').addEventListener('keydown', (e) => e.key === 'Enter' && $('#joinBtn').click());
  $('#joinBtn').onclick = () => {
    const c = $('#codeIn').value.trim();
    if (!/^\d{4}$/.test(c)) return toast('请输入 4 位房间码');
    lobbyName();
    enterRoom(c);
  };
  $('#createBtn').onclick = async () => {
    lobbyName();
    const settings = { buyIn: $('#cBuy').value, sb: $('#cSb').value, bb: $('#cBb').value };
    const r = await emit('create', { settings });
    if (r.ok) enterRoom(r.code);
  };

  /* ------------------------------------------------------------ 工具 */
  const mySeat = () => (S ? S.seats.findIndex((p) => p && p.id === pid) : -1);
  const isLive = () => S.hand && S.hand.street !== 'done';
  /** 本手里这个座位的数据（座位换了人就不算） */
  function hp(seat) {
    const h = S.hand;
    if (!h || !h.ps[seat] || !S.seats[seat] || h.ps[seat].id !== S.seats[seat].id) return null;
    return h.ps[seat];
  }
  const nameAt = (seat) => (S.seats[seat] ? S.seats[seat].name : `座位${seat + 1}`);
  const potName = (i, n) => (n === 1 ? '底池' : i === 0 ? '主池' : `边池${i}`);
  const potTotal = () => sum(S.hand.order.map((s) => S.hand.ps[s].total));

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  /* ------------------------------------------------------------ 渲染 */
  function render() {
    if (!S) return;
    const me = mySeat();
    viewBase = me >= 0 ? me : 0;
    const fx = diffFx(prevS, S);
    prevS = S;
    renderTable(me, fx.arriving);
    fx.run();
    renderPanel(me);
    renderLog();
    renderDeal(me);
    const myTurn = me >= 0 && S.legal && S.legal.seat === me;
    if (myTurn && !wasMyTurn && navigator.vibrate) navigator.vibrate(120);
    wasMyTurn = !!myTurn;
  }

  /* ---------- 牌桌坐标（百分比） ---------- */
  let viewBase = 0; // 自己的座位转到正下方
  let prevS = null;
  let lastActId = null;
  const POT_XY = [50, 60];
  const seatXY = (s) => SLOTS[(s - viewBase + 6) % 6];
  // 每个显示位置的下注筹码 / 庄家按钮坐标（按槽位手动摆好，避开座位卡片和中间的牌位）
  const BET_SLOTS = [[50, 70], [30, 67], [30, 32], [50, 27], [70, 32], [70, 67]];
  const DEALER_SLOTS = [[63, 74], [24, 55], [24, 43], [37, 22], [76, 43], [76, 55]];
  const slotOf = (s) => (s - viewBase + 6) % 6;
  const betXY = (s) => BET_SLOTS[slotOf(s)];
  const dealerXY = (s) => DEALER_SLOTS[slotOf(s)];
  const at = ([x, y]) => `left:${x.toFixed(1)}%;top:${y.toFixed(1)}%`;

  /* ---------- 筹码堆 ---------- */
  const DENOMS = [[100, 'k100'], [25, 'k25'], [5, 'k5'], [1, 'k1']];
  /** 把金额拆成 100/25/5/1 几摞筹码，每摞最多画 max 枚 */
  function stackHtml(amount, max = 5) {
    let rest = Math.max(0, amount);
    const cols = [];
    for (const [v, c] of DENOMS) {
      const n = Math.floor(rest / v);
      rest -= n * v;
      if (!n) continue;
      const k = Math.min(n, max);
      const chips = Array.from({ length: k }, (_, i) => `<i class="ck ${c}" style="bottom:${i * 3.5}px"></i>`).join('');
      cols.push(`<span class="stk" style="height:${15 + (k - 1) * 3.5}px">${chips}</span>`);
    }
    return `<span class="stacks">${cols.join('')}</span>`;
  }

  function renderTable(me, arriving) {
    const h = S.hand;
    let html = '<div class="felt"></div>' + centerHtml();
    for (let seat = 0; seat < 6; seat++) {
      const [x, y] = seatXY(seat);
      html += seatHtml(seat, me, x, y);
      const ps = hp(seat);
      if (ps && isLive() && ps.bet > 0) {
        html += `<div class="bet ${arriving.has(seat) ? 'arrive' : ''}" style="${at(betXY(seat))}">${stackHtml(ps.bet)}<b>${ps.bet}</b></div>`;
      }
      if (h && h.street === 'done' && h.result) {
        const r = h.result.find((x) => x.seat === seat);
        if (r && ps) html += `<div class="bet win ${arriving.has(seat) ? 'arrive late' : ''}" style="${at(betXY(seat))}">+${r.amount}</div>`;
      }
    }
    if (h && S.seats[h.button] && h.ps[h.button]) html += `<div class="dealer-btn" style="${at(dealerXY(h.button))}">D</div>`;
    $('#board').innerHTML = html;
  }

  /** 中间：当前街 + 5 张公共牌位 + 底池筹码 */
  function centerHtml() {
    const h = S.hand;
    const { sb, bb } = S.settings;
    const cards = (n, glowFrom, glowTo) =>
      `<div class="cards5">${[0, 1, 2, 3, 4]
        .map((i) => `<span class="cd ${i < n ? 'back' : ''} ${i >= glowFrom && i < glowTo ? 'glow' : ''}"></span>`)
        .join('')}</div>`;
    if (!h) {
      return `<div class="center"><div class="street">等待开始</div>${cards(0, 0, 0)}<div class="pot-line"><span class="pot">盲注 ${sb}/${bb}</span></div></div>`;
    }
    let pot;
    let chips = 0; // 中间画的筹码：只画已经收进底池的部分
    let sub = '';
    const board = h.board || 0;
    let glow = [0, 0];
    if (h.street === 'showdown') {
      pot = sum(h.pots.map((p) => p.amount));
      chips = pot;
      sub = h.pots.length > 1 ? h.pots.map((p, i) => `${potName(i, h.pots.length)} ${p.amount}`).join(' · ') : '选出赢家';
    } else if (h.street === 'done') {
      pot = sum((h.result || []).map((r) => r.amount));
      sub = `第 ${h.no} 手结束`;
    } else {
      pot = potTotal(); // 底池总额（含各人面前本轮的下注）
      chips = pot - sum(h.order.map((s) => h.ps[s].bet));
      sub = h.currentBet > 0 ? `当前注 ${h.currentBet}` : `第 ${h.no} 手`;
      if (h.pending) {
        const n = { flop: 3, turn: 1, river: 1 };
        const more = sum(h.pending.deal.map((s) => n[s]));
        glow = [board, board + more];
        sub = more ? `等待发${h.pending.deal.map((s) => STREET[s]).join('、')}` : '等待亮牌';
      }
    }
    return `<div class="center">
      <div class="street">${STREET[h.street]}</div>
      ${cards(board, glow[0], glow[1])}
      <div class="pot-line">${chips > 0 ? stackHtml(chips, 4) : ''}<span class="pot">底池 <b>${pot}</b></span></div>
      <div class="sub2">${sub}</div></div>`;
  }

  /* ---------- 动画：比较前后两个状态，决定要飞哪些筹码、冒哪些气泡 ---------- */
  function diffFx(prev, cur) {
    const jobs = [];
    const arriving = new Set();
    const h = cur.hand;
    const acts = h ? h.order.map((s) => h.ps[s] && h.ps[s].last).filter(Boolean) : [];
    const maxId = Math.max(0, ...acts.map((a) => a.id));
    if (lastActId === null || !prev || !h) {
      lastActId = Math.max(lastActId || 0, maxId); // 刚进房间：不回放旧操作
      return { arriving, run: () => {} };
    }
    const ph = prev.hand && prev.hand.no === h.no ? prev.hand : null;
    for (const s of h.order) {
      const ps = h.ps[s];
      if (!ps) continue;
      // 操作气泡
      if (ps.last && ps.last.id > lastActId) jobs.push(() => bubble(s, ps.last.text));
      const before = ph && ph.ps[s] ? ph.ps[s].bet : 0;
      // 下注：筹码从座位飞到面前
      if (ps.bet > before && (!ph || ph.street === h.street)) {
        arriving.add(s);
        jobs.push(() => fly(seatXY(s), betXY(s), ps.bet - before, 0));
      }
      // 一轮结束：面前的筹码飞进底池
      if (ph && before > 0 && ps.bet === 0) jobs.push(() => fly(betXY(s), POT_XY, before, 0));
    }
    lastActId = Math.max(lastActId, maxId);
    // 这手结束：底池飞向赢家
    if (ph && ph.street !== 'done' && h.street === 'done' && h.result) {
      const delay = ph.order.some((s) => ph.ps[s].bet > 0) ? 450 : 0;
      for (const r of h.result) {
        arriving.add(r.seat);
        jobs.push(() => fly(POT_XY, betXY(r.seat), r.amount, delay));
      }
    }
    return { arriving, run: () => jobs.forEach((j) => j()) };
  }

  function fly(from, to, amount, delay) {
    const el = document.createElement('div');
    el.className = 'fly';
    el.innerHTML = stackHtml(amount, 4);
    el.style.cssText = at(from);
    $('#fx').appendChild(el);
    setTimeout(() => {
      requestAnimationFrame(() => {
        el.style.cssText = `${at(to)};opacity:1`;
      });
    }, delay + 20);
    setTimeout(() => el.remove(), delay + 700);
  }

  function bubble(seat, text) {
    const kind = /弃牌/.test(text) ? 'fold' : /过牌/.test(text) ? 'check' : /跟注|盲/.test(text) ? 'call' : 'raise';
    const [x, y] = seatXY(seat);
    const el = document.createElement('div');
    el.className = `bubble ${kind}`;
    el.textContent = text;
    el.style.cssText = at([x, Math.max(6, y - 10)]);
    $('#fx').appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }

  const AVATAR_COLORS = ['#e11d48', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777'];
  function avatarColor(name) {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }
  /** 头像上的字：取名字第一个字；“小明 / 阿伟 / 老王 / 大刚”这类取第二个字，免得全是“小” */
  function initial(name) {
    const chars = Array.from(name.trim());
    const c = chars.length > 1 && /^[小阿老大]$/.test(chars[0]) ? chars[1] : chars[0];
    return c.toUpperCase();
  }

  function seatHtml(seat, me, x, y) {
    const style = `left:${x}%;top:${y}%`;
    const p = S.seats[seat];
    if (!p) {
      const inner = me < 0 ? `<button class="sit-btn" data-sit="${seat}">坐下</button>` : '<div class="avatar">空</div>';
      return `<div class="seat empty" style="${style}">${inner}</div>`;
    }
    const h = S.hand;
    const ps = hp(seat);
    const cls = ['seat'];
    const tags = [];
    if (p.rebuys > 0) tags.push(`<span class="tag rebuy">补码×${p.rebuys}</span>`);
    if (isLive()) {
      if (!ps) {
        if (!p.away) {
          cls.push('waiting');
          tags.push('<span class="tag wait">等待下一手</span>');
        }
      } else if (ps.folded) {
        cls.push('folded');
        tags.push('<span class="tag fold">弃牌</span>');
      } else if (ps.allIn) tags.push('<span class="tag allin">全下</span>');
    } else if (p.stack === 0 && !p.away) tags.push('<span class="tag bust">已输光</span>');
    if (p.away) {
      cls.push('away');
      tags.push('<span class="tag away">暂离</span>');
    }
    if (!p.online) {
      cls.push('offline');
      tags.push('<span class="tag off">离线</span>');
    }
    if (h && h.toAct === seat) cls.push('turn');
    if (h && h.street === 'done' && h.result && ps && h.result.some((r) => r.seat === seat)) cls.push('winner');
    if (seat === me) cls.push('me');
    const labels = ps && h.positions[seat] ? h.positions[seat] : [];
    const canTake = p.away && me < 0 && !(isLive() && ps && !ps.folded);
    return `<div class="${cls.join(' ')}" style="${style}">
      <div class="avatar" style="background:${avatarColor(p.name)}">
        ${esc(initial(p.name))}
        <div class="badges">${labels.map((l) => `<span class="pos pos-${l}">${l}</span>`).join('')}</div>
      </div>
      <div class="plate">
        <div class="name">${esc(p.name)}${seat === me ? '（我）' : ''}</div>
        <div class="stack">${p.stack}</div>
      </div>
      <div class="status">${tags.join('')}</div>
      ${canTake ? `<button class="take-btn" data-take="${seat}">接手</button>` : ''}
    </div>`;
  }

  function renderPanel(me) {
    const P = $('#panel');
    const h = S.hand;
    if (me < 0) {
      P.innerHTML = `<div class="big-msg">👆 点桌上的 <b>「坐下」</b> 入座${isLive() ? '<br>（这一手正在进行，下一手开始加入）' : ''}</div>`;
      return;
    }
    if (S.seats[me].away) {
      const p = S.seats[me];
      P.innerHTML = `<div class="big-msg">☕ 你已<b>暂时离席</b>，座位和 <b>${p.stack}</b> 筹码都保留着<br><small>暂离期间不会给你发牌；有人可能会接手这个座位</small></div>
        <button class="btn primary wide" data-p="back">我回来了</button>`;
      return;
    }
    if (!h || h.street === 'done') return panelBetween(P, me);
    if (h.street === 'showdown') return panelShowdown(P, me);
    return panelBetting(P, me);
  }

  function panelBetween(P, me) {
    const h = S.hand;
    const p = S.seats[me];
    const ready = S.seats.filter((x) => x && x.stack > 0 && !x.away).length;
    let result = '';
    if (h && h.result && h.result.length) {
      result = `<div class="result">${h.result
        .map((r) => `<div><span>${esc(nameAt(r.seat))} 赢得</span><span class="plus">+${r.amount}</span></div>`)
        .join('')}</div>`;
    }
    const net = p.stack - p.totalBuyIn;
    P.innerHTML = `
      <div class="stats">
        <div class="hl"><span>我的筹码</span><b>${p.stack}</b></div>
        <div><span>累计带入</span><b>${p.totalBuyIn}</b></div>
        <div><span>盈亏</span><b class="${net >= 0 ? 'pos-num' : 'neg-num'}">${net >= 0 ? '+' : ''}${net}</b></div>
      </div>
      ${result}
      ${balanceWarn()}
      <div class="row">
        ${p.stack === 0 ? `<button class="btn" data-p="rebuy">补码 +${S.settings.buyIn}</button>` : ''}
        <button class="btn primary" data-p="start" ${ready < 2 ? 'disabled' : ''}>开始第 ${S.handNo + 1} 手</button>
      </div>
      <div class="hint info">${ready < 2 ? '至少需要 2 位在座且有筹码的玩家' : '发好牌后，任何一位玩家点「开始」即可'}</div>`;
  }

  function panelShowdown(P) {
    const h = S.hand;
    const key = `${h.no}|${h.pots.map((p) => p.amount).join(',')}`;
    if (key !== sdKey) {
      sdKey = key;
      sdSel = h.pots.map(() => new Set());
    }
    const n = h.pots.length;
    const pots = h.pots
      .map(
        (pot, i) => `<div class="pot-pick"><h4>${potName(i, n)} <span>${pot.amount}</span></h4>
          <div class="pick-btns">${pot.eligible
            .map((s) => `<button data-sd="${i}:${s}" class="${sdSel[i].has(s) ? 'on' : ''}">${esc(nameAt(s))}</button>`)
            .join('')}</div></div>`,
      )
      .join('');
    const ok = sdSel.every((x) => x.size > 0);
    P.innerHTML = `<div class="big-msg" style="padding:4px 0 8px">摊牌：亮牌比大小，选出每个池的赢家<br><small>多选 = 平分</small></div>
      ${pots}
      <button class="btn primary wide" data-p="settle" ${ok ? '' : 'disabled'}>确认分配筹码</button>`;
  }

  function panelBetting(P, me) {
    const h = S.hand;
    const p = S.seats[me];
    const ps = hp(me);
    const actor = h.toAct != null ? nameAt(h.toAct) : '';
    if (!ps) {
      P.innerHTML = `<div class="stats"><div class="hl"><span>我的筹码</span><b>${p.stack}</b></div><div><span>状态</span><b style="font-size:14px">等待下一手</b></div><div><span>当前行动</span><b style="font-size:14px">${esc(actor)}</b></div></div>`;
      return;
    }
    const L = S.legal && S.legal.seat === me ? S.legal : null;
    const key = `${h.no}|${h.street}|${h.toAct}|${h.currentBet}`;
    if (key !== turnKey) {
      turnKey = key;
      put = 0;
    }
    put = Math.min(put, p.stack);
    const bet = ps.bet;
    const toCall = Math.max(0, h.currentBet - bet);
    const isBet = h.currentBet === 0;
    const verb = isBet ? '下注' : '加注';
    const to = bet + put;
    const allIn = put > 0 && put >= p.stack;

    // 跟注按钮
    let callLabel = toCall > 0 ? `跟注 ${Math.min(toCall, p.stack)}` : '过牌';
    if (toCall > 0 && toCall >= p.stack) callLabel = `全下跟注 ${p.stack}`;

    // 下注/加注按钮
    let raiseLabel = verb;
    let raiseOk = false;
    let hint = '';
    if (L) {
      const minTo = Math.min(L.minRaiseTo, L.maxRaiseTo);
      if (put === 0) {
        hint = L.canRaise ? `点筹码选择金额，最少${verb}到 ${minTo}` : '';
        if (!L.canRaise && toCall < p.stack) hint = '前面的全下不足一次完整加注，你只能跟注或弃牌';
      } else if (allIn) {
        raiseLabel = `全下 ${to}`;
        raiseOk = to <= h.currentBet || L.canRaise;
        if (!raiseOk) hint = '前面的全下不足一次完整加注，你只能跟注或弃牌';
      } else {
        raiseLabel = isBet ? `下注 ${to}` : `加注到 ${to}`;
        if (!L.canRaise) hint = '前面的全下不足一次完整加注，你只能跟注或弃牌';
        else if (to < L.minRaiseTo) hint = `最少${verb}到 ${L.minRaiseTo}（还差 ${L.minRaiseTo - to}）`;
        else raiseOk = true;
      }
    }
    const off = L ? '' : 'off';
    P.innerHTML = `
      <div class="stats">
        <div class="hl"><span>剩余筹码</span><b>${p.stack}</b></div>
        <div><span>本轮已下注</span><b>${bet}</b></div>
        <div><span>需要跟注</span><b>${Math.min(toCall, p.stack)}</b></div>
      </div>
      <div class="controls ${off}">
        <div class="putline">这次放入<b>${put}</b><span class="to">${put ? `→ ${isBet ? '下注' : '加注到'} ${to}` : ''}</span></div>
        <div class="chips">${CHIPS.map((v) => `<button class="chip c${v}" data-chip="${v}"><span>${v}</span></button>`).join('')}</div>
        <div class="quick">
          <button data-q="clear">清零</button>
          <button data-q="min">最小</button>
          <button data-q="half">½池</button>
          <button data-q="pot">满池</button>
          <button data-q="allin" class="allin">全下</button>
        </div>
        <div class="actions">
          <button class="fold" data-a="fold">弃牌</button>
          <button class="call" data-a="call">${callLabel}</button>
          <button class="raise" data-a="raise" ${raiseOk ? '' : 'disabled'}>${raiseLabel}</button>
        </div>
        <div class="hint ${raiseOk || !hint ? 'info' : ''}">${hint}</div>
      </div>
      ${L ? '' : `<div class="wait-banner">${ps.folded ? '你已弃牌 · ' : ps.allIn ? '你已全下 · ' : ''}${h.pending ? '等待确认发牌' : `等待 ${esc(actor)} 操作`}</div>`}`;
  }

  function renderLog() {
    const items = S.log.slice(-10).reverse();
    $('#log').innerHTML = `<h5>操作记录</h5>${items.map((l) => `<div>${esc(l.text)}</div>`).join('')}`;
  }

  /* ------------------------------------------------------------ 交互 */
  async function send(event, data) {
    if (busy) return null;
    busy = true;
    try {
      return await emit(event, data);
    } finally {
      busy = false;
    }
  }

  $('#table').addEventListener('click', async (e) => {
    const tk = e.target.closest('[data-take]');
    if (tk) return openTakeover(Number(tk.dataset.take));
    const b = e.target.closest('[data-sit]');
    if (!b) return;
    keepAwake();
    openSit(Number(b.dataset.sit));
  });

  $('#panel').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled || !S) return;
    keepAwake();
    const me = mySeat();
    const h = S.hand;
    const p = S.seats[me];
    const L = S.legal && S.legal.seat === me ? S.legal : null;

    if (b.dataset.p === 'start') return send('start');
    if (b.dataset.p === 'back') return send('away', { away: false });
    if (b.dataset.p === 'rebuy') return send('rebuy', { seat: me });
    if (b.dataset.p === 'settle') return send('showdown', { winners: sdSel.map((x) => [...x]) });
    if (b.dataset.sd) {
      const [i, s] = b.dataset.sd.split(':').map(Number);
      if (sdSel[i].has(s)) sdSel[i].delete(s);
      else sdSel[i].add(s);
      return render();
    }
    if (!L) return;
    const bet = hp(me).bet;
    if (b.dataset.chip) {
      put = Math.min(put + Number(b.dataset.chip), p.stack);
      return render();
    }
    if (b.dataset.q) {
      const q = b.dataset.q;
      const potRaise = (frac) => {
        const pot = potTotal() + L.toCall;
        return Math.max(L.minRaiseTo, h.currentBet + Math.round(pot * frac));
      };
      if (q === 'clear') put = 0;
      else if (q === 'allin') put = p.stack;
      else if (q === 'min') put = L.minRaiseTo - bet;
      else if (q === 'half') put = potRaise(0.5) - bet;
      else if (q === 'pot') put = potRaise(1) - bet;
      put = Math.max(0, Math.min(put, p.stack));
      return render();
    }
    if (busy) return;
    if (b.dataset.a === 'fold') {
      if (L.canCheck && !confirm('现在可以免费过牌，确定要弃牌吗？')) return;
      Sound.say('Fold');
      return send('action', { type: 'fold' });
    }
    if (b.dataset.a === 'call') {
      if (L.canCheck) Sound.say('Check');
      else {
        Sound.chip();
        Sound.say(L.toCall >= p.stack ? 'All in' : 'Call');
      }
      return send('action', { type: L.canCheck ? 'check' : 'call' });
    }
    if (b.dataset.a === 'raise') {
      const allIn = put >= p.stack;
      Sound.chip();
      Sound.say(allIn ? 'All in' : L.isBet ? `Bet ${bet + put}` : `Raise to ${bet + put}`);
      return send('action', allIn ? { type: 'allin' } : { type: 'raise', amount: bet + put });
    }
  });

  /* ------------------------------------------------------------ 弹层 / 菜单 */
  function openSheet(html, onClick) {
    $('#sheet').innerHTML = html;
    $('#sheet').onclick = onClick || null;
    $('#modal').hidden = false;
  }
  function closeSheet() {
    $('#modal').hidden = true;
    $('#sheet').innerHTML = '';
  }
  $('#modal').addEventListener('click', (e) => {
    if (e.target.id === 'modal') closeSheet();
  });

  /** 筹码 / 带入两个输入框 + 实时显示盈亏 */
  function chipFields(stack, buyIn) {
    return `<div class="grid2">
        <label class="field">筹码<input id="fStack" type="number" inputmode="numeric" min="0" onfocus="this.select()" value="${stack}" /></label>
        <label class="field">带入<input id="fBuy" type="number" inputmode="numeric" min="0" onfocus="this.select()" value="${buyIn}" /></label>
      </div>
      <div class="net-preview" id="fNet"></div>`;
  }
  function bindNetPreview() {
    const upd = () => {
      const s = Number($('#fStack').value);
      const b = Number($('#fBuy').value);
      const n = s - b;
      $('#fNet').innerHTML = Number.isFinite(n) ? `盈亏 <b class="${n >= 0 ? 'pos-num' : 'neg-num'}">${n >= 0 ? '+' : ''}${n}</b>` : '';
    };
    $('#fStack').addEventListener('input', upd);
    $('#fBuy').addEventListener('input', upd);
    upd();
  }

  function openSit(seat) {
    const buyIn = S.settings.buyIn;
    openSheet(
      `<h3>坐下</h3>
       <label class="field">你的名字<input id="sitName" maxlength="12" placeholder="比如：小明" value="${esc(getName())}" /></label>
       ${chipFields(buyIn, buyIn)}
       <p class="tip">新开一桌、想接着之前的输赢？把<b>筹码</b>改成你现在手上的数，<b>带入</b>改成你一共买入的数。正常新开就不用改。</p>
       <button class="btn primary center-text" data-ok>坐下</button>
       <button class="btn center-text" data-cancel>取消</button>`,
      async (e) => {
        if (e.target.closest('[data-cancel]')) return closeSheet();
        if (!e.target.closest('[data-ok]')) return;
        const name = $('#sitName').value.trim();
        if (!name) return toast('请输入名字');
        setName(name);
        const r = await send('sit', { seat, name, stack: $('#fStack').value, totalBuyIn: $('#fBuy').value });
        if (r && r.ok) closeSheet();
      },
    );
    bindNetPreview();
    if (!getName()) setTimeout(() => $('#sitName') && $('#sitName').focus(), 50);
  }

  function openAdjust() {
    const me = mySeat();
    if (me < 0) return;
    const p = S.seats[me];
    openSheet(
      `<h3>修改我的筹码 / 带入</h3>
       ${chipFields(p.stack, p.totalBuyIn)}
       <p class="tip">改完会记在操作记录里，所有人都能看到。</p>
       <button class="btn primary center-text" data-save>保存</button>
       <button class="btn center-text" data-close>取消</button>`,
      async (e) => {
        if (e.target.closest('[data-close]')) return closeSheet();
        if (!e.target.closest('[data-save]')) return;
        const r = await send('adjust', { stack: $('#fStack').value, totalBuyIn: $('#fBuy').value });
        if (r && r.ok) {
          toast('已修改');
          closeSheet();
        }
      },
    );
    bindNetPreview();
  }

  /** 全桌盈亏不是零和时的提醒（只在两手之间检查） */
  function balanceWarn() {
    const b = S.balance;
    if (b == null || b === 0) return '';
    return `<div class="warn">⚠️ 全桌盈亏合计 <b>${b > 0 ? '+' : ''}${b}</b>，不是零和。请大家在「菜单 → 修改我的筹码 / 带入」里核对一下</div>`;
  }

  const shareUrl = () => `${location.origin}/r/${code}`;

  async function share() {
    const url = shareUrl();
    if (navigator.share) {
      try {
        await navigator.share({ title: '德州筹码', text: `来打牌！房间号 ${code}`, url });
        return;
      } catch (_) {
        /* 用户取消 → 退回到复制 */
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast('邀请链接已复制');
    } catch (_) {
      openSheet(
        `<h3>邀请朋友</h3><p>房间号 <b style="font-size:22px;color:#fde68a">${code}</b></p>
         <div class="share-link">${esc(url)}</div><button class="btn center-text" data-close>关闭</button>`,
        (e) => e.target.closest('[data-close]') && closeSheet(),
      );
    }
  }
  $('#shareBtn').onclick = share;

  $('#menuBtn').onclick = () => {
    if (!S) return;
    const me = mySeat();
    const between = !isLive();
    const rows = S.seats
      .map((p) => p && { p, net: p.stack - p.totalBuyIn })
      .filter(Boolean)
      .map(
        ({ p, net }) =>
          `<tr><td>${esc(p.name)}</td><td>${p.stack}</td><td>${p.totalBuyIn}</td><td class="${net >= 0 ? 'pos-num' : 'neg-num'}">${net >= 0 ? '+' : ''}${net}</td></tr>`,
      )
      .join('') + (S.departed || [])
      .map(
        (d) =>
          `<tr class="gone"><td>${esc(d.name)}（已离场）</td><td>${d.stack}</td><td>${d.totalBuyIn}</td><td class="${d.net >= 0 ? 'pos-num' : 'neg-num'}">${d.net >= 0 ? '+' : ''}${d.net}</td></tr>`,
      )
      .join('');
    const meP = me >= 0 ? S.seats[me] : null;
    const inHand = isLive() && hp(me) && !hp(me).folded;
    const markAway = S.seats
      .map((p, i) =>
        p && i !== me && !p.away && !p.online && me >= 0 && !(isLive() && hp(i) && !hp(i).folded)
          ? `<button class="btn" data-m="markaway" data-seat="${i}">☕ 把离线的 ${esc(p.name)} 设为暂离</button>`
          : '',
      )
      .join('');
    openSheet(
      `<h3>房间 ${S.code} · 盲注 ${S.settings.sb}/${S.settings.bb} · 带入 ${S.settings.buyIn}</h3>
       ${rows ? `<table class="scores"><tr><td>玩家</td><td>筹码</td><td>带入</td><td>盈亏</td></tr>${rows}</table>` : ''}
       ${balanceWarn()}
       <button class="btn" data-m="share">📨 邀请朋友（房间号 ${S.code}）</button>
       <button class="btn" data-m="undo" ${S.canUndo && me >= 0 ? '' : 'disabled'}>↩️ 撤销上一步</button>
       <button class="btn" data-m="adjust" ${meP && !inHand ? '' : 'disabled'}>✏️ 修改我的筹码 / 带入${inHand ? '（弃牌或这手打完后）' : ''}</button>
       <button class="btn" data-m="rebuy" ${me >= 0 ? '' : 'disabled'}>💰 给玩家补码（+${S.settings.buyIn}）</button>
       <button class="btn" data-m="settings" ${me >= 0 && between ? '' : 'disabled'}>⚙️ 修改房间设置（盲注 / 默认带入）${between ? '' : '（两手之间才能改）'}</button>
       ${
         meP && meP.away
           ? '<button class="btn" data-m="back">🙋 我回来了</button>'
           : `<button class="btn" data-m="away" ${meP && !inHand ? '' : 'disabled'}>☕ 暂时离席（保留座位和筹码）${inHand ? '（弃牌或这手打完后）' : ''}</button>`
       }
       ${markAway}
       <button class="btn" data-m="leave" ${me >= 0 && !(isLive() && hp(me)) ? '' : 'disabled'}>🚪 离座结算（让出座位）${isLive() && hp(me) ? '（这手打完才能离座）' : ''}</button>
       <button class="btn" data-m="preview">🔈 试听声音</button>
       <button class="btn" data-m="voice">🗣️ 选择播报声音（现在：${esc((Sound.currentVoice() || {}).name || '系统默认')}）</button>
       <button class="btn" data-m="sound">${Sound.enabled() ? '🔊 声音：开（点这里关闭）' : '🔇 声音：关（点这里打开）'}</button>
       <button class="btn" data-m="exit">🏠 回到首页</button>
       <button class="btn center-text" data-m="close">关闭</button>`,
      onMenu,
    );
  };

  async function onMenu(e) {
    const b = e.target.closest('[data-m]');
    if (!b || b.disabled) return;
    const m = b.dataset.m;
    if (m === 'close') return closeSheet();
    if (m === 'share') {
      closeSheet();
      return share();
    }
    if (m === 'undo') {
      if (!confirm('撤销上一步操作？所有人的画面都会回退。')) return;
      closeSheet();
      return send('undo');
    }
    if (m === 'away') {
      closeSheet();
      return send('away', { away: true });
    }
    if (m === 'back') {
      closeSheet();
      return send('away', { away: false });
    }
    if (m === 'markaway') {
      closeSheet();
      return send('away', { seat: Number(b.dataset.seat), away: true });
    }
    if (m === 'leave') {
      if (!confirm('确定离座结算？座位会让出来，你的战绩会记在结算表里。')) return;
      closeSheet();
      return send('leave');
    }
    if (m === 'preview') {
      closeSheet();
      if (!Sound.enabled()) return toast('声音是关着的，先在菜单里打开');
      toast('正在播放：发牌提示 → 下注播报');
      Sound.chime();
      setTimeout(() => {
        Sound.say('Deal the flop');
        Sound.chip();
        ['Check', 'Bet 50', 'Raise to 200', 'Call', 'All in', 'Fold'].forEach((w) => Sound.say(w));
      }, 650);
      return;
    }
    if (m === 'voice') return openVoices();
    if (m === 'sound') {
      Sound.setEnabled(!Sound.enabled());
      closeSheet();
      toast(Sound.enabled() ? '声音已打开' : '声音已关闭');
      if (Sound.enabled()) Sound.say('Sound on');
      return;
    }
    if (m === 'exit') {
      closeSheet();
      localStorage.removeItem(LS.room);
      socket.disconnect().connect();
      return showLobby();
    }
    if (m === 'rebuy') return openRebuy();
    if (m === 'adjust') return openAdjust();
    if (m === 'settings') return openSettings();
  }

  function openTakeover(seat) {
    const old = S.seats[seat];
    if (!old || !old.away) return;
    const buyIn = S.settings.buyIn;
    openSheet(
      `<h3>接手 ${esc(old.name)} 的座位</h3>
       <p style="color:#94a3b8;margin-top:-6px">${esc(old.name)} 暂时离席，现有 <b style="color:#fde68a">${old.stack}</b> 筹码（累计带入 ${old.totalBuyIn}）。</p>
       <label class="field">你的名字<input id="takeName" maxlength="12" placeholder="比如：小明" value="${esc(getName())}" /></label>
       <button class="btn primary" data-mode="inherit">继承座位和 ${old.stack} 筹码<br><small>名字换成你，带入和输赢接着 ${esc(old.name)} 的算</small></button>
       <button class="btn" data-mode="fresh">坐这里，拿新筹码 ${buyIn}<br><small>${esc(old.name)} 按现有筹码结算离场</small></button>
       <button class="btn center-text" data-close>取消</button>`,
      async (e) => {
        if (e.target.closest('[data-close]')) return closeSheet();
        const b = e.target.closest('[data-mode]');
        if (!b || b.disabled) return;
        const name = $('#takeName').value.trim();
        if (!name) return toast('请输入名字');
        setName(name);
        const r = await send('takeover', { seat, mode: b.dataset.mode, name });
        if (r && r.ok) closeSheet();
      },
    );
  }

  let dealKey = '';
  function renderDeal(me) {
    const h = S.hand;
    const pend = h && h.pending;
    const box = $('#deal');
    if (!pend) {
      box.hidden = true;
      dealKey = '';
      return;
    }
    const key = `${h.no}|${h.street}|${pend.next}`;
    const fresh = key !== dealKey;
    dealKey = key;
    const ended = `${STREET[h.street]}${h.street === 'preflop' ? '' : '圈'}下注结束`;
    let cards;
    let title;
    let detail;
    let ok;
    if (pend.next === 'showdown' && !pend.deal.length) {
      cards = '🃏🃏';
      title = '请亮牌';
      detail = '没弃牌的玩家翻开手牌比大小';
      ok = 'OK，去分配底池';
    } else if (pend.next === 'showdown') {
      const n = { flop: 3, turn: 1, river: 1 };
      cards = '🂠'.repeat(sum(pend.deal.map((s) => n[s])));
      title = `请发完${pend.deal.map((s) => STREET[s]).join('、')}`;
      detail = '没有人还能继续下注了，发完公共牌后亮牌比大小';
      ok = 'OK，牌已发完';
    } else {
      const info = { flop: ['🂠🂠🂠', '请发翻牌', '发 3 张公共牌'], turn: ['🂠', '请发转牌', '发第 4 张公共牌'], river: ['🂠', '请发河牌', '发第 5 张公共牌'] }[pend.next];
      [cards, title, detail] = info;
      ok = `OK，${STREET[pend.next]}已发好`;
    }
    const live = h.order.filter((s) => !h.ps[s].folded).map(nameAt);
    $('#dealCard').innerHTML = `
      <div class="ended">${ended}</div>
      <div class="cards">${cards}</div>
      <h2>${title}</h2>
      <div class="detail">${detail}</div>
      <div class="pot">底池 <b>${potTotal()}</b> · 还剩 ${live.map(esc).join('、')}</div>
      ${me >= 0 ? `<button class="ok" data-confirm>${ok}</button><div class="who">任何一位玩家点 OK 即可，所有人同步进入下一步</div>
        <button class="undo-link" data-undo>↩️ 点错了？撤销上一步</button>` : '<div class="who">等待玩家确认…</div>'}`;
    box.hidden = false;
    if (fresh && navigator.vibrate) navigator.vibrate([80, 60, 80]);
    if (fresh && me >= 0 && me === h.button) {
      const words = pend.next === 'showdown' ? (pend.deal.length ? 'Deal the rest of the board' : 'Showdown') : `Deal the ${pend.next}`;
      Sound.chime();
      setTimeout(() => Sound.say(words), 650);
    }
  }
  $('#deal').addEventListener('click', (e) => {
    if (e.target.closest('[data-confirm]')) send('confirm');
    if (e.target.closest('[data-undo]') && confirm('撤销上一步操作？所有人的画面都会回退。')) send('undo');
  });

  function openVoices() {
    const vs = Sound.englishVoices();
    const cur = (Sound.currentVoice() || {}).name;
    if (!vs.length) return toast('这台手机没有可用的英文语音');
    openSheet(
      `<h3>选择播报声音</h3>
       <p class="tip">点一个试听，满意就点「用这个」。iPhone 可以在 <b>设置 → 辅助功能 → 朗读内容 → 声音 → 英语</b> 里下载「增强版 / 高品质」语音，听起来更自然，下载后回到这里选择。</p>
       ${vs
         .map(
           (v) => `<div class="voice-row ${v.name === cur ? 'on' : ''}">
             <button class="btn" data-try="${esc(v.name)}">▶︎ ${esc(v.name)} <small>${esc(v.lang)}</small></button>
             <button class="btn primary" data-use="${esc(v.name)}">${v.name === cur ? '使用中' : '用这个'}</button>
           </div>`,
         )
         .join('')}
       <button class="btn center-text" data-close>关闭</button>`,
      (e) => {
        if (e.target.closest('[data-close]')) return closeSheet();
        const tr = e.target.closest('[data-try]');
        const us = e.target.closest('[data-use]');
        const name = (tr || us || {}).dataset?.try || (us && us.dataset.use);
        const v = vs.find((x) => x.name === name);
        if (!v) return;
        speechSynthesis.cancel();
        Sound.say('Raise to two hundred. All in!', v);
        if (us) {
          Sound.setVoice(v.name);
          openVoices();
        }
      },
    );
  }

  function openRebuy() {
    const live = isLive();
    const rows = S.seats
      .map((p, i) => {
        if (!p) return '';
        const ps = hp(i);
        const locked = live && ps && !ps.folded;
        return `<button class="btn" data-rb="${i}" ${locked ? 'disabled' : ''}>${esc(p.name)} · 现有 ${p.stack}${locked ? '（本手进行中）' : ''}</button>`;
      })
      .join('');
    openSheet(`<h3>给谁补码 +${S.settings.buyIn}？</h3>${rows}<button class="btn center-text" data-close>关闭</button>`, async (e) => {
      if (e.target.closest('[data-close]')) return closeSheet();
      const b = e.target.closest('[data-rb]');
      if (!b || b.disabled) return;
      const r = await send('rebuy', { seat: Number(b.dataset.rb) });
      if (r && r.ok) {
        toast('已补码');
        closeSheet();
      }
    });
  }

  function openSettings() {
    const s = S.settings;
    openSheet(
      `<h3>修改设置（从下一手生效）</h3>
       <div class="grid3">
         <label class="field">带入<input id="sBuy" type="number" inputmode="numeric" value="${s.buyIn}" /></label>
         <label class="field">小盲<input id="sSb" type="number" inputmode="numeric" value="${s.sb}" /></label>
         <label class="field">大盲<input id="sBb" type="number" inputmode="numeric" value="${s.bb}" /></label>
       </div>
       <button class="btn primary center-text" data-save>保存</button>
       <button class="btn center-text" data-close>取消</button>`,
      async (e) => {
        if (e.target.closest('[data-close]')) return closeSheet();
        if (!e.target.closest('[data-save]')) return;
        const r = await send('settings', { settings: { buyIn: $('#sBuy').value, sb: $('#sSb').value, bb: $('#sBb').value } });
        if (r && r.ok) {
          toast('设置已更新');
          closeSheet();
        }
      },
    );
  }

  /* ------------------------------------------------------------ 声音 */
  // 全部由浏览器现场合成：提示音用 Web Audio，英文播报用系统自带的语音（speechSynthesis），不需要音频文件
  const Sound = (() => {
    const KEY = 'pc_sound';
    const VOICE_KEY = 'pc_voice';
    let ctx = null;
    let out = null; // 总输出（带一点混响）
    let noise = null; // 白噪声样本，用来做筹码碰撞声
    const enabled = () => localStorage.getItem(KEY) !== 'off';
    const setEnabled = (on) => localStorage.setItem(KEY, on ? 'on' : 'off');
    const record = (x) => (window.__pcSounds = window.__pcSounds || []).push(x); // 方便自动化测试检查

    /* ---------- 语音 ---------- */
    // iPhone / Mac 自带一批“趣味语音”，故意做成机器人腔，不要选
    const NOVELTY = /albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|junior|ralph|fred|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley/i;
    const NICE = /samantha|ava|allison|susan|zoe|evan|nathan|tom|joelle|noelle|karen|daniel|serena|moira|tessa|google us english|google uk english|aria|jenny|guy/i;
    function englishVoices() {
      if (!('speechSynthesis' in window)) return [];
      return speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang) && !NOVELTY.test(v.name));
    }
    function score(v) {
      let s = 0;
      if (/premium|enhanced|neural|natural/i.test(v.name)) s += 100; // 增强版 / 高品质语音
      if (NICE.test(v.name)) s += 50;
      if (/en[-_]US/i.test(v.lang)) s += 10;
      if (v.localService) s += 1;
      return s;
    }
    function currentVoice() {
      const vs = englishVoices();
      const chosen = localStorage.getItem(VOICE_KEY);
      return vs.find((v) => v.name === chosen) || vs.sort((a, b) => score(b) - score(a))[0] || null;
    }

    /* ---------- 音频 ---------- */
    // 手机浏览器规定：用户点过屏幕之后网页才能出声，所以在点击时“解锁”
    function unlock() {
      try {
        if (navigator.audioSession) navigator.audioSession.type = 'playback'; // iPhone：尽量不受静音键影响
      } catch (_) {}
      try {
        if (!ctx) setup();
        if (ctx.state !== 'running') ctx.resume();
      } catch (_) {}
      try {
        if ('speechSynthesis' in window && !unlock.spoke) {
          const u = new SpeechSynthesisUtterance(' ');
          u.volume = 0;
          speechSynthesis.speak(u);
          unlock.spoke = true;
        }
      } catch (_) {}
    }
    document.addEventListener('touchend', unlock, { passive: true });
    document.addEventListener('click', unlock);

    function setup() {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      // 白噪声
      noise = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      // 混响：用衰减噪声生成一个小房间的回声
      const len = ctx.sampleRate * 1.6;
      const ir = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const x = ir.getChannelData(ch);
        for (let i = 0; i < len; i++) x[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
      }
      const verb = ctx.createConvolver();
      verb.buffer = ir;
      const wet = ctx.createGain();
      wet.gain.value = 0.22;
      out = ctx.createGain();
      out.gain.value = 0.9;
      out.connect(ctx.destination);
      out.connect(verb).connect(wet).connect(ctx.destination);
    }
    const ready = () => {
      if (!enabled()) return false;
      unlock();
      return !!ctx;
    };

    /** 一个铃声音符：基音 + 几个泛音，各自衰减，听起来像小铃铛 */
    function bell(freq, at, gain) {
      const t0 = ctx.currentTime + at;
      [
        [1, 1, 1.6],
        [2.01, 0.45, 0.9],
        [3.02, 0.22, 0.6],
        [4.17, 0.12, 0.35],
      ].forEach(([mult, g, dur]) => {
        const o = ctx.createOscillator();
        const v = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = freq * mult;
        v.gain.setValueAtTime(0.0001, t0);
        v.gain.exponentialRampToValueAtTime(gain * g, t0 + 0.006);
        v.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        o.connect(v).connect(out);
        o.start(t0);
        o.stop(t0 + dur + 0.05);
      });
    }

    /** 一次筹码碰撞：一小段经过滤波的噪声 + 一个很短的“叮” */
    function clack(at, gain) {
      const t0 = ctx.currentTime + at;
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2800 + Math.random() * 1600;
      bp.Q.value = 3;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
      src.connect(bp).connect(g).connect(out);
      src.start(t0, Math.random() * 0.4, 0.06);
      const o = ctx.createOscillator();
      const og = ctx.createGain();
      o.frequency.value = 4200 + Math.random() * 900;
      og.gain.setValueAtTime(0.0001, t0);
      og.gain.exponentialRampToValueAtTime(gain * 0.25, t0 + 0.002);
      og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.03);
      o.connect(og).connect(out);
      o.start(t0);
      o.stop(t0 + 0.05);
    }

    /** 每轮结束提示：三个铃声音符往上走 */
    function chime() {
      if (!ready()) return;
      record('chime');
      bell(784, 0, 0.22);
      bell(1047, 0.14, 0.2);
      bell(1568, 0.28, 0.18);
    }
    /** 筹码放进池里：几枚筹码先后碰撞 */
    function chip() {
      if (!ready()) return;
      record('chip');
      let at = 0;
      const n = 3 + Math.floor(Math.random() * 2);
      for (let i = 0; i < n; i++) {
        clack(at, 0.9 * Math.pow(0.7, i));
        at += 0.03 + Math.random() * 0.05;
      }
    }
    /** 英文播报 */
    function say(text, voiceOverride) {
      if (!enabled() || !('speechSynthesis' in window)) return;
      record(`say:${text}`);
      try {
        const u = new SpeechSynthesisUtterance(text);
        const v = voiceOverride || currentVoice();
        if (v) {
          u.voice = v;
          u.lang = v.lang;
        } else u.lang = 'en-US';
        u.rate = 1;
        u.pitch = 1;
        speechSynthesis.speak(u);
      } catch (_) {}
    }
    const setVoice = (name) => localStorage.setItem(VOICE_KEY, name);
    return { enabled, setEnabled, chime, chip, say, englishVoices, currentVoice, setVoice };
  })();

  /* ------------------------------------------------------------ 屏幕常亮 */
  let wakeLock = null;
  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => (wakeLock = null));
      }
    } catch (_) {
      /* 不支持就算了 */
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && code) keepAwake();
  });

  /* ------------------------------------------------------------ 启动 */
  const c = codeFromUrl();
  if (c) enterRoom(c);
  else showLobby();
})();
