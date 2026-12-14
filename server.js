'use strict';
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const E = require('./src/engine');

const PORT = Number(process.env.PORT) || 3000;
const HISTORY_LIMIT = 200;
const ROOM_IDLE_MS = 12 * 60 * 60 * 1000; // 无人在线 12 小时后清理房间

const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 8000 });

const PUBLIC = path.join(__dirname, 'public');
app.use(express.static(PUBLIC));
app.get('/healthz', (_req, res) => res.send('ok'));
app.get('/r/:code', (_req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));

/* ------------------------------------------------------------------ 房间 */

/** code -> { code, state, history: [state], tokens: Map<token, pid>, online: Map<pid, n>, lastActive } */
const rooms = new Map();

class UserError extends Error {}

function newCode() {
  for (let i = 0; i < 5000; i++) {
    const c = String(crypto.randomInt(1000, 10000));
    if (!rooms.has(c)) return c;
  }
  throw new UserError('房间太多了，请稍后再试');
}

function createRoom(settings) {
  const room = {
    code: newCode(),
    state: E.createTable(settings),
    history: [],
    tokens: new Map(),
    online: new Map(),
    lastActive: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

function view(room) {
  const st = room.state;
  const toAct = st.hand ? st.hand.toAct : null;
  return {
    code: room.code,
    settings: st.settings,
    seats: st.seats.map((p) => p && { ...p, online: (room.online.get(p.id) || 0) > 0 }),
    button: st.button,
    handNo: st.handNo,
    hand: st.hand,
    departed: st.departed || [],
    balance: E.netBalance(st),
    log: st.log.slice(-15),
    legal: toAct != null ? E.legalActions(st, toAct) : null,
    canUndo: room.history.length > 0,
  };
}

function broadcast(room) {
  io.to(room.code).emit('state', view(room));
}

/**
 * 修改房间状态。mode:
 *  'undoable' - 记入撤销历史
 *  'sit'      - 不记历史，但把新坐下的人补进历史快照（撤销不会把人踢走）
 *  'clear'    - 清空撤销历史（离座、改设置）
 */
function mutate(room, fn, mode) {
  const prev = room.state;
  const next = fn(prev);
  if (mode === 'undoable') {
    room.history.push(prev);
    if (room.history.length > HISTORY_LIMIT) room.history.shift();
  } else if (mode === 'clear') {
    room.history = [];
  } else if (mode === 'sit') {
    const seat = next.seats.findIndex((p, i) => p && !prev.seats[i]);
    const p = next.seats[seat];
    const ok = room.history.every((h) => !h.seats[seat] && !h.seats.some((q) => q && q.id === p.id));
    if (ok) for (const h of room.history) h.seats[seat] = structuredClone(p);
    else room.history = [];
  }
  room.state = next;
  room.lastActive = Date.now();
  broadcast(room);
}

/* ------------------------------------------------------------------ Socket */

io.on('connection', (socket) => {
  const handle = (event, fn) =>
    socket.on(event, (payload, ack) => {
      if (typeof ack !== 'function') ack = () => {};
      try {
        ack({ ok: true, ...(fn(payload || {}) || {}) });
      } catch (e) {
        if (e instanceof E.GameError || e instanceof UserError) ack({ ok: false, error: e.message });
        else {
          console.error(e);
          ack({ ok: false, error: '服务器出错了' });
        }
      }
    });

  const getRoom = () => {
    const room = socket.data.code && rooms.get(socket.data.code);
    if (!room) throw new UserError('房间不存在或已过期');
    return room;
  };
  const mySeat = (room) => room.state.seats.findIndex((p) => p && p.id === socket.data.pid);
  const requireSeat = (room) => {
    const s = mySeat(room);
    if (s < 0) throw new UserError('请先坐下');
    return s;
  };

  const detach = () => {
    const room = socket.data.code && rooms.get(socket.data.code);
    if (!room) return;
    socket.leave(room.code);
    const n = (room.online.get(socket.data.pid) || 1) - 1;
    if (n > 0) room.online.set(socket.data.pid, n);
    else room.online.delete(socket.data.pid);
    socket.data.code = null;
    broadcast(room);
  };

  handle('create', ({ settings }) => {
    const room = createRoom(settings);
    console.log(`房间 ${room.code} 已创建`);
    return { code: room.code };
  });

  handle('join', ({ code, token }) => {
    code = String(code || '').trim();
    const room = rooms.get(code);
    if (!room) throw new UserError(`房间 ${code} 不存在或已过期`);
    if (typeof token !== 'string' || token.length < 8 || token.length > 100) throw new UserError('无效的玩家 token');
    if (socket.data.code) detach();
    let pid = room.tokens.get(token);
    if (!pid) {
      pid = crypto.randomBytes(6).toString('hex');
      room.tokens.set(token, pid);
    }
    socket.data.code = code;
    socket.data.pid = pid;
    socket.join(code);
    room.online.set(pid, (room.online.get(pid) || 0) + 1);
    room.lastActive = Date.now();
    broadcast(room);
    return { pid, code };
  });

  handle('sit', ({ seat, name, stack, totalBuyIn }) => {
    const room = getRoom();
    mutate(room, (s) => E.sit(s, seat, { id: socket.data.pid, name }, { stack, totalBuyIn }), 'sit');
  });

  // 只能改自己的筹码 / 带入
  handle('adjust', ({ stack, totalBuyIn }) => {
    const room = getRoom();
    const seat = requireSeat(room);
    mutate(room, (s) => E.adjustChips(s, seat, { stack, totalBuyIn }), 'undoable');
  });

  handle('leave', () => {
    const room = getRoom();
    const seat = requireSeat(room);
    mutate(room, (s) => E.leave(s, seat), 'clear');
  });

  handle('start', () => {
    const room = getRoom();
    requireSeat(room);
    mutate(room, (s) => E.startHand(s), 'undoable');
  });

  handle('action', ({ type, amount }) => {
    const room = getRoom();
    const seat = requireSeat(room);
    mutate(room, (s) => E.act(s, seat, { type, amount }), 'undoable');
  });

  handle('confirm', () => {
    const room = getRoom();
    const seat = requireSeat(room);
    mutate(room, (s) => E.confirmStreet(s, s.seats[seat].name), 'undoable');
  });

  // 暂时离席 / 回来。自己随时可以；把别人设为暂离只限对方已离线
  handle('away', ({ seat, away }) => {
    const room = getRoom();
    const me = requireSeat(room);
    const target = seat == null ? me : Number(seat);
    if (target !== me) {
      const p = room.state.seats[target];
      if (!away) throw new UserError('只有本人才能回到座位');
      if (p && (room.online.get(p.id) || 0) > 0) throw new UserError(`${p.name} 还在线，请让本人点暂离`);
    }
    mutate(room, (s) => E.setAway(s, target, !!away), 'clear');
  });

  handle('takeover', ({ seat, mode, name }) => {
    const room = getRoom();
    mutate(room, (s) => E.takeOver(s, seat, { id: socket.data.pid, name }, mode), 'clear');
  });

  handle('showdown', ({ winners }) => {
    const room = getRoom();
    requireSeat(room);
    mutate(room, (s) => E.settleShowdown(s, winners), 'undoable');
  });

  handle('rebuy', ({ seat }) => {
    const room = getRoom();
    requireSeat(room);
    mutate(room, (s) => E.rebuy(s, seat), 'undoable');
  });

  handle('settings', ({ settings }) => {
    const room = getRoom();
    requireSeat(room);
    mutate(room, (s) => E.updateSettings(s, settings), 'clear');
  });

  handle('undo', () => {
    const room = getRoom();
    const seat = requireSeat(room);
    if (!room.history.length) throw new UserError('没有可以撤销的操作');
    const who = room.state.seats[seat].name;
    const current = room.state;
    const restored = room.history.pop();
    // 保留完整日志，方便大家看到撤销了什么
    restored.log = current.log.slice();
    restored.logSeq = current.logSeq;
    E.addLog(restored, `${who} 撤销了上一步`);
    room.state = restored;
    room.lastActive = Date.now();
    broadcast(room);
  });

  socket.on('disconnect', detach);
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.online.size === 0 && now - room.lastActive > ROOM_IDLE_MS) rooms.delete(code);
  }
}, 10 * 60 * 1000).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log(`德州筹码服务已启动: http://localhost:${PORT}`));
}

module.exports = { server, rooms };
