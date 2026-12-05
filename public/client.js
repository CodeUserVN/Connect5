const socket = io();
let currentRoom = '';
let pendingSpectateRoom = '';
let mySymbol = '';
let gameEnded = false;
let localDeadline = null;
let activeTurnSymbol = null;

if (localStorage.getItem('theme') === 'dark') {
  document.body.classList.add('dark');
  document.getElementById('themeBtn').innerText = '☀️ Light Mode';
}

function toggleTheme() {
  const isDark = document.body.classList.toggle('dark');
  localStorage.setItem('theme', isDark ? 'dark' : 'light');
  document.getElementById('themeBtn').innerText = isDark ? '☀️ Light Mode' : '🌙 Dark Mode';
}

function renderClockFromDeadline() {
  const isSpectator = !mySymbol;
  const bottomKey = isSpectator ? 'X' : mySymbol;
  const topKey = bottomKey === 'X' ? 'O' : 'X';

  document.getElementById('timerLabelTop').innerText = isSpectator ? 'Player O' : 'Opponent';
  document.getElementById('timerLabelBottom').innerText = isSpectator ? 'Player X' : 'You';

  const bottomBox = document.getElementById('myTimerBox');
  const topBox = document.getElementById('oppTimerBox');
  const bottomTimeEl = document.getElementById('myTime');
  const topTimeEl = document.getElementById('oppTime');

  if (gameEnded || !localDeadline || !activeTurnSymbol) {
    bottomBox.classList.remove('active-timer', 'low-time');
    topBox.classList.remove('active-timer', 'low-time');
    return;
  }

  const remainingMs = Math.max(0, localDeadline - Date.now());
  const secs = Math.ceil(remainingMs / 1000);

  if (activeTurnSymbol === bottomKey) {
    bottomTimeEl.innerText = `${secs}s`;
    topTimeEl.innerText = '20s';
    bottomBox.classList.add('active-timer');
    topBox.classList.remove('active-timer');
    bottomBox.classList.toggle('low-time', secs <= 5);
    topBox.classList.remove('low-time');
  } else {
    topTimeEl.innerText = `${secs}s`;
    bottomTimeEl.innerText = '20s';
    topBox.classList.add('active-timer');
    bottomBox.classList.remove('active-timer');
    topBox.classList.toggle('low-time', secs <= 5);
    bottomBox.classList.remove('low-time');
  }
}

setInterval(renderClockFromDeadline, 100);

function syncTurnClock(remainingMs, turn) {
  activeTurnSymbol = turn;
  localDeadline = turn ? Date.now() + remainingMs : null;
  renderClockFromDeadline();
}

function measurePing() {
  if (!currentRoom || !mySymbol) return;
  const start = Date.now();
  socket.emit('pingCheck', () => {
    const ms = Date.now() - start;
    document.getElementById('myPing').innerText = ms;
    socket.emit('updatePing', { roomCode: currentRoom, ping: ms });
  });
}

setInterval(measurePing, 1000);

function resetResignUI() {
  document.getElementById('resignBtn').style.display = 'inline-block';
  document.getElementById('resignConfirmBox').style.display = 'none';
}

function join() {
  const code = document.getElementById('roomInput').value.trim();

  pendingSpectateRoom = '';
  document.getElementById('spectatePrompt').style.display = 'none';
  gameEnded = false;
  localDeadline = null;
  activeTurnSymbol = null;
  resetResignUI();
  document.getElementById('drawPrompt').style.display = 'none';
  document.getElementById('drawBtn').disabled = false;
  document.getElementById('drawBtn').innerText = 'Offer Draw';
  document.getElementById('resignBtn').disabled = false;
  document.getElementById('spectatorCount').innerText = '0';

  socket.emit('joinRoom', { roomCode: code, asSpectator: false });
}

function confirmSpectate(accepted) {
  document.getElementById('spectatePrompt').style.display = 'none';
  if (accepted && pendingSpectateRoom) {
    currentRoom = pendingSpectateRoom;
    pendingSpectateRoom = '';
    socket.emit('joinRoom', { roomCode: currentRoom, asSpectator: true });
  } else {
    pendingSpectateRoom = '';
    currentRoom = '';
    document.getElementById('status').innerText = 'Enter a room code or click Join Game to create one';
  }
}

function cancelWait() {
  if (currentRoom) {
    socket.emit('cancelWait', currentRoom);
  }
  currentRoom = '';
  mySymbol = '';
  localDeadline = null;
  activeTurnSymbol = null;
  document.getElementById('roomInput').value = '';
  document.getElementById('waitScreen').style.display = 'none';
  document.getElementById('status').innerText = 'Enter a room code or click Join Game to create one';
  document.getElementById('myPing').innerText = '--';
  document.getElementById('oppPing').innerText = '--';
  document.getElementById('spectatorCount').innerText = '0';
}

function askResign() {
  if (!gameEnded && currentRoom && mySymbol) {
    document.getElementById('resignBtn').style.display = 'none';
    document.getElementById('resignConfirmBox').style.display = 'flex';
  }
}

function cancelResign() {
  resetResignUI();
}

function confirmResign() {
  resetResignUI();
  if (!gameEnded && currentRoom && mySymbol) {
    socket.emit('resign', currentRoom);
  }
}

function offerDraw() {
  if (!gameEnded && currentRoom && mySymbol) {
    const drawBtn = document.getElementById('drawBtn');
    drawBtn.disabled = true;
    drawBtn.innerText = 'Draw Sent...';
    socket.emit('offerDraw', currentRoom);
  }
}

function respondDraw(accepted) {
  document.getElementById('drawPrompt').style.display = 'none';
  if (currentRoom) {
    socket.emit('respondDraw', { roomCode: currentRoom, accepted });
  }
}

socket.on('roomCodeGenerated', (generatedCode) => {
  currentRoom = generatedCode;
  document.getElementById('roomInput').value = generatedCode;
});

socket.on('roomFullPrompt', (roomCode) => {
  pendingSpectateRoom = roomCode;
  document.getElementById('waitScreen').style.display = 'none';
  document.getElementById('gameArea').style.display = 'none';
  document.getElementById('spectatePrompt').style.display = 'block';
  document.getElementById('status').innerText = 'Room is full';
});

socket.on('playerAssigned', ({ symbol, roomCode }) => {
  currentRoom = roomCode || document.getElementById('roomInput').value.trim();
  document.getElementById('roomInput').value = currentRoom;
  mySymbol = symbol || '';
  document.getElementById('matchActions').style.display = mySymbol ? 'flex' : 'none';
  if (mySymbol) measurePing();
  renderClockFromDeadline();
});

socket.on('spectatorUpdate', (count) => {
  document.getElementById('spectatorCount').innerText = count;
});

socket.on('pingUpdate', (players) => {
  if (!mySymbol) {
    const pX = players.find(p => p.symbol === 'X');
    const pO = players.find(p => p.symbol === 'O');
    document.getElementById('pingLabel1').innerText = 'Player X';
    document.getElementById('pingLabel2').innerText = 'Player O';
    document.getElementById('myPing').innerText = pX && pX.ping !== null ? pX.ping : '--';
    document.getElementById('oppPing').innerText = pO && pO.ping !== null ? pO.ping : '--';
    return;
  }

  document.getElementById('pingLabel1').innerText = 'Your Ping';
  document.getElementById('pingLabel2').innerText = 'Opponent';
  const me = players.find(p => p.id === socket.id);
  const opp = players.find(p => p.id !== socket.id);

  document.getElementById('myPing').innerText = me && me.ping !== null ? me.ping : '--';
  document.getElementById('oppPing').innerText = opp && opp.ping !== null ? opp.ping : '--';
});

socket.on('timerUpdate', ({ remainingMs, turn }) => {
  syncTurnClock(remainingMs, turn);
});

socket.on('drawOffered', () => {
  if (!gameEnded && mySymbol) {
    document.getElementById('drawPrompt').style.display = 'block';
  }
});

socket.on('drawDeclined', () => {
  const drawBtn = document.getElementById('drawBtn');
  drawBtn.disabled = false;
  drawBtn.innerText = 'Offer Draw';
});

socket.on('gameState', (room) => {
  const waitScreen = document.getElementById('waitScreen');
  const gameArea = document.getElementById('gameArea');

  if (typeof room.spectatorCount === 'number') {
    document.getElementById('spectatorCount').innerText = room.spectatorCount;
  }

  if (room.players.length < 2) {
    waitScreen.style.display = 'block';
    gameArea.style.display = 'none';
    document.getElementById('status').innerText = 'Waiting for opponent...';
    return;
  }

  waitScreen.style.display = 'none';
  gameArea.style.display = 'flex';
  syncTurnClock(room.remainingMs, room.turn);

  document.getElementById('status').innerText =
    `You: ${mySymbol || 'Spectator'} | Turn: ${room.turn}`;
  renderBoard(room.board, room.turn);
});

socket.on('gameOver', ({ reason, board }) => {
  gameEnded = true;
  localDeadline = null;
  activeTurnSymbol = null;
  resetResignUI();
  document.getElementById('drawPrompt').style.display = 'none';
  document.getElementById('resignBtn').disabled = true;
  document.getElementById('drawBtn').disabled = true;
  renderClockFromDeadline();
  renderBoard(board, null);
  document.getElementById('status').innerText = reason;
});

function renderBoard(board, currentTurn) {
  const boardDiv = document.getElementById('board');
  boardDiv.innerHTML = '';

  board.forEach((row, r) => {
    row.forEach((cell, c) => {
      const div = document.createElement('div');
      div.className = 'cell';
      div.innerText = cell || '';
      if (cell === 'X') div.style.color = 'var(--x-color)';
      if (cell === 'O') div.style.color = 'var(--o-color)';

      div.onclick = () => {
        if (!gameEnded && currentRoom && mySymbol === currentTurn && !cell) {
          socket.emit('makeMove', { roomCode: currentRoom, row: r, col: c });
        }
      };

      boardDiv.appendChild(div);
    });
  });
}