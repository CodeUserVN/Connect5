const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const BOARD_SIZE = 20;
const TURN_TIME = 30000;
const MAX_MOVE_GRACE_TIME = 2000;
const DEFAULT_GAME_TIME_MINUTES = 5;
const MAX_GAME_TIME_MINUTES = 60;
const DEFAULT_MOVE_TIME_SECONDS = 0;
const MAX_MOVE_TIME_SECONDS = 20;
const rooms = {};

app.use(express.static('public'));

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 100; attempt++) {
    const code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
    if (!rooms[code]) return code;
  }
}

function clearTimer(room) {
  if (room?.timerInterval) {
    clearInterval(room.timerInterval);
    room.timerInterval = null;
  }
}

function getPlayerTimes(room, now = Date.now()) {
  const playerTimesMs = { ...room.playerTimeRemaining };
  if (room.turnStartedAt && room.turn) {
    const elapsedMs = Math.min(now, room.turnDeadline) - room.turnStartedAt;
    playerTimesMs[room.turn] = Math.max(
      0,
      playerTimesMs[room.turn] - elapsedMs
    );
  }
  return playerTimesMs;
}

function getMoveGraceTime(player) {
  const pingMs = Number(player?.ping);
  return Number.isFinite(pingMs)
    ? Math.min(MAX_MOVE_GRACE_TIME, Math.max(0, Math.ceil(pingMs / 2)))
    : 0;
}

function updateTurnGraceTime(room) {
  const activePlayer = room.players.find(player => player.symbol === room.turn);
  const graceTime = room.playerTimeRemaining[room.turn] > TURN_TIME
    ? getMoveGraceTime(activePlayer)
    : 0;
  room.turnGraceMs = Math.max(room.turnGraceMs, graceTime);
  room.turnGraceDeadline = room.turnDeadline + room.turnGraceMs;
}

function finishTimedOutGame(code, room, now = Date.now()) {
  const playerTimesMs = getPlayerTimes(room, now);
  room.playerTimeRemaining = playerTimesMs;
  clearTimer(room);

  const loser = room.turn;
  const winner = loser === 'X' ? 'O' : 'X';
  const reason = playerTimesMs[loser] === 0
    ? `Player ${loser} ran out of time. Player ${winner} wins!`
    : `Player ${loser} took too long to move. Player ${winner} wins!`;

  io.to(code).emit('gameOver', {
    winner,
    reason,
    board: room.board,
    lastMove: room.lastMove,
    moves: room.moves,
    playerTimesMs
  });
  delete rooms[code];
}

function startTimer(code) {
  const room = rooms[code];
  if (!room) return;

  clearTimer(room);
  const now = Date.now();
  room.turnStartedAt = now;
  room.turnDeadline = now + Math.min(TURN_TIME, room.playerTimeRemaining[room.turn]);
  room.turnGraceMs = 0;
  updateTurnGraceTime(room);
  io.to(code).emit('timerUpdate', {
    remainingMs: room.turnDeadline - now,
    turn: room.turn,
    playerTimesMs: getPlayerTimes(room, now)
  });

  room.timerInterval = setInterval(() => {
    const r = rooms[code];
    if (!r || r.players.length < 2) return clearTimer(r);

    const now = Date.now();
    const remainingMs = Math.max(0, r.turnDeadline - now);
    if (now >= r.turnGraceDeadline) {
      finishTimedOutGame(code, r, now);
    } else {
      io.to(code).emit('timerUpdate', {
        remainingMs,
        turn: r.turn,
        playerTimesMs: getPlayerTimes(r, now)
      });
    }
  }, 200);
}

function findWinningCells(board, r, c, sym) {
  const directions = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (const [dr, dc] of directions) {
    for (let start = -4; start <= 0; start++) {
      const cells = [];
      for (let offset = 0; offset < 5; offset++) {
        const row = r + (start + offset) * dr;
        const col = c + (start + offset) * dc;
        if (
          row < 0 ||
          row >= BOARD_SIZE ||
          col < 0 ||
          col >= BOARD_SIZE ||
          board[row][col] !== sym
        ) {
          break;
        }
        cells.push({ row, col });
      }
      if (cells.length === 5) return cells;
    }
  }
  return [];
}

io.on('connection', socket => {
  socket.on('joinRoom', payload => {
    let code = (typeof payload === 'string' ? payload : payload?.roomCode || '').trim();
    const asSpectator = Boolean(payload?.asSpectator);
    const requestedMinutes = Number(payload?.gameTimeMinutes);
    const gameTimeMinutes = Number.isFinite(requestedMinutes)
        && requestedMinutes >= 1
        && requestedMinutes <= MAX_GAME_TIME_MINUTES
      ? Math.round(requestedMinutes)
      : DEFAULT_GAME_TIME_MINUTES;
    const requestedMoveTime = Number(payload?.moveTimeSeconds);
    const moveTimeSeconds = Number.isFinite(requestedMoveTime)
        && requestedMoveTime >= 0
        && requestedMoveTime <= MAX_MOVE_TIME_SECONDS
      ? Math.round(requestedMoveTime)
      : DEFAULT_MOVE_TIME_SECONDS;

    if (!code) {
      code = generateCode();
      socket.emit('roomCodeGenerated', code);
    }

    const existingRoom = rooms[code];
    if (existingRoom && existingRoom.players.length >= 2) {
      const isPlayer = existingRoom.players.some(p => p.id === socket.id);
      const isSpec = existingRoom.spectators.includes(socket.id);
      if (!isPlayer && !isSpec && !asSpectator) {
        return socket.emit('roomFullPrompt', code);
      }
    }

    socket.join(code);
    if (!rooms[code]) {
      rooms[code] = {
        board: Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null)),
        players: [],
        spectators: [],
        turn: 'X',
        turnDeadline: null,
        turnStartedAt: null,
        turnGraceMs: 0,
        turnGraceDeadline: null,
        timerInterval: null,
        playerTimeRemaining: {
          X: gameTimeMinutes * 60 * 1000,
          O: gameTimeMinutes * 60 * 1000
        },
        moveTimeMs: moveTimeSeconds * 1000,
        lastMove: null,
        moves: []
      };
    }

    const r = rooms[code];
    const existingPlayer = r.players.find(p => p.id === socket.id);

    if (existingPlayer) {
      socket.emit('playerAssigned', { symbol: existingPlayer.symbol, roomCode: code });
    } else if (r.players.length < 2) {
      const symbol = r.players.length === 0 ? 'X' : 'O';
      r.players.push({ id: socket.id, symbol, ping: null });
      socket.emit('playerAssigned', { symbol, roomCode: code });

      if (r.players.length === 2) {
        if (Math.random() < 0.5) {
          [r.players[0].symbol, r.players[1].symbol] = [r.players[1].symbol, r.players[0].symbol];
        }
        r.players.forEach(p => io.to(p.id).emit('playerAssigned', { symbol: p.symbol, roomCode: code }));
        startTimer(code);
      }
    } else if (!r.spectators.includes(socket.id)) {
      r.spectators.push(socket.id);
      socket.emit('playerAssigned', { symbol: null, roomCode: code });
    }

    io.to(code).emit('gameState', {
      board: r.board,
      players: r.players,
      spectatorCount: r.spectators.length,
      turn: r.turn,
      remainingMs: r.turnDeadline ? Math.max(0, r.turnDeadline - Date.now()) : TURN_TIME,
      playerTimesMs: getPlayerTimes(r),
      moves: r.moves
    });
    io.to(code).emit('pingUpdate', r.players);
    io.to(code).emit('spectatorUpdate', r.spectators.length);
  });

  socket.on('cancelWait', code => {
    const r = rooms[code];
    if (!r) return;
    socket.leave(code);
    if (r.players.length < 2) {
      clearTimer(r);
      delete rooms[code];
    }
  });

  socket.on('makeMove', ({ roomCode, row, col }) => {
    const r = rooms[roomCode];
    if (!r || r.players.length < 2 || row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return;

    const player = r.players.find(p => p.id === socket.id);
    if (!player || player.symbol !== r.turn || r.board[row][col]) return;

    const now = Date.now();
    if (now >= r.turnGraceDeadline) {
      finishTimedOutGame(roomCode, r, now);
      return;
    }

    const elapsedMs = Math.min(now, r.turnDeadline) - r.turnStartedAt;
    r.playerTimeRemaining[r.turn] = Math.max(
      0,
      r.playerTimeRemaining[r.turn] - elapsedMs
    );
    if (r.playerTimeRemaining[r.turn] === 0) {
      finishTimedOutGame(roomCode, r, now);
      return;
    }

    r.board[row][col] = player.symbol;
    r.playerTimeRemaining[player.symbol] += r.moveTimeMs;
    r.lastMove = { row, col };
    r.moves.push({ row, col, symbol: player.symbol });

    const winningCells = findWinningCells(r.board, row, col, player.symbol);
    if (winningCells.length) {
      clearTimer(r);
      r.turnStartedAt = null;
      io.to(roomCode).emit('gameOver', {
        winner: player.symbol,
        reason: `Player ${player.symbol} wins!`,
        board: r.board,
        lastMove: r.lastMove,
        moves: r.moves,
        playerTimesMs: getPlayerTimes(r),
        winningCells
      });
      delete rooms[roomCode];
    } else {
      r.turn = r.turn === 'X' ? 'O' : 'X';
      startTimer(roomCode);
      io.to(roomCode).emit('gameState', {
        board: r.board,
        players: r.players,
        spectatorCount: r.spectators.length,
        turn: r.turn,
        remainingMs: Math.max(0, r.turnDeadline - Date.now()),
        playerTimesMs: getPlayerTimes(r),
        lastMove: r.lastMove,
        moves: r.moves
      });
    }
  });

  socket.on('resign', code => {
    const r = rooms[code];
    if (!r || r.players.length < 2) return;

    const player = r.players.find(p => p.id === socket.id);
    if (!player) return;

    clearTimer(r);
    const winner = player.symbol === 'X' ? 'O' : 'X';
    io.to(code).emit('gameOver', {
      winner,
      reason: `Player ${player.symbol} resigned. Player ${winner} wins!`,
      board: r.board,
      lastMove: r.lastMove,
      moves: r.moves,
      playerTimesMs: getPlayerTimes(r)
    });
    delete rooms[code];
  });

  socket.on('offerDraw', code => {
    const r = rooms[code];
    if (r && r.players.length >= 2) socket.to(code).emit('drawOffered');
  });

  socket.on('respondDraw', ({ roomCode, accepted }) => {
    const r = rooms[roomCode];
    if (!r || r.players.length < 2) return;

    if (accepted) {
      clearTimer(r);
      io.to(roomCode).emit('gameOver', {
        winner: 'Draw',
        reason: 'Match ended in a Draw by agreement!',
        board: r.board,
        lastMove: r.lastMove,
        moves: r.moves,
        playerTimesMs: getPlayerTimes(r)
      });
      delete rooms[roomCode];
    } else {
      socket.to(code).emit('drawDeclined');
    }
  });

  socket.on('pingCheck', cb => {
    if (typeof cb === 'function') cb();
  });

  socket.on('updatePing', ({ roomCode, ping }) => {
    const r = rooms[roomCode];
    const player = r?.players.find(x => x.id === socket.id);
    if (player) {
      player.ping = ping;
      if (r.turnDeadline && player.symbol === r.turn) {
        updateTurnGraceTime(r);
      }
      io.to(roomCode).emit('pingUpdate', r.players);
    }
  });

  socket.on('disconnect', () => {
    for (const [code, r] of Object.entries(rooms)) {
      const pIdx = r.players.findIndex(p => p.id === socket.id);
      if (pIdx !== -1) {
        clearTimer(r);
        if (r.players.length === 2) {
          const loser = r.players[pIdx].symbol;
          const winner = loser === 'X' ? 'O' : 'X';
          const gameOver = {
            winner,
            reason: `Player ${loser} disconnected. Player ${winner} wins!`,
            board: r.board,
            lastMove: r.lastMove,
            moves: r.moves,
            playerTimesMs: getPlayerTimes(r)
          };
          const remainingPlayer = r.players.find(player => player.id !== socket.id);
          io.to(remainingPlayer.id).emit('gameOver', gameOver);
          r.spectators.forEach(spectatorId => io.to(spectatorId).emit('gameOver', gameOver));
        }
        delete rooms[code];
        break;
      }

      const sIdx = r.spectators.indexOf(socket.id);
      if (sIdx !== -1) {
        r.spectators.splice(sIdx, 1);
        io.to(code).emit('spectatorUpdate', r.spectators.length);
        break;
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
