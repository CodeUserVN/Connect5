const socket = io();
const $ = id => document.getElementById(id);

let currentRoom = '';
let pendingSpectateRoom = '';
let mySymbol = '';
let gameEnded = false;
let localDeadline = null;
let activeTurnSymbol = null;

if (localStorage.getItem('theme') === 'dark') {
  document.body.classList.add('dark');
  $('themeBtn').innerText = '☀️ Light Mode';
}

function toggleTheme() {
  const isDark = document.body.classList.toggle('dark');
  localStorage.setItem('theme', isDark ? 'dark' : 'light');
  $('themeBtn').innerText = isDark ? '☀️ Light Mode' : '🌙 Dark Mode';
}

function renderClock() {
  const isSpec = !mySymbol;
  const bottomSymbol = isSpec ? 'X' : mySymbol;

  $('timerLabelTop').innerText = isSpec ? 'Player O' : 'Opponent';
  $('timerLabelBottom').innerText = isSpec ? 'Player X' : 'You';

  const bBox = $('myTimerBox');
  const tBox = $('oppTimerBox');

  if (gameEnded || !localDeadline || !activeTurnSymbol) {
    bBox.className = tBox.className = 'timer-box';
    return;
  }

  const secs = Math.ceil(Math.max(0, localDeadline - Date.now()) / 1000);
  const isMyTurn = activeTurnSymbol === bottomSymbol;

  $('myTime').innerText = `${isMyTurn ? secs : 20}s`;
  $('oppTime').innerText = `${!isMyTurn ? secs : 20}s`;

  bBox.className = `timer-box ${isMyTurn ? 'active-timer' : ''} ${isMyTurn && secs <= 5 ? 'low-time' : ''}`;
  tBox.className = `timer-box ${!isMyTurn ? 'active-timer' : ''} ${!isMyTurn && secs <= 5 ? 'low-time' : ''}`;
}

setInterval(renderClock, 100);

function syncTurn(ms, turn) {
  activeTurnSymbol = turn;
  localDeadline = turn ? Date.now() + ms : null;
  renderClock();
}

setInterval(() => {
  if (!currentRoom || !mySymbol) return;
  const start = Date.now();
  socket.emit('pingCheck', () => {
    const ms = Date.now() - start;
    $('myPing').innerText = ms;
    socket.emit('updatePing', { roomCode: currentRoom, ping: ms });
  });
}, 1000);

function resetResignUI() {
  $('resignBtn').style.display = 'inline-block';
  $('resignConfirmBox').style.display = 'none';
}

function join() {
  pendingSpectateRoom = '';
  gameEnded = false;
  localDeadline = activeTurnSymbol = null;

  resetResignUI();
  $('spectatePrompt').style.display = 'none';
  $('drawPrompt').style.display = 'none';
  $('drawBtn').disabled = false;
  $('drawBtn').innerText = 'Offer Draw';
  $('resignBtn').disabled = false;
  $('spectatorCount').innerText = '0';

  socket.emit('joinRoom', { roomCode: $('roomInput').value.trim(), asSpectator: false });
}

function confirmSpectate(accepted) {
  $('spectatePrompt').style.display = 'none';
  if (accepted && pendingSpectateRoom) {
    currentRoom = pendingSpectateRoom;
    socket.emit('joinRoom', { roomCode: currentRoom, asSpectator: true });
  } else {
    currentRoom = '';
    $('status').innerText = 'Enter a room code or click Join Game to create one';
  }
  pendingSpectateRoom = '';
}

function cancelWait() {
  if (currentRoom) socket.emit('cancelWait', currentRoom);
  currentRoom = mySymbol = '';
  localDeadline = activeTurnSymbol = null;

  $('roomInput').value = '';
  $('waitScreen').style.display = 'none';
  $('status').innerText = 'Enter a room code or click Join Game to create one';
  $('myPing').innerText = $('oppPing').innerText = '--';
  $('spectatorCount').innerText = '0';
}

function askResign() {
  if (!gameEnded && currentRoom && mySymbol) {
    $('resignBtn').style.display = 'none';
    $('resignConfirmBox').style.display = 'flex';
  }
}

function cancelResign() { resetResignUI(); }

function confirmResign() {
  resetResignUI();
  if (!gameEnded && currentRoom && mySymbol) socket.emit('resign', currentRoom);
}

function offerDraw() {
  if (!gameEnded && currentRoom && mySymbol) {
    $('drawBtn').disabled = true;
    $('drawBtn').innerText = 'Draw Sent...';
    socket.emit('offerDraw', currentRoom);
  }
}

function respondDraw(accepted) {
  $('drawPrompt').style.display = 'none';
  if (currentRoom) socket.emit('respondDraw', { roomCode: currentRoom, accepted });
}

socket.on('roomCodeGenerated', code => {
  currentRoom = code;
  $('roomInput').value = code;
});

socket.on('roomFullPrompt', code => {
  pendingSpectateRoom = code;
  $('waitScreen').style.display = $('gameArea').style.display = 'none';
  $('spectatePrompt').style.display = 'block';
  $('status').innerText = 'Room is full';
});

socket.on('playerAssigned', ({ symbol, roomCode }) => {
  currentRoom = roomCode || $('roomInput').value.trim();
  $('roomInput').value = currentRoom;
  mySymbol = symbol || '';
  $('matchActions').style.display = mySymbol ? 'flex' : 'none';
  renderClock();
});

socket.on('spectatorUpdate', count => $('spectatorCount').innerText = count);

socket.on('pingUpdate', players => {
  if (!mySymbol) {
    const pX = players.find(p => p.symbol === 'X');
    const pO = players.find(p => p.symbol === 'O');
    $('pingLabel1').innerText = 'Player X';
    $('pingLabel2').innerText = 'Player O';
    $('myPing').innerText = pX?.ping ?? '--';
    $('oppPing').innerText = pO?.ping ?? '--';
    return;
  }

  $('pingLabel1').innerText = 'Your Ping';
  $('pingLabel2').innerText = 'Opponent';
  const me = players.find(p => p.id === socket.id);
  const opp = players.find(p => p.id !== socket.id);
  $('myPing').innerText = me?.ping ?? '--';
  $('oppPing').innerText = opp?.ping ?? '--';
});

socket.on('timerUpdate', ({ remainingMs, turn }) => syncTurn(remainingMs, turn));
socket.on('drawOffered', () => { if (!gameEnded && mySymbol) $('drawPrompt').style.display = 'block'; });
socket.on('drawDeclined', () => {
  $('drawBtn').disabled = false;
  $('drawBtn').innerText = 'Offer Draw';
});

socket.on('gameState', room => {
  $('spectatorCount').innerText = room.spectatorCount ?? 0;

  if (room.players.length < 2) {
    $('waitScreen').style.display = 'block';
    $('gameArea').style.display = 'none';
    $('status').innerText = 'Waiting for opponent...';
    return;
  }

  $('waitScreen').style.display = 'none';
  $('gameArea').style.display = 'flex';
  syncTurn(room.remainingMs, room.turn);
  $('status').innerText = `You: ${mySymbol || 'Spectator'} | Turn: ${room.turn}`;
  renderBoard(room.board, room.turn);
});

socket.on('gameOver', ({ reason, board }) => {
  gameEnded = true;
  localDeadline = activeTurnSymbol = null;
  resetResignUI();
  $('drawPrompt').style.display = 'none';
  $('resignBtn').disabled = $('drawBtn').disabled = true;
  renderClock();
  renderBoard(board, null);
  $('status').innerText = reason;
});

function renderBoard(board, currentTurn) {
  const boardDiv = $('board');
  boardDiv.innerHTML = '';

  board.forEach((row, r) => {
    row.forEach((cell, c) => {
      const div = document.createElement('div');
      div.className = 'cell';
      div.innerText = cell || '';
      if (cell) div.style.color = `var(--${cell.toLowerCase()})`;

      div.onclick = () => {
        if (!gameEnded && currentRoom && mySymbol === currentTurn && !cell) {
          socket.emit('makeMove', { roomCode: currentRoom, row: r, col: c });
        }
      };
      boardDiv.appendChild(div);
    });
  });
}
