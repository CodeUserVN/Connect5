const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const BOARD_SIZE = 20;
const TURN_TIME_MS = 20000;
const rooms = {};

app.use(express.static('public'));

function generateUniqueRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    if (!rooms[code]) return code;
  }
  return null;
}

function clearRoomTimer(room) {
  if (room && room.timerInterval) {
    clearInterval(room.timerInterval);
    room.timerInterval = null;
  }
}

function startTurnTimer(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  clearRoomTimer(room);
  room.turnDeadline = Date.now() + TURN_TIME_MS;

  io.to(roomCode).emit('timerUpdate', {
    remainingMs: TURN_TIME_MS,
    turn: room.turn
  });

  room.timerInterval = setInterval(() => {
    const activeRoom = rooms[roomCode];
    if (!activeRoom || activeRoom.players.length < 2) {
      clearRoomTimer(activeRoom);
      return;
    }

    const remainingMs = Math.max(0, activeRoom.turnDeadline - Date.now());

    if (remainingMs <= 0) {
      clearRoomTimer(activeRoom);
      const loser = activeRoom.turn;
      const winner = loser === 'X' ? 'O' : 'X';
      io.to(roomCode).emit('timerUpdate', { remainingMs: 0, turn: loser });
      io.to(roomCode).emit('gameOver', {
        winner,
        reason: `Player ${loser} timed out. Player ${winner} wins!`,
        board: activeRoom.board
      });
      delete rooms[roomCode];
    } else {
      io.to(roomCode).emit('timerUpdate', {
        remainingMs,
        turn: activeRoom.turn
      });
    }
  }, 200);
}

io.on('connection', (socket) => {
  socket.on('joinRoom', (payload) => {
    let roomCode = typeof payload === 'string' ? payload.trim() : (payload?.roomCode || '').trim();
    const asSpectator = typeof payload === 'object' ? Boolean(payload?.asSpectator) : false;

    if (!roomCode) {
      roomCode = generateUniqueRoomCode();
      if (!roomCode) return;
      socket.emit('roomCodeGenerated', roomCode);
    }

    const existingRoom = rooms[roomCode];

    if (existingRoom && existingRoom.players.length >= 2) {
      const isAlreadyPlayer = existingRoom.players.some(p => p.id === socket.id);
      const isAlreadySpectator = existingRoom.spectators.includes(socket.id);
      if (!isAlreadyPlayer && !isAlreadySpectator && !asSpectator) {
        socket.emit('roomFullPrompt', roomCode);
        return;
      }
    }

    socket.join(roomCode);

    if (!rooms[roomCode]) {
      rooms[roomCode] = {
        board: Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null)),
        players: [],
        spectators: [],
        turn: 'X',
        turnDeadline: null,
        timerInterval: null
      };
    }

    const room = rooms[roomCode];
    const existing = room.players.find(p => p.id === socket.id);

    if (existing) {
      socket.emit('playerAssigned', { symbol: existing.symbol, roomCode });
    } else if (room.players.length < 2) {
      const tempSymbol = room.players.length === 0 ? 'X' : 'O';
      room.players.push({ id: socket.id, symbol: tempSymbol, ping: null });
      socket.emit('playerAssigned', { symbol: tempSymbol, roomCode });

      if (room.players.length === 2) {
        const hostGoesFirst = Math.random() < 0.5;
        room.players[0].symbol = hostGoesFirst ? 'X' : 'O';
        room.players[1].symbol = hostGoesFirst ? 'O' : 'X';

        room.players.forEach(p => {
          io.to(p.id).emit('playerAssigned', { symbol: p.symbol, roomCode });
        });

        startTurnTimer(roomCode);
      }
    } else {
      if (!room.spectators.includes(socket.id)) {
        room.spectators.push(socket.id);
      }
      socket.emit('playerAssigned', { symbol: null, roomCode });
    }

    io.to(roomCode).emit('gameState', {
      board: room.board,
      players: room.players,
      spectatorCount: room.spectators.length,
      turn: room.turn,
      remainingMs: room.turnDeadline ? Math.max(0, room.turnDeadline - Date.now()) : TURN_TIME_MS
    });
    io.to(roomCode).emit('pingUpdate', room.players);
    io.to(roomCode).emit('spectatorUpdate', room.spectators.length);
  });

  socket.on('cancelWait', (roomCode) => {
    const room = rooms[roomCode];
    if (!room) return;
    socket.leave(roomCode);
    if (room.players.length < 2) {
      clearRoomTimer(room);
      delete rooms[roomCode];
    }
  });

  socket.on('makeMove', ({ roomCode, row, col }) => {
    const room = rooms[roomCode];
    if (!room || room.players.length < 2) return;
    if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player || player.symbol !== room.turn || room.board[row][col]) return;

    room.board[row][col] = player.symbol;

    if (checkWin(room.board, row, col, player.symbol)) {
      clearRoomTimer(room);
      io.to(roomCode).emit('gameOver', {
        winner: player.symbol,
        reason: `Player ${player.symbol} wins!`,
        board: room.board
      });
      delete rooms[roomCode];
    } else {
      room.turn = room.turn === 'X' ? 'O' : 'X';
      startTurnTimer(roomCode);
      io.to(roomCode).emit('gameState', {
        board: room.board,
        players: room.players,
        spectatorCount: room.spectators.length,
        turn: room.turn,
        remainingMs: TURN_TIME_MS
      });
    }
  });

  socket.on('resign', (roomCode) => {
    const room = rooms[roomCode];
    if (!room || room.players.length < 2) return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    clearRoomTimer(room);
    const winner = player.symbol === 'X' ? 'O' : 'X';
    io.to(roomCode).emit('gameOver', {
      winner,
      reason: `Player ${player.symbol} resigned. Player ${winner} wins!`,
      board: room.board
    });
    delete rooms[roomCode];
  });

  socket.on('offerDraw', (roomCode) => {
    const room = rooms[roomCode];
    if (!room || room.players.length < 2) return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    socket.to(roomCode).emit('drawOffered', { from: player.symbol });
  });

  socket.on('respondDraw', ({ roomCode, accepted }) => {
    const room = rooms[roomCode];
    if (!room || room.players.length < 2) return;

    if (accepted) {
      clearRoomTimer(room);
      io.to(roomCode).emit('gameOver', {
        winner: 'Draw',
        reason: 'Match ended in a Draw by agreement!',
        board: room.board
      });
      delete rooms[roomCode];
    } else {
      socket.to(roomCode).emit('drawDeclined');
    }
  });

  socket.on('pingCheck', (cb) => {
    if (typeof cb === 'function') cb();
  });

  socket.on('updatePing', ({ roomCode, ping }) => {
    const room = rooms[roomCode];
    if (!room) return;

    const player = room.players.find(p => p.id === socket.id);
    if (player) {
      player.ping = ping;
      io.to(roomCode).emit('pingUpdate', room.players);
    }
  });

  socket.on('disconnect', () => {
    for (const [roomCode, room] of Object.entries(rooms)) {
      const playerIndex = room.players.findIndex(p => p.id === socket.id);
      if (playerIndex !== -1) {
        clearRoomTimer(room);
        if (room.players.length === 2) {
          const disconnectedPlayer = room.players[playerIndex];
          const winner = disconnectedPlayer.symbol === 'X' ? 'O' : 'X';
          io.to(roomCode).emit('gameOver', {
            winner,
            reason: `Player ${disconnectedPlayer.symbol} disconnected. Player ${winner} wins!`,
            board: room.board
          });
        }
        delete rooms[roomCode];
        break;
      }

      const specIndex = room.spectators.indexOf(socket.id);
      if (specIndex !== -1) {
        room.spectators.splice(specIndex, 1);
        io.to(roomCode).emit('spectatorUpdate', room.spectators.length);
        break;
      }
    }
  });
});

function checkWin(board, r, c, sym) {
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (let [dr, dc] of dirs) {
    let count = 1;
    for (let step of [1, -1]) {
      let nr = r + dr * step, nc = c + dc * step;
      while (nr >= 0 && nr < BOARD_SIZE && nc >= 0 && nc < BOARD_SIZE && board[nr][nc] === sym) {
        count++;
        nr += dr * step;
        nc += dc * step;
      }
    }
    if (count >= 5) return true;
  }
  return false;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));