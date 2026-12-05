const socket = io();
const $ = id => document.getElementById(id);

const BOARD_SIZE = 20;
let currentMode = ''; 
let localBoard = Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null));
let localTurn = 'X';
let localGameEnded = false;

let currentRoom = '';
let pendingSpectateRoom = '';
let mySymbol = '';
let onlineGameEnded = false;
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

function setMode(mode) {
  currentMode = mode;
  $('modeSelect').style.display = 'none';
  $('controls').style.display = 'flex';

  if (mode === 'local') {
    $('pingBar').style.display = 'none';
    $('spectatorPingBar').style.display = 'none';
    $('roomInput').style.display = 'none';
    $('joinOnlineBtn').style.display = 'none';
    $('timerPanel').style.display = 'none';
    $('matchActions').style.display = 'flex';
    $('resignArea').style.display = 'none';
    $('drawBtn').style.display = 'none';
    $('localRestartBtn').style.display = 'inline-block';
    startLocalGame();
  } else {
    $('roomInput').style.display = 'inline-block';
    $('joinOnlineBtn').style.display = 'inline-block';
    $('timerPanel').style.display = 'flex';
    $('matchActions').style.display = 'flex';
    $('resignArea').style.display = 'flex';
    $('resignBtn').style.display = 'inline-block';
    $('drawBtn').style.display = 'inline-block';
    $('localRestartBtn').style.display = 'none';
    $('gameArea').style.display = 'none';
    $('status').innerText = 'Enter a room code or click Join Online Game to create one';
  }
}

function backToMenu() {
  if (currentMode === 'online' && currentRoom) {
    socket.emit('cancelWait', currentRoom);
  }
  currentMode = '';
  currentRoom = '';
  mySymbol = '';
  $('modeSelect').style.display = 'flex';
  $('controls').style.display = 'none';
  $('pingBar').style.display = 'none';
  $('spectatorPingBar').style.display = 'none';
  $('gameArea').style.display = 'none';
  $('waitScreen').style.display = 'none';
  $('spectatePrompt').style.display = 'none';
  $('status').innerText = 'Select a game mode above';
}

function startLocalGame() {
  localBoard = Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null));
  localTurn = 'X';
  localGameEnded = false;
  $('status').innerText = "Player X's Turn";
  $('gameArea').style.display = 'flex';
  renderLocalBoard();
}

function makeLocalMove(r, c) {
  if (localGameEnded || localBoard[r][c]) return;

  localBoard[r][c] = localTurn;

  if (checkWinCondition(localBoard, r, c, localTurn)) {
    localGameEnded = true;
    $('status').innerText = `Player ${localTurn} Wins! 🎉`;
    renderLocalBoard();
    return;
  }

  if (localBoard.every(row => row.every(cell => cell !== null))) {
    localGameEnded = true;
    $('status').innerText = "It's a Draw! 🤝";
    renderLocalBoard();
    return;
  }

  localTurn = localTurn === 'X' ? 'O' : 'X';
  $('status').innerText = `Player ${localTurn}'s Turn`;
  renderLocalBoard();
}

function renderLocalBoard() {
  const boardDiv = $('board');
  boardDiv.innerHTML = '';

  localBoard.forEach((row, r) => {
    row.forEach((cell, c) => {
      const div = document.createElement('div');
      div.className = 'cell';
      div.innerText = cell || '';
      if (cell === 'X') div.style.color = 'var(--x)';
      if (cell === 'O') div.style.color = 'var(--o)';
      div.onclick = () => makeLocalMove(r, c);
      boardDiv.appendChild(div);
    });
  });
}

function checkWinCondition(board, r, c, sym) {
  const directions = [[0, 1], [1, 0], [1, 1], [1, -1]];
  return directions.some(([dr, dc]) => {
    let count = 1;
    for (const step of [1, -1]) {
      let nr = r + dr * step;
      let nc = c + dc * step;
      while (nr >= 0 && nr < BOARD_SIZE && nc >= 0 && nc < BOARD_SIZE && board[nr][nc] === sym) {
        count++;
        nr += dr * step;
        nc += dc * step;
      }
    }
    return count >= 5;
  });
}

function renderClock() {
  if (currentMode !== 'online') return;
  const isSpec = !mySymbol;
  const bottomSymbol = isSpec ? 'X' : mySymbol;

  $('timerLabelTop').innerText = isSpec ? 'Player O' : 'Opponent';
  $('timerLabelBottom').innerText = isSpec ? 'Player X' : 'You';

  const bBox = $('myTimerBox');
  const tBox = $('oppTimerBox');

  if (onlineGameEnded || !localDeadline || !activeTurnSymbol) {
    bBox.className = tBox.className = 'timer-box';
    return;
  }

  const secs = Math.ceil(Math.max(0, localDeadline - Date.now()) / 1000);
  const isMyTurn = activeTurnSymbol === bottomSymbol;

  $('myTime').innerText = `${isMyTurn ? secs : 30}s`;
  $('oppTime').innerText = `${!isMyTurn ? secs : 30}s`;

  bBox.className = `timer-box ${isMyTurn ? 'active-timer' : ''} ${isMyTurn && secs <= 5 ? 'low-time' : ''}`;
  tBox.className = `timer-box ${!isMyTurn ? 'active-timer' : ''} ${!isMyTurn && secs <= 5 ? 'low-time' : ''}`;
}

setInterval(renderClock, 100);

setInterval(() => {
  if (currentMode !== 'online' || !currentRoom) return;
  const start = Date.now();
  socket.emit('pingCheck', () => {
    const ms = Date.now() - start;
    if (mySymbol) {
      $('myPing').innerText = ms;
      socket.emit('updatePing', { roomCode: currentRoom, ping: ms });
    } else {
      $('specPing').innerText = ms;
    }
  });
}, 1000);

function resetResignUI() {
  $('resignBtn').style.display = 'inline-block';
  $('resignConfirmBox').style.display = 'none';
}

function joinOnline() {
  pendingSpectateRoom = '';
  onlineGameEnded = false;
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
    $('status').innerText = 'Enter a room code or click Join Online Game to create one';
  }
  pendingSpectateRoom = '';
}

function cancelWait() {
  if (currentRoom) socket.emit('cancelWait', currentRoom);
  currentRoom = mySymbol = '';
  localDeadline = activeTurnSymbol = null;

  $('roomInput').value = '';
  $('waitScreen').style.display = 'none';
  $('spectatePrompt').style.display = 'none';
  $('pingBar').style.display = 'none';
  $('spectatorPingBar').style.display = 'none';
  $('status').innerText = 'Enter a room code or click Join Online Game to create one';
  $('myPing').innerText = $('oppPing').innerText = $('specPing').innerText = '--';
  $('spectatorCount').innerText = '0';
}

function askResign() {
  if (!onlineGameEnded && currentRoom && mySymbol) {
    $('resignBtn').style.display = 'none';
    $('resignConfirmBox').style.display = 'flex';
  }
}

function cancelResign() { resetResignUI(); }

function confirmResign() {
  resetResignUI();
  if (!onlineGameEnded && currentRoom && mySymbol) socket.emit('resign', currentRoom);
}

function offerDraw() {
  if (!onlineGameEnded && currentRoom && mySymbol) {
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
  $('waitScreen').style.display = 'none';
  $('gameArea').style.display = 'none';
  $('spectatePrompt').style.display = 'block';
  $('status').innerText = 'Room is full';
});

socket.on('playerAssigned', ({ symbol, roomCode }) => {
  currentRoom = roomCode || $('roomInput').value.trim();
  $('roomInput').value = currentRoom;
  mySymbol = symbol || '';
  
  // If spectator, hide resign/draw match actions
  if (mySymbol) {
    $('matchActions').style.display = 'flex';
    $('pingBar').style.display = 'flex';
    $('spectatorPingBar').style.display = 'none';
  } else {
    $('matchActions').style.display = 'none';
    $('pingBar').style.display = 'none';
    $('spectatorPingBar').style.display = 'flex';
  }

  renderClock();
});

socket.on('spectatorUpdate', count => $('spectatorCount').innerText = count);

socket.on('pingUpdate', players => {
  if (currentMode !== 'online' || !mySymbol) return;
  $('pingLabel1').innerText = 'Your Ping';
  $('pingLabel2').innerText = 'Opponent';
  const me = players.find(p => p.id === socket.id);
  const opp = players.find(p => p.id !== socket.id);
  $('myPing').innerText = me?.ping ?? '--';
  $('oppPing').innerText = opp?.ping ?? '--';
});

socket.on('timerUpdate', ({ remainingMs, turn }) => {
  if (currentMode === 'online') syncTurn(remainingMs, turn);
});

socket.on('drawOffered', () => {
  if (currentMode === 'online' && !onlineGameEnded && mySymbol) $('drawPrompt').style.display = 'block';
});

socket.on('drawDeclined', () => {
  $('drawBtn').disabled = false;
  $('drawBtn').innerText = 'Offer Draw';
});

socket.on('gameState', room => {
  if (currentMode !== 'online') return;
  $('spectatorCount').innerText = room.spectatorCount ?? 0;

  if (room.players.length < 2) {
    $('waitScreen').style.display = 'block';
    $('gameArea').style.display = 'none';
    $('status').innerText = 'Waiting for opponent...';
    return;
  }

  $('waitScreen').style.display = 'none';
  $('spectatePrompt').style.display = 'none';
  $('gameArea').style.display = 'flex';
  syncTurn(room.remainingMs, room.turn);
  
  if (mySymbol) {
    $('status').innerText = `You: ${mySymbol} | Turn: ${room.turn}`;
  } else {
    $('status').innerText = `Spectating | Turn: ${room.turn}`;
  }
  
  renderOnlineBoard(room.board, room.turn);
});

socket.on('gameOver', ({ reason, board }) => {
  if (currentMode !== 'online') return;
  onlineGameEnded = true;
  localDeadline = activeTurnSymbol = null;
  resetResignUI();
  $('drawPrompt').style.display = 'none';
  $('resignBtn').disabled = $('drawBtn').disabled = true;
  renderClock();
  renderOnlineBoard(board, null);
  $('status').innerText = reason;
});

function renderOnlineBoard(board, currentTurn) {
  const boardDiv = $('board');
  boardDiv.innerHTML = '';

  board.forEach((row, r) => {
    row.forEach((cell, c) => {
      const div = document.createElement('div');
      div.className = 'cell';
      div.innerText = cell || '';
      if (cell) div.style.color = `var(--${cell.toLowerCase()})`;

      div.onclick = () => {
        if (!onlineGameEnded && currentRoom && mySymbol && mySymbol === currentTurn && !cell) {
          socket.emit('makeMove', { roomCode: currentRoom, row: r, col: c });
        }
      };
      boardDiv.appendChild(div);
    });
  });
}
