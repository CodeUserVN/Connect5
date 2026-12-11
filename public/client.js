const socket = io();
const $ = id => document.getElementById(id);

const BOARD_SIZE = 20;
let currentMode = '';
let localBoard = Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null));
let localTurn = 'X';
let localGameEnded = false;
let localLastMove = null;

let currentRoom = '';
let pendingSpectateRoom = '';
let mySymbol = '';
let onlineGameEnded = false;
let localDeadline = null;
let activeTurnSymbol = null;
let onlineLastMove = null;
let onlineMoves = [];
let onlineGameResultText = '';
let replayMode = false;
let replayMoves = [];
let replayIndex = 0;
let replayInterval = null;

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
    $('roomInput').style.display = 'none';
    $('joinOnlineBtn').style.display = 'none';
    $('timerPanel').style.display = 'none';
    $('matchActions').style.display = 'flex';
    $('resignArea').style.display = 'none';
    $('drawBtn').style.display = 'none';
    $('localRestartBtn').style.display = 'inline-block';
    startLocalGame();
  } else {
    $('pingBar').style.display = 'flex';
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
  resetReplayUI();
  if (currentMode === 'online' && currentRoom) {
    socket.emit('cancelWait', currentRoom);
  }
  currentMode = '';
  currentRoom = '';
  mySymbol = '';
  localLastMove = null;
  onlineLastMove = null;
  $('modeSelect').style.display = 'flex';
  $('controls').style.display = 'none';
  $('pingBar').style.display = 'none';
  $('gameArea').style.display = 'none';
  $('waitScreen').style.display = 'none';
  $('spectatePrompt').style.display = 'none';
  $('status').innerText = 'Select a game mode above';
}

function startLocalGame() {
  localBoard = Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null));
  localTurn = 'X';
  localGameEnded = false;
  localLastMove = null;
  $('status').innerText = "Player X's Turn";
  $('gameArea').style.display = 'flex';
  renderLocalBoard();
}

function makeLocalMove(r, c) {
  if (localGameEnded || localBoard[r][c]) return;

  localBoard[r][c] = localTurn;
  localLastMove = { row: r, col: c };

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

      if (
        localLastMove &&
        localLastMove.row === r &&
        localLastMove.col === c
      ) {
        div.classList.add('last-move');
      }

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

      while (
        nr >= 0 &&
        nr < BOARD_SIZE &&
        nc >= 0 &&
        nc < BOARD_SIZE &&
        board[nr][nc] === sym
      ) {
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

  const secs = Math.ceil(
    Math.max(0, localDeadline - Date.now()) / 1000
  );

  const isMyTurn = activeTurnSymbol === bottomSymbol;

  $('myTime').innerText = `${isMyTurn ? secs : 30}s`;
  $('oppTime').innerText = `${!isMyTurn ? secs : 30}s`;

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
  if (currentMode !== 'online' || !currentRoom || !mySymbol) return;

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

function stopReplayPlayback() {
  if (replayInterval) {
    clearInterval(replayInterval);
    replayInterval = null;
  }
  $('replayPlayBtn').innerText = '▶';
}

function resetReplayUI() {
  stopReplayPlayback();
  replayMode = false;
  replayMoves = [];
  replayIndex = 0;
  $('replayControls').style.display = 'none';
  $('replayBtn').style.display = 'none';
  $('replayBtn').innerText = 'Replay';
}

function toggleReplay() {
  if (!replayMode) {
    replayMode = true;
    replayMoves = onlineMoves.slice();
    replayIndex = 0;
    $('replayBtn').innerText = 'Exit Replay';
    $('replayControls').style.display = 'flex';
    renderReplayBoard();
    return;
  }

  resetReplayUI();
  $('replayBtn').style.display = 'inline-block';
  renderOnlineBoard(
    replayMovesToBoard(onlineMoves.length, onlineMoves),
    null,
    onlineLastMove
  );
  $('status').innerText = onlineGameResultText;
}

function replayMovesToBoard(moveCount, moves = replayMoves) {
  const board = Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null));
  moves.slice(0, moveCount).forEach(({ row, col, symbol }) => {
    board[row][col] = symbol;
  });
  return board;
}

function renderReplayBoard() {
  const moves = replayMoves.slice(0, replayIndex);
  const lastMove = moves.length ? moves[moves.length - 1] : null;
  renderOnlineBoard(replayMovesToBoard(replayIndex), null, lastMove);
  $('status').innerText = `Replay: ${replayIndex} / ${replayMoves.length} moves`;
}

function setReplayPosition(position) {
  if (!replayMode) return;
  stopReplayPlayback();
  replayIndex = Math.max(0, Math.min(replayMoves.length, position));
  renderReplayBoard();
}

function undoReplayToStart() {
  setReplayPosition(0);
}

function undoReplayOne() {
  setReplayPosition(replayIndex - 1);
}

function playReplayOne() {
  setReplayPosition(replayIndex + 1);
}

function skipReplayToEnd() {
  setReplayPosition(replayMoves.length);
}

function toggleReplayPlayback() {
  if (!replayMode) return;
  if (replayInterval) {
    stopReplayPlayback();
    return;
  }
  if (replayIndex >= replayMoves.length) return;

  $('replayPlayBtn').innerText = '❚❚';
  replayInterval = setInterval(() => {
    replayIndex++;
    renderReplayBoard();
    if (replayIndex >= replayMoves.length) {
      stopReplayPlayback();
    }
  }, 1000);
}

function joinOnline() {
  resetReplayUI();
  pendingSpectateRoom = '';
  onlineGameEnded = false;
  localDeadline = activeTurnSymbol = null;
  onlineLastMove = null;
  onlineMoves = [];
  onlineGameResultText = '';

  resetResignUI();
  $('spectatePrompt').style.display = 'none';
  $('drawPrompt').style.display = 'none';
  $('drawBtn').disabled = false;
  $('drawBtn').style.display = 'inline-block';
  $('drawBtn').innerText = 'Offer Draw';
  $('resignBtn').disabled = false;
  $('spectatorCount').innerText = '0';

  socket.emit('joinRoom', {
    roomCode: $('roomInput').value.trim(),
    asSpectator: false
  });
}

function confirmSpectate(accepted) {
  $('spectatePrompt').style.display = 'none';

  if (accepted && pendingSpectateRoom) {
    currentRoom = pendingSpectateRoom;
    onlineLastMove = null;
    onlineMoves = [];
    onlineGameEnded = false;
    onlineGameResultText = '';
    resetReplayUI();
    socket.emit('joinRoom', {
      roomCode: currentRoom,
      asSpectator: true
    });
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
  onlineLastMove = null;

  $('roomInput').value = '';
  $('waitScreen').style.display = 'none';
  $('status').innerText = 'Enter a room code or click Join Online Game to create one';
  $('myPing').innerText = $('oppPing').innerText = '--';
  $('spectatorCount').innerText = '0';
}

function askResign() {
  if (!onlineGameEnded && currentRoom && mySymbol) {
    $('resignBtn').style.display = 'none';
    $('resignConfirmBox').style.display = 'flex';
  }
}

function cancelResign() {
  resetResignUI();
}

function confirmResign() {
  resetResignUI();

  if (!onlineGameEnded && currentRoom && mySymbol) {
    socket.emit('resign', currentRoom);
  }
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

  if (currentRoom) {
    socket.emit('respondDraw', {
      roomCode: currentRoom,
      accepted
    });
  }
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

socket.on('spectatorUpdate', count => {
  $('spectatorCount').innerText = count;
});

socket.on('pingUpdate', players => {
  if (currentMode !== 'online') return;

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

socket.on('timerUpdate', ({ remainingMs, turn }) => {
  if (currentMode === 'online') {
    syncTurn(remainingMs, turn);
  }
});

socket.on('drawOffered', () => {
  if (currentMode === 'online' && !onlineGameEnded && mySymbol) {
    $('drawPrompt').style.display = 'block';
  }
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
  $('gameArea').style.display = 'flex';

  syncTurn(room.remainingMs, room.turn);

  $('status').innerText = `You: ${mySymbol || 'Spectator'} | Turn: ${room.turn}`;

  onlineLastMove = room.lastMove || null;
  onlineMoves = room.moves || onlineMoves;
  renderOnlineBoard(room.board, room.turn, onlineLastMove);
});

socket.on('gameOver', ({ reason, board, lastMove, moves }) => {
  if (currentMode !== 'online') return;

  resetReplayUI();
  onlineGameEnded = true;
  localDeadline = activeTurnSymbol = null;
  onlineLastMove = lastMove || onlineLastMove;
  onlineMoves = moves || onlineMoves;
  onlineGameResultText = reason;

  resetResignUI();
  $('drawPrompt').style.display = 'none';
  $('resignBtn').style.display = 'none';
  $('replayBtn').style.display = mySymbol ? 'inline-block' : 'none';
  $('drawBtn').style.display = 'none';
  $('resignBtn').disabled = $('drawBtn').disabled = true;

  renderClock();
  renderOnlineBoard(board, null, onlineLastMove);

  $('status').innerText = reason;
});

function renderOnlineBoard(board, currentTurn, lastMove = null) {
  const boardDiv = $('board');
  boardDiv.innerHTML = '';

  board.forEach((row, r) => {
    row.forEach((cell, c) => {
      const div = document.createElement('div');
      div.className = 'cell';
      div.innerText = cell || '';

      if (cell) {
        div.style.color = `var(--${cell.toLowerCase()})`;
      }

      if (
        lastMove &&
        lastMove.row === r &&
        lastMove.col === c
      ) {
        div.classList.add('last-move');
      }

      div.onclick = () => {
        if (
          !onlineGameEnded &&
          currentRoom &&
          mySymbol === currentTurn &&
          !cell
        ) {
          socket.emit('makeMove', {
            roomCode: currentRoom,
            row: r,
            col: c
          });
        }
      };

      boardDiv.appendChild(div);
    });
  });
}
