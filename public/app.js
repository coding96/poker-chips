(() => {
  'use strict';

  const STREET = { preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌', showdown: '摊牌', done: '本手结束' };
  const CHIPS = [1, 5, 25, 100, 500];
  // 显示槽位（百分比坐标）：0 = 正下方（自己），之后在屏幕上顺时针：左下、左上、正上、右上、右下
  const SLOTS = [[50, 87], [16, 67], [16, 29], [50, 11], [84, 29], [84, 67]];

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
    $('#table').innerHTML = '';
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
    renderTable(me);
    renderPanel(me);
    renderLog();
    const myTurn = me >= 0 && S.legal && S.legal.seat === me;
    if (myTurn && !wasMyTurn && navigator.vibrate) navigator.vibrate(120);
    wasMyTurn = !!myTurn;
  }

  function renderTable(me) {
    const base = me >= 0 ? me : 0;
    const h = S.hand;
    let html = '<div class="felt"></div>' + centerHtml();
    for (let seat = 0; seat < 6; seat++) {
      const [x, y] = SLOTS[(seat - base + 6) % 6];
      html += seatHtml(seat, me, x, y);
      const ps = hp(seat);
      const bx = x + (50 - x) * 0.45;
      const by = y + (50 - y) * 0.45;
      if (ps && isLive() && ps.bet > 0) {
        html += `<div class="bet" style="left:${bx}%;top:${by}%"><i></i>${ps.bet}</div>`;
      }
      if (h && h.street === 'done' && h.result) {
        const r = h.result.find((x) => x.seat === seat);
        if (r && ps) html += `<div class="bet win" style="left:${bx}%;top:${by}%">+${r.amount}</div>`;
      }
    }
    $('#table').innerHTML = html;
  }

  function centerHtml() {
    const h = S.hand;
    const { sb, bb } = S.settings;
    if (!h) return `<div class="center"><div class="street">等待开始</div><div class="pot">—</div><div class="sub2">盲注 ${sb}/${bb}</div></div>`;
    let pot;
    let sub = '';
    if (h.street === 'showdown') {
      pot = sum(h.pots.map((p) => p.amount));
      sub = h.pots.length > 1 ? h.pots.map((p, i) => `${potName(i, h.pots.length)} ${p.amount}`).join(' · ') : '选出赢家';
    } else if (h.street === 'done') {
      pot = sum((h.result || []).map((r) => r.amount));
      sub = `第 ${h.no} 手 · 盲注 ${sb}/${bb}`;
    } else {
      pot = potTotal();
      sub = h.currentBet > 0 ? `当前注 ${h.currentBet}` : `第 ${h.no} 手`;
    }
    return `<div class="center"><div class="street">${STREET[h.street]}</div>
      <div class="pot"><small>底池</small> ${pot}</div><div class="sub2">${sub}</div></div>`;
  }

  function seatHtml(seat, me, x, y) {
    const style = `left:${x}%;top:${y}%`;
    const p = S.seats[seat];
    if (!p) {
      const inner = me < 0 ? `<button class="sit-btn" data-sit="${seat}">坐下</button>` : '空位';
      return `<div class="seat empty" style="${style}">${inner}</div>`;
    }
    const h = S.hand;
    const ps = hp(seat);
    const cls = ['seat'];
    const parts = [];
    if (isLive()) {
      if (!ps) {
        cls.push('waiting');
        parts.push('<span class="tag wait">等待下一手</span>');
      } else {
        if (ps.bet > 0) parts.push(`本轮 ${ps.bet}`);
        if (ps.folded) {
          cls.push('folded');
          parts.push('<span class="tag fold">弃牌</span>');
        } else if (ps.allIn) parts.push('<span class="tag allin">全下</span>');
      }
    } else if (p.stack === 0) parts.push('<span class="tag bust">已输光</span>');
    if (h && h.toAct === seat) cls.push('turn');
    if (seat === me) cls.push('me');
    if (!p.online) cls.push('offline');
    const labels = ps && h.positions[seat] ? h.positions[seat] : [];
    return `<div class="${cls.join(' ')}" style="${style}">
      <div class="badges">${labels.map((l) => `<span class="pos pos-${l}">${l}</span>`).join('')}</div>
      <div class="name">${esc(p.name)}${seat === me ? '（我）' : ''}${p.online ? '' : ' <small>离线</small>'}</div>
      <div class="stack">${p.stack}</div>
      <div class="status">${parts.join(' ')}</div>
    </div>`;
  }

  function renderPanel(me) {
    const P = $('#panel');
    const h = S.hand;
    if (me < 0) {
      P.innerHTML = `<div class="big-msg">👆 点桌上的 <b>「坐下」</b> 入座${isLive() ? '<br>（这一手正在进行，下一手开始加入）' : ''}</div>`;
      return;
    }
    if (!h || h.street === 'done') return panelBetween(P, me);
    if (h.street === 'showdown') return panelShowdown(P, me);
    return panelBetting(P, me);
  }

  function panelBetween(P, me) {
    const h = S.hand;
    const p = S.seats[me];
    const ready = S.seats.filter((x) => x && x.stack > 0).length;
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
      <div class="row">
        ${p.stack === 0 ? `<button class="btn" data-p="rebuy">补码 +${S.settings.buyIn}</button>` : ''}
        <button class="btn primary" data-p="start" ${ready < 2 ? 'disabled' : ''}>开始第 ${S.handNo + 1} 手</button>
      </div>
      <div class="hint info">${ready < 2 ? '至少需要 2 位有筹码的玩家' : '发好牌后，任何一位玩家点「开始」即可'}</div>`;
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
      ${L ? '' : `<div class="wait-banner">${ps.folded ? '你已弃牌 · ' : ps.allIn ? '你已全下 · ' : ''}等待 ${esc(actor)} 操作</div>`}`;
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
    const b = e.target.closest('[data-sit]');
    if (!b) return;
    keepAwake();
    const seat = Number(b.dataset.sit);
    let name = getName();
    if (!name) {
      name = await askName();
      if (!name) return;
    }
    send('sit', { seat, name });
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
    if (b.dataset.a === 'fold') {
      if (L.canCheck && !confirm('现在可以免费过牌，确定要弃牌吗？')) return;
      return send('action', { type: 'fold' });
    }
    if (b.dataset.a === 'call') return send('action', { type: L.canCheck ? 'check' : 'call' });
    if (b.dataset.a === 'raise') {
      const allIn = put >= p.stack;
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

  function askName() {
    return new Promise((resolve) => {
      openSheet(
        `<h3>你的名字</h3>
         <label class="field"><input id="askNameIn" maxlength="12" placeholder="比如：小明" value="${esc(getName())}" /></label>
         <button class="btn primary center-text" data-ok>坐下</button>
         <button class="btn center-text" data-cancel>取消</button>`,
        (e) => {
          if (e.target.closest('[data-cancel]')) {
            closeSheet();
            resolve('');
          } else if (e.target.closest('[data-ok]')) {
            const n = $('#askNameIn').value.trim();
            if (!n) return toast('请输入名字');
            setName(n);
            closeSheet();
            resolve(n);
          }
        },
      );
      setTimeout(() => $('#askNameIn') && $('#askNameIn').focus(), 50);
    });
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
      .join('');
    openSheet(
      `<h3>房间 ${S.code} · 盲注 ${S.settings.sb}/${S.settings.bb} · 带入 ${S.settings.buyIn}</h3>
       ${rows ? `<table class="scores"><tr><td>玩家</td><td>筹码</td><td>带入</td><td>盈亏</td></tr>${rows}</table>` : ''}
       <button class="btn" data-m="share">📨 邀请朋友（房间号 ${S.code}）</button>
       <button class="btn" data-m="undo" ${S.canUndo && me >= 0 ? '' : 'disabled'}>↩️ 撤销上一步</button>
       <button class="btn" data-m="rebuy" ${me >= 0 ? '' : 'disabled'}>💰 给玩家补码（+${S.settings.buyIn}）</button>
       <button class="btn" data-m="settings" ${me >= 0 && between ? '' : 'disabled'}>⚙️ 修改盲注 / 带入${between ? '' : '（两手之间才能改）'}</button>
       <button class="btn" data-m="leave" ${me >= 0 && !(isLive() && hp(me)) ? '' : 'disabled'}>🚪 离座${isLive() && hp(me) ? '（这手打完才能离座）' : ''}</button>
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
    if (m === 'leave') {
      if (!confirm('确定离座？你的筹码记录会清空。')) return;
      closeSheet();
      return send('leave');
    }
    if (m === 'exit') {
      closeSheet();
      localStorage.removeItem(LS.room);
      socket.disconnect().connect();
      return showLobby();
    }
    if (m === 'rebuy') return openRebuy();
    if (m === 'settings') return openSettings();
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
