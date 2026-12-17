const socket = io();
const $ = id => document.getElementById(id);

const BOARD_SIZE = 20;
let currentUser = null;
let accountVersion = 0;
let currentMode = '';
let localBoard = Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null));
let localTurn = 'X';
let localGameEnded = false;
let localLastMove = null;

let currentRoom = '';
let pendingSpectateRoom = '';
let mySymbol = '';
let onlinePlayerNames = { X: 'Guest', O: 'Guest' };
let onlineGameEnded = false;
let localDeadline = null;
let activeTurnSymbol = null;
let turnDurationMs = null;
let playerTimesMs = null;
let playerTimesUpdatedAt = null;
let onlineLastMove = null;
let onlineWinningCells = [];
let onlineMoves = [];
let onlineGameResultText = '';
let replayMode = false;
let replayMoves = [];
let replayIndex = 0;
let replayInterval = null;
let signoutCountdownTimeout = null;
let adminSearchTimeout = null;
let adminSearchRequestId = 0;
let adminAccounts = [];
let adminAccountsPage = 1;
let adminAccountsTotalPages = 1;
let bannedPlayersRequestId = 0;
let friendsRequestId = 0;
let incomingFriendRequestCount = 0;
let roomInvitations = [];

function resetDeleteConfirmation() {
  $('deleteConfirmStep').style.display = 'none';
  $('deleteCredentialsForm').style.display = 'none';
  $('deleteCredentialsForm').reset();
  $('deleteMessage').innerText = '';
}

function resetSignoutConfirmation() {
  clearTimeout(signoutCountdownTimeout);
  signoutCountdownTimeout = null;
  $('signoutBtn').style.display = 'inline-block';
  $('signoutConfirmStep').style.display = 'none';
  $('confirmSignoutBtn').disabled = false;
  $('confirmSignoutBtn').innerText = 'Yes';
  $('cancelSignoutBtn').disabled = false;
  $('signoutPrompt').innerText = 'Sure?';
  $('signoutMessage').innerText = '';
}

function clearChat() {
  $('chatMessages').replaceChildren();
  $('chatInput').value = '';
}

function appendChatMessage({ senderName, senderSymbol, message }) {
  const entry = document.createElement('div');
  entry.className = 'chat-message';
  if (senderSymbol && senderSymbol === mySymbol) entry.classList.add('own-message');

  const author = document.createElement('span');
  author.className = 'chat-author';
  author.textContent = senderSymbol
    ? `${senderName} (${senderSymbol}):`
    : `${senderName}:`;

  const text = document.createElement('span');
  text.textContent = message;
  entry.append(author, text);
  $('chatMessages').appendChild(entry);
  while ($('chatMessages').childElementCount > 100) {
    $('chatMessages').firstElementChild.remove();
  }
  $('chatMessages').scrollTop = $('chatMessages').scrollHeight;
}

function closeAdminPanel() {
  clearTimeout(adminSearchTimeout);
  adminSearchTimeout = null;
  adminSearchRequestId++;
  $('adminPanel').style.display = 'none';
  $('adminToggleBtn').setAttribute('aria-expanded', 'false');
}

function closeBannedPlayersPanel() {
  bannedPlayersRequestId++;
  $('bannedPlayersPanel').style.display = 'none';
  $('bannedPlayersToggleBtn').setAttribute('aria-expanded', 'false');
}

function closeFriendsPanel() {
  friendsRequestId++;
  $('friendsPanel').style.display = 'none';
  $('friendsToggleBtn').setAttribute('aria-expanded', 'false');
}

function closeInvitationPanel() {
  $('invitationPanel').style.display = 'none';
  $('invitationToggleBtn').setAttribute('aria-expanded', 'false');
}

function renderAdminAccounts(accounts) {
  $('adminResults').replaceChildren();

  accounts.forEach(account => {
    const row = document.createElement('div');
    row.className = 'admin-account';
    row.setAttribute('role', 'listitem');

    const identity = document.createElement('div');
    identity.className = 'admin-account-identity';
    const displayName = document.createElement('strong');
    displayName.textContent = account.displayName;
    const username = document.createElement('span');
    username.textContent = `@${account.username}`;
    identity.append(displayName, username);
    if (account.banned) {
      const banned = document.createElement('span');
      banned.className = 'admin-account-banned';
      banned.textContent = 'Banned';
      identity.append(banned);
    }

    const rating = document.createElement('div');
    rating.className = 'admin-account-rating';
    const points = document.createElement('span');
    points.className = 'admin-account-rating-value';
    points.textContent = `(Elo: ${account.rating})`;
    if (currentUser?.isAdmin) {
      points.classList.add('admin-account-rating-editable');
      points.setAttribute('role', 'button');
      points.tabIndex = 0;
      points.setAttribute('aria-label', `Edit Elo for @${account.username}`);
      points.addEventListener('click', () => beginAdminRatingEdit(account, rating));
      points.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          beginAdminRatingEdit(account, rating);
        }
      });
    }
    const actions = document.createElement('div');
    actions.className = 'admin-account-actions';
    if (currentUser?.isAdmin && !account.isAdmin) {
      const ban = document.createElement('button');
      ban.type = 'button';
      ban.textContent = account.banned ? 'Unban' : 'Ban';
      ban.setAttribute('aria-label', `${account.banned ? 'Unban' : 'Ban'} @${account.username}`);
      if (!account.banned) ban.classList.add('danger-btn');
      ban.addEventListener('click', () => {
        beginAdminBanConfirmation(
          account,
          actions,
          !account.banned,
          () => renderAdminAccounts(adminAccounts)
        );
      });
      actions.append(ban);
    }
    if (account.username.toLowerCase() !== currentUser?.username.toLowerCase()) {
      appendFriendAction(actions, account);
    }
    rating.append(points, actions);

    row.append(identity, rating);
    $('adminResults').appendChild(row);
  });
}

function appendFriendAction(actions, account) {
  if (account.banned && account.friendStatus === 'none') return;

  const action = {
    none: { label: 'Add Friend', type: 'request' },
    outgoing: { label: 'Cancel Request', type: 'cancel' },
    incoming: { label: 'View Request', type: 'view' },
    friends: { label: 'Unfriend', type: 'unfriend' }
  }[account.friendStatus];
  if (!action) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = action.label;
  if (action.type === 'request') button.classList.add('accept-btn');
  if (action.type === 'unfriend') button.classList.add('danger-btn');
  button.addEventListener('click', () => {
    if (action.type === 'view') {
      openFriendsPanel();
      return;
    }
    if (action.type === 'unfriend') {
      beginUnfriendConfirmation(account, actions, () => renderAdminAccounts(adminAccounts));
      return;
    }
    changeFriendship(account.id, action.type, button);
  });
  actions.append(button);
}

function renderFriendEntry(account, category) {
  const row = document.createElement('div');
  row.className = 'admin-account';
  row.setAttribute('role', 'listitem');

  const identity = document.createElement('div');
  identity.className = 'admin-account-identity';
  const displayName = document.createElement('strong');
  displayName.textContent = account.displayName;
  const username = document.createElement('span');
  username.textContent = `@${account.username}`;
  identity.append(displayName, username);

  const rating = document.createElement('span');
  rating.className = 'admin-account-rating-value';
  rating.textContent = `(Elo: ${account.rating})`;

  const actions = document.createElement('div');
  actions.className = 'admin-account-actions';
  const addActionButton = (label, action, className = '') => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (className) button.classList.add(className);
    button.addEventListener('click', () => changeFriendship(account.id, action, button));
    actions.append(button);
  };

  if (category === 'incoming') {
    addActionButton('Accept', 'accept', 'accept-btn');
    addActionButton('Decline', 'decline', 'danger-btn');
  } else if (category === 'outgoing') {
    addActionButton('Cancel Request', 'cancel');
  } else {
    if (currentMode === 'online' && currentRoom && mySymbol && !onlineGameEnded) {
      const invite = document.createElement('button');
      invite.type = 'button';
      invite.textContent = 'Invite';
      invite.classList.add('invite-btn');
      invite.addEventListener('click', () => {
        invite.disabled = true;
        socket.emit('inviteFriend', { friendId: account.id, roomCode: currentRoom }, result => {
          if (!result?.ok) {
            window.alert(result?.error || 'Could not send the room invitation.');
            invite.disabled = false;
            return;
          }
          invite.textContent = 'Invited';
        });
      });
      actions.append(invite);
    }

    const unfriend = document.createElement('button');
    unfriend.type = 'button';
    unfriend.textContent = 'Unfriend';
    unfriend.classList.add('danger-btn');
    unfriend.addEventListener('click', () =>
      beginUnfriendConfirmation(account, actions, loadFriends)
    );
    actions.append(unfriend);
  }

  const detail = document.createElement('div');
  detail.className = 'admin-account-rating';
  detail.append(rating, actions);
  row.append(identity, detail);
  const target = category === 'friend' ? $('friendResults') : $('friendRequestResults');
  target.appendChild(row);
}

function renderFriends(result) {
  $('friendRequestResults').replaceChildren();
  $('friendResults').replaceChildren();
  result.incomingRequests.forEach(account => renderFriendEntry(account, 'incoming'));
  result.sentRequests.forEach(account => renderFriendEntry(account, 'outgoing'));
  result.friends.forEach(account => renderFriendEntry(account, 'friend'));
  if (!result.incomingRequests.length && !result.sentRequests.length) {
    const emptyState = document.createElement('p');
    emptyState.className = 'panel-empty-state';
    emptyState.textContent = 'No friend requests.';
    $('friendRequestResults').appendChild(emptyState);
  }
  if (!result.friends.length) {
    const emptyState = document.createElement('p');
    emptyState.className = 'panel-empty-state';
    emptyState.textContent = 'No friends yet.';
    $('friendResults').appendChild(emptyState);
  }

  $('friendRequestCount').innerText = result.incomingRequests.length + result.sentRequests.length;
  $('friendCount').innerText = result.friends.length;
  updateIncomingFriendRequestCount(result.incomingRequests.length);
}

function updateIncomingFriendRequestCount(incomingCount) {
  incomingFriendRequestCount = incomingCount;
  $('acceptAllFriendRequestsBtn').disabled = incomingCount === 0;
  $('declineAllFriendRequestsBtn').disabled = incomingCount === 0;
  $('friendRequestBadge').style.display = incomingCount ? 'block' : 'none';
  $('friendsToggleBtn').setAttribute(
    'aria-label',
    incomingCount
      ? `Friends, ${incomingCount} incoming friend request${incomingCount === 1 ? '' : 's'}`
      : 'Friends'
  );
}

async function loadFriends() {
  const requestId = ++friendsRequestId;
  try {
    const response = await fetch('/api/friends');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load friends.');
    if (requestId !== friendsRequestId) return;
    renderFriends(result);
  } catch (error) {
    if (requestId !== friendsRequestId) return;
    if ($('friendsPanel').style.display !== 'none') window.alert(error.message);
    else console.error('Could not load friends:', error);
  }
}

function renderInvitations(invitations) {
  roomInvitations = Array.isArray(invitations) ? invitations : [];
  $('invitationBadge').style.display = roomInvitations.length ? 'block' : 'none';
  $('invitationToggleBtn').setAttribute(
    'aria-label',
    roomInvitations.length
      ? `Invitations, ${roomInvitations.length} pending`
      : 'Invitations'
  );
  $('invitationResults').replaceChildren();
  if (!roomInvitations.length) {
    const emptyState = document.createElement('p');
    emptyState.className = 'panel-empty-state';
    emptyState.textContent = 'No room invitations.';
    $('invitationResults').appendChild(emptyState);
  }

  roomInvitations.forEach(invitation => {
    const row = document.createElement('div');
    row.className = 'admin-account';
    row.setAttribute('role', 'listitem');

    const identity = document.createElement('div');
    identity.className = 'admin-account-identity';
    const sender = document.createElement('strong');
    sender.textContent = invitation.senderDisplayName;
    const room = document.createElement('span');
    room.textContent = `@${invitation.senderUsername} · Room ${invitation.roomCode}`;
    identity.append(sender, room);

    const join = document.createElement('button');
    join.type = 'button';
    join.textContent = 'Join';
    join.addEventListener('click', () => {
      if (currentMode === 'online' && currentRoom) {
        window.alert('Leave your current room before joining an invitation.');
        return;
      }
      if (currentMode !== 'online') setMode('online');
      $('roomInput').value = invitation.roomCode;
      updateGameTimeSetting();
      joinOnline();
      closeInvitationPanel();
    });

    row.append(identity, join);
    $('invitationResults').appendChild(row);
  });
}

function requestRoomInvitations() {
  socket.emit('requestInvitations');
}

function openFriendsPanel() {
  closeAdminPanel();
  closeBannedPlayersPanel();
  closeInvitationPanel();
  $('friendsPanel').style.display = 'block';
  $('friendsToggleBtn').setAttribute('aria-expanded', 'true');
  loadFriends();
}

async function changeFriendship(userId, action, button) {
  const endpoint = {
    request: { path: '/request', method: 'POST' },
    cancel: { path: '/request', method: 'DELETE' },
    accept: { path: '/accept', method: 'POST' },
    decline: { path: '/decline', method: 'POST' },
    unfriend: { path: '', method: 'DELETE' }
  }[action];
  button.disabled = true;
  try {
    const response = await fetch(
      `/api/friends/${encodeURIComponent(userId)}${endpoint.path}`,
      { method: endpoint.method }
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update friend status.');

    if ($('adminPanel').style.display !== 'none') {
      searchAdminAccounts(adminAccountsPage);
    }
    if ($('friendsPanel').style.display !== 'none') {
      await loadFriends();
    }
  } catch (error) {
    window.alert(error.message);
    button.disabled = false;
  }
}

async function updateAllFriendRequests(action) {
  const buttons = [
    $('acceptAllFriendRequestsBtn'),
    $('declineAllFriendRequestsBtn')
  ];
  buttons.forEach(button => { button.disabled = true; });

  try {
    const response = await fetch('/api/friends/requests/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update friend requests.');

    updateIncomingFriendRequestCount(
      Math.max(0, incomingFriendRequestCount - result.updated)
    );
    await loadFriends();
  } catch (error) {
    window.alert(error.message);
    buttons.forEach(button => {
      button.disabled = incomingFriendRequestCount === 0;
    });
  }
}

function updateAdminPagination(page, totalPages) {
  adminAccountsPage = page;
  adminAccountsTotalPages = totalPages;
  $('adminPagination').style.display = totalPages > 1 ? 'flex' : 'none';
  $('adminPageLabel').textContent = `Page ${page} of ${totalPages}`;
  $('adminPreviousPageBtn').disabled = page <= 1;
  $('adminNextPageBtn').disabled = page >= totalPages;
}

function beginAdminBanConfirmation(account, actions, banned, onCancel) {
  const prompt = document.createElement('span');
  prompt.textContent = 'Sure?';

  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.textContent = 'Yes';
  if (banned) confirm.classList.add('danger-btn');
  confirm.setAttribute('aria-label', `Confirm ${banned ? 'ban' : 'unban'} for @${account.username}`);
  confirm.addEventListener('click', () => changeAdminBan(account, banned, confirm));

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'No';
  cancel.addEventListener('click', onCancel);

  actions.replaceChildren(prompt, confirm, cancel);
  confirm.focus();
}

function beginUnfriendConfirmation(account, actions, onCancel) {
  const prompt = document.createElement('span');
  prompt.textContent = 'Sure?';

  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.textContent = 'Yes';
  confirm.classList.add('danger-btn');
  confirm.setAttribute('aria-label', `Confirm unfriend for @${account.username}`);
  confirm.addEventListener('click', () => changeFriendship(account.id, 'unfriend', confirm));

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'No';
  cancel.addEventListener('click', onCancel);

  actions.replaceChildren(prompt, confirm, cancel);
  confirm.focus();
}

function renderBannedPlayers(accounts) {
  $('bannedPlayersResults').replaceChildren();
  accounts.forEach(account => {
    const row = document.createElement('div');
    row.className = 'admin-account';
    row.setAttribute('role', 'listitem');

    const identity = document.createElement('div');
    identity.className = 'admin-account-identity';
    const displayName = document.createElement('strong');
    displayName.textContent = account.displayName;
    const username = document.createElement('span');
    username.textContent = `@${account.username}`;
    identity.append(displayName, username);

    const actions = document.createElement('div');
    actions.className = 'admin-account-actions';
    const unban = document.createElement('button');
    unban.type = 'button';
    unban.textContent = 'Unban';
    unban.setAttribute('aria-label', `Unban @${account.username}`);
    unban.addEventListener('click', () => beginAdminBanConfirmation(
      account,
      actions,
      false,
      () => renderBannedPlayers(accounts)
    ));
    actions.append(unban);
    row.append(identity, actions);
    $('bannedPlayersResults').appendChild(row);
  });
}

async function loadBannedPlayers() {
  const requestId = ++bannedPlayersRequestId;
  $('bannedPlayersMessage').innerText = 'Loading...';
  try {
    const response = await fetch('/api/admin/banned-users');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load banned accounts.');
    if (requestId !== bannedPlayersRequestId) return;
    renderBannedPlayers(result.users);
    $('bannedPlayersMessage').innerText = result.users.length
      ? `${result.users.length} banned account${result.users.length === 1 ? '' : 's'}.`
      : 'There are no banned accounts.';
  } catch (error) {
    if (requestId !== bannedPlayersRequestId) return;
    renderBannedPlayers([]);
    $('bannedPlayersMessage').innerText = '';
    window.alert(error.message);
  }
}

function beginAdminRatingEdit(account, container) {
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '0';
  input.max = '10000';
  input.step = '0.1';
  input.value = account.rating;
  input.setAttribute('aria-label', `New Elo for @${account.username}`);

  const save = document.createElement('button');
  save.type = 'button';
  save.textContent = 'Save';
  save.addEventListener('click', () => saveAdminRating(account, input, save, cancel));

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', () => renderAdminAccounts(adminAccounts));

  container.replaceChildren(input, save, cancel);
  input.focus();
  input.select();
}

async function saveAdminRating(account, input, saveButton, cancelButton) {
  const rating = input.value.trim() === '' ? NaN : Number(input.value);
  if (
    !Number.isFinite(rating)
    || Math.round(rating * 10) / 10 !== rating
    || rating < 0
    || rating > 10000
  ) {
    window.alert('Elo must be from 0 to 10000, with at most one decimal place.');
    input.focus();
    return;
  }

  saveButton.disabled = true;
  cancelButton.disabled = true;
  try {
    const response = await fetch(`/api/admin/users/${encodeURIComponent(account.id)}/rating`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rating })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update Elo.');

    account.rating = result.user.rating;
    if (currentUser?.username.toLowerCase() === account.username.toLowerCase()) {
      currentUser = { ...currentUser, rating: result.user.rating };
      $('accountRating').innerText = result.user.rating;
    }
    renderAdminAccounts(adminAccounts);
  } catch (error) {
    window.alert(error.message);
    saveButton.disabled = false;
    cancelButton.disabled = false;
  }
}

async function changeAdminBan(account, banned, button) {
  button.disabled = true;
  try {
    const response = await fetch(`/api/admin/users/${encodeURIComponent(account.id)}/ban`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ banned })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update the account ban status.');

    Object.assign(account, result.user);
    adminAccounts = adminAccounts.map(candidate =>
      candidate.id === account.id ? { ...candidate, ...result.user } : candidate
    );
    renderAdminAccounts(adminAccounts);
    if ($('bannedPlayersPanel').style.display !== 'none') {
      await loadBannedPlayers();
    }
  } catch (error) {
    window.alert(error.message);
    button.disabled = false;
  }
}

function searchAdminAccounts(page = 1) {
  clearTimeout(adminSearchTimeout);
  const requestId = ++adminSearchRequestId;
  const query = $('adminSearch').value.trim().replace(/^@/, '');
  $('adminMessage').innerText = 'Searching...';
  adminSearchTimeout = setTimeout(async () => {
    try {
      const params = new URLSearchParams({ search: query, page: String(page) });
      const response = await fetch(`/api/accounts?${params}`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not search accounts.');
      if (requestId !== adminSearchRequestId) return;

      adminAccounts = result.users;
      renderAdminAccounts(adminAccounts);
      updateAdminPagination(result.page, result.totalPages);
      $('adminMessage').innerText = result.totalUsers
        ? query
          ? `${result.totalUsers} account${result.totalUsers === 1 ? '' : 's'} found.`
          : `${result.totalUsers} account${result.totalUsers === 1 ? '' : 's'} shown alphabetically.`
        : 'No accounts found.';
    } catch (error) {
      if (requestId !== adminSearchRequestId) return;
      adminAccounts = [];
      renderAdminAccounts(adminAccounts);
      updateAdminPagination(1, 1);
      $('adminMessage').innerText = '';
      window.alert(error.message);
    }
  }, 200);
}

async function completeSignout() {
  $('confirmSignoutBtn').innerText = 'Signing out...';
  $('confirmSignoutBtn').disabled = true;
  $('cancelSignoutBtn').disabled = true;
  try {
    const response = await fetch('/api/signout', { method: 'POST' });
    if (!response.ok) throw new Error('Could not sign out.');
    accountVersion++;
    updateAccount(null);
    socket.disconnect();
    socket.connect();
  } catch (error) {
    $('signoutMessage').innerText = error.message;
    $('confirmSignoutBtn').innerText = 'Yes';
    $('confirmSignoutBtn').disabled = false;
    $('cancelSignoutBtn').disabled = false;
  }
}

function runSignoutCountdown(secondsRemaining) {
  $('confirmSignoutBtn').innerText = secondsRemaining;
  if (secondsRemaining === 1) {
    signoutCountdownTimeout = setTimeout(() => {
      signoutCountdownTimeout = null;
      $('confirmSignoutBtn').innerText = 'Yes';
      $('confirmSignoutBtn').disabled = false;
    }, 1000);
    return;
  }
  signoutCountdownTimeout = setTimeout(
    () => runSignoutCountdown(secondsRemaining - 1),
    1000
  );
}

function updateAccount(user) {
  resetDeleteConfirmation();
  resetSignoutConfirmation();
  currentUser = user;
  $('accountActions').style.display = user ? 'none' : 'flex';
  $('accountProfile').style.display = user ? 'flex' : 'none';
  $('accountSettingsSection').style.display = user ? 'block' : 'none';
  $('settingsAccountHint').style.display = user ? 'none' : 'block';
  $('adminControls').style.display = user ? 'flex' : 'none';
  $('invitationToggleBtn').style.display = user ? 'inline-block' : 'none';
  $('adminToggleBtn').innerText = user?.isAdmin ? 'Admin Panel' : 'Accounts';
  $('adminPanelTitle').innerText = user?.isAdmin ? 'Admin' : 'Accounts';
  $('adminPanel').setAttribute('aria-label', user?.isAdmin ? 'Admin panel' : 'Accounts');
  $('adminCloseBtn').setAttribute('aria-label', user?.isAdmin ? 'Close admin panel' : 'Close accounts');
  $('bannedPlayersToggleBtn').style.display = user?.isAdmin ? 'inline-block' : 'none';
  if (!user) {
    closeAdminPanel();
    closeBannedPlayersPanel();
    closeFriendsPanel();
    closeInvitationPanel();
    renderInvitations([]);
  }
  $('authForms').style.display = 'none';
  $('accountDisplayName').innerText = user?.displayName || '';
  $('accountUsername').innerText = user ? `@${user.username}` : '';
  $('accountRating').innerText = user?.rating ?? 1400;
  $('authMessage').innerText = '';
  updateIncomingFriendRequestCount(0);
  if (user) {
    fillProfileForm(user);
    loadFriends();
    requestRoomInvitations();
  } else {
    $('profileDisplayName').value = '';
    $('profileUsername').value = '';
    $('profileUsername').disabled = false;
  }
}

function fillProfileForm(user) {
  const usernameInput = $('profileUsername');
  const usernameChangeAvailableAt = user.usernameChangeAvailableAt || 0;
  const canChangeUsername = Date.now() >= usernameChangeAvailableAt;
  $('profileDisplayName').value = user.displayName;
  usernameInput.value = user.username;
  usernameInput.disabled = !canChangeUsername;
  $('usernameCooldownNote').innerText = canChangeUsername
    ? 'Username can be changed once every 30 days.'
    : `Username can be changed after ${new Date(usernameChangeAvailableAt).toLocaleDateString()}.`;
}

function showAuthForm(mode) {
  $('authForms').style.display = 'block';
  $('settingsMenu').style.display = 'none';
  $('settingsBtn').setAttribute('aria-expanded', 'false');
  $('signinForm').style.display = mode === 'signin' ? 'flex' : 'none';
  $('signupForm').style.display = mode === 'signup' ? 'flex' : 'none';
  $('authMessage').innerText = '';
}

$('closeAuthBtn').addEventListener('click', () => {
  $('authForms').style.display = 'none';
});

$('settingsBtn').addEventListener('click', () => {
  const opening = $('settingsMenu').style.display === 'none';
  $('settingsMenu').style.display = opening ? 'block' : 'none';
  $('settingsBtn').setAttribute('aria-expanded', String(opening));
  if (opening && currentUser) {
    fillProfileForm(currentUser);
    $('profileMessage').innerText = '';
    $('profileMessage').classList.remove('success');
  }
});
$('settingsCloseBtn').addEventListener('click', () => {
  $('settingsMenu').style.display = 'none';
  $('settingsBtn').setAttribute('aria-expanded', 'false');
});
$('adminToggleBtn').addEventListener('click', event => {
  outsideClickStartTarget = null;
  event.stopPropagation();
  const opening = $('adminPanel').style.display === 'none';
  if (!opening) {
    closeAdminPanel();
    return;
  }
  closeBannedPlayersPanel();
  closeFriendsPanel();
  closeInvitationPanel();
  $('adminPanel').style.display = 'block';
  $('adminToggleBtn').setAttribute('aria-expanded', 'true');
  $('adminSearch').focus();
  searchAdminAccounts(1);
});
$('friendsToggleBtn').addEventListener('click', event => {
  outsideClickStartTarget = null;
  event.stopPropagation();
  if ($('friendsPanel').style.display !== 'none') {
    closeFriendsPanel();
    return;
  }
  openFriendsPanel();
});
$('invitationToggleBtn').addEventListener('click', event => {
  outsideClickStartTarget = null;
  event.stopPropagation();
  const opening = $('invitationPanel').style.display === 'none';
  if (!opening) {
    closeInvitationPanel();
    return;
  }
  closeAdminPanel();
  closeFriendsPanel();
  closeBannedPlayersPanel();
  $('invitationPanel').style.display = 'block';
  $('invitationToggleBtn').setAttribute('aria-expanded', 'true');
  requestRoomInvitations();
});
$('bannedPlayersToggleBtn').addEventListener('click', event => {
  outsideClickStartTarget = null;
  event.stopPropagation();
  const opening = $('bannedPlayersPanel').style.display === 'none';
  if (!opening) {
    closeBannedPlayersPanel();
    return;
  }
  closeAdminPanel();
  closeFriendsPanel();
  closeInvitationPanel();
  $('bannedPlayersPanel').style.display = 'block';
  $('bannedPlayersToggleBtn').setAttribute('aria-expanded', 'true');
  loadBannedPlayers();
});
$('adminPanel').addEventListener('click', event => {
  outsideClickStartTarget = null;
  event.stopPropagation();
});
$('friendsPanel').addEventListener('click', event => {
  outsideClickStartTarget = null;
  event.stopPropagation();
});
$('invitationPanel').addEventListener('click', event => {
  outsideClickStartTarget = null;
  event.stopPropagation();
});
$('bannedPlayersPanel').addEventListener('click', event => {
  outsideClickStartTarget = null;
  event.stopPropagation();
});
$('adminCloseBtn').addEventListener('click', closeAdminPanel);
$('friendsCloseBtn').addEventListener('click', closeFriendsPanel);
$('invitationCloseBtn').addEventListener('click', closeInvitationPanel);
$('bannedPlayersCloseBtn').addEventListener('click', closeBannedPlayersPanel);
$('acceptAllFriendRequestsBtn').addEventListener('click', () => updateAllFriendRequests('accept'));
$('declineAllFriendRequestsBtn').addEventListener('click', () => updateAllFriendRequests('decline'));
$('adminSearch').addEventListener('input', () => searchAdminAccounts(1));
$('adminPreviousPageBtn').addEventListener('click', () => {
  if (adminAccountsPage > 1) searchAdminAccounts(adminAccountsPage - 1);
});
$('adminNextPageBtn').addEventListener('click', () => {
  if (adminAccountsPage < adminAccountsTotalPages) searchAdminAccounts(adminAccountsPage + 1);
});
$('deleteAccountBtn').addEventListener('click', () => {
  resetDeleteConfirmation();
  $('deleteConfirmStep').style.display = 'block';
});
$('cancelDeleteBtn').addEventListener('click', resetDeleteConfirmation);
$('continueDeleteBtn').addEventListener('click', () => {
  $('deleteConfirmStep').style.display = 'none';
  $('deleteCredentialsForm').style.display = 'flex';
  $('deleteCredentialsForm').reset();
  $('deleteCredentialsForm').querySelector('[name="username"]').focus();
});
$('cancelCredentialsBtn').addEventListener('click', resetDeleteConfirmation);
$('settingsMenu').addEventListener('click', event => {
  if (!(event.target instanceof Element)) return;
  const control = event.target.closest('input, button');
  if (!control) return;
  $('profileMessage').innerText = '';
  $('profileMessage').classList.remove('success');
});
$('profileForm').addEventListener('submit', async event => {
  event.preventDefault();
  const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
  try {
    const response = await fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not save profile changes.');
    accountVersion++;
    updateAccount(result.user);
    socket.emit('profileUpdated');
    $('profileMessage').classList.add('success');
    $('profileMessage').innerText = 'Profile updated.';
  } catch (error) {
    $('profileMessage').classList.remove('success');
    $('profileMessage').innerText = error.message;
  }
});
$('deleteCredentialsForm').addEventListener('submit', async event => {
  event.preventDefault();
  const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
  try {
    const response = await fetch('/api/account/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not delete the account.');
    accountVersion++;
    updateAccount(null);
    $('settingsMenu').style.display = 'block';
    $('settingsBtn').setAttribute('aria-expanded', 'true');
    $('settingsAccountHint').innerText = result.warning || 'Sign in to customize your account.';
    socket.disconnect();
    socket.connect();
  } catch (error) {
    $('deleteMessage').innerText = error.message;
  }
});

async function loadAccount() {
  const version = accountVersion;
  try {
    const response = await fetch('/api/me');
    if (!response.ok) throw new Error('Could not load your account.');
    const { user } = await response.json();
    if (version === accountVersion) updateAccount(user);
  } catch (error) {
    if (version === accountVersion) $('authMessage').innerText = error.message;
  }
}

async function submitAccountForm(event, endpoint) {
  event.preventDefault();
  if (currentMode === 'online' && currentRoom && !onlineGameEnded) {
    $('authMessage').innerText = 'Leave your online room before changing accounts.';
    return;
  }

  const form = event.currentTarget;
  const payload = Object.fromEntries(new FormData(form).entries());
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not sign in.');
    accountVersion++;
    updateAccount(result.user);
    socket.disconnect();
    socket.connect();
    form.reset();
  } catch (error) {
    $('authMessage').innerText = error.message;
  }
}

$('signinForm').addEventListener('submit', event => submitAccountForm(event, '/api/signin'));
$('signupForm').addEventListener('submit', event => submitAccountForm(event, '/api/signup'));
$('showSigninBtn').addEventListener('click', () => showAuthForm('signin'));
$('showSignupBtn').addEventListener('click', () => showAuthForm('signup'));
$('signoutBtn').addEventListener('click', () => {
  $('signoutBtn').style.display = 'none';
  $('signoutConfirmStep').style.display = 'flex';
  $('signoutMessage').innerText = '';
  $('confirmSignoutBtn').disabled = true;
  runSignoutCountdown(2);
});
$('cancelSignoutBtn').addEventListener('click', resetSignoutConfirmation);
$('confirmSignoutBtn').addEventListener('click', () => {
  if ($('confirmSignoutBtn').disabled) return;
  if (currentMode === 'online' && currentRoom && !onlineGameEnded) {
    $('signoutMessage').innerText = 'Leave your online room before changing accounts.';
    return;
  }
  completeSignout();
});

let outsideClickStartTarget = null;
document.addEventListener('pointerdown', event => {
  outsideClickStartTarget = event.target;
}, true);

document.addEventListener('click', event => {
  const target = event.target;
  const startTarget = outsideClickStartTarget instanceof Element
    ? outsideClickStartTarget
    : target;
  outsideClickStartTarget = null;
  if (!(target instanceof Element)) return;
  const isOutside = (...selectors) => selectors.every(selector =>
    !target.closest(selector) && !(startTarget instanceof Element && startTarget.closest(selector))
  );

  if (
    $('settingsMenu').style.display !== 'none'
    && isOutside('#settingsMenu', '#settingsBtn')
  ) {
    $('settingsMenu').style.display = 'none';
    $('settingsBtn').setAttribute('aria-expanded', 'false');
    resetDeleteConfirmation();
  }

  if (
    $('authForms').style.display !== 'none'
    && isOutside('#authForms', '#showSigninBtn', '#showSignupBtn')
  ) {
    $('authForms').style.display = 'none';
  }

  if (
    $('signoutConfirmStep').style.display !== 'none'
    && isOutside('#signoutConfirmStep', '#signoutBtn')
  ) {
    resetSignoutConfirmation();
  }

  if (
    $('adminPanel').style.display !== 'none'
    && isOutside('#adminPanel', '#adminControls')
  ) {
    closeAdminPanel();
  }
  if (
    $('friendsPanel').style.display !== 'none'
    && isOutside('#friendsPanel', '#adminControls')
  ) {
    closeFriendsPanel();
  }
  if (
    $('invitationPanel').style.display !== 'none'
    && isOutside('#invitationPanel', '#adminControls')
  ) {
    closeInvitationPanel();
  }
  if (
    $('bannedPlayersPanel').style.display !== 'none'
    && isOutside('#bannedPlayersPanel', '#adminControls')
  ) {
    closeBannedPlayersPanel();
  }
});
loadAccount();

if (localStorage.getItem('theme') === 'dark') {
  document.body.classList.add('dark');
  $('themeBtn').innerText = '☀️ Light Mode';
}

function toggleTheme() {
  const isDark = document.body.classList.toggle('dark');
  localStorage.setItem('theme', isDark ? 'dark' : 'light');
  $('themeBtn').innerText = isDark ? '☀️ Light Mode' : '🌙 Dark Mode';
}

function updateAdminPanelPosition() {
  document.body.classList.toggle('ping-visible', $('pingBar').style.display !== 'none');
}

function setMode(mode) {
  currentMode = mode;
  $('accountPanel').style.display = mode === 'online' ? 'block' : 'none';
  $('authForms').style.display = 'none';
  $('modeSelect').style.display = 'none';
  $('controls').style.display = mode === 'local' ? 'flex' : 'grid';

  if (mode === 'local') {
    $('gameChat').style.display = 'none';
    $('pingBar').style.display = 'none';
    $('roomSetup').style.display = 'none';
    $('roomInput').style.display = 'none';
    $('joinOnlineBtn').style.display = 'none';
    $('timerPanel').style.display = 'none';
    $('matchActions').style.display = 'flex';
    $('resignArea').style.display = 'none';
    $('drawBtn').style.display = 'none';
    $('localRestartBtn').style.display = 'inline-block';
    startLocalGame();
  } else {
    $('gameChat').style.display = 'none';
    $('pingBar').style.display = 'flex';
    $('roomSetup').style.display = 'contents';
    $('roomInput').style.display = 'inline-block';
    updateGameTimeSetting();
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
  updateAdminPanelPosition();
}

function updateGameTimeSetting() {
  const visibility = $('roomInput').value.trim() ? 'hidden' : 'visible';
  $('timeSettings').style.visibility = visibility;
}

$('roomInput').addEventListener('input', updateGameTimeSetting);

$('chatForm').addEventListener('submit', event => {
  event.preventDefault();
  const message = $('chatInput').value.trim();
  if (!message || currentMode !== 'online' || !currentRoom) return;
  if (message.startsWith('/')) {
    socket.emit('roomCommand', { roomCode: currentRoom, command: message });
  } else {
    socket.emit('sendChatMessage', { roomCode: currentRoom, message });
  }
  $('chatInput').value = '';
});

function backToMenu() {
  resetReplayUI();
  const wasInRoom = currentMode === 'online' && Boolean(currentRoom);
  if (currentMode === 'online' && currentRoom) {
    socket.emit('cancelWait', currentRoom);
  }
  currentMode = '';
  $('accountPanel').style.display = 'block';
  currentRoom = '';
  mySymbol = '';
  localDeadline = activeTurnSymbol = turnDurationMs = null;
  $('roomInput').value = '';
  $('friendlyModeInput').checked = false;
  $('joinOnlineBtn').disabled = false;
  updateGameTimeSetting();
  localLastMove = null;
  onlineLastMove = null;
  onlineWinningCells = [];
  $('modeSelect').style.display = 'flex';
  $('controls').style.display = 'none';
  $('pingBar').style.display = 'none';
  updateAdminPanelPosition();
  $('gameArea').style.display = 'none';
  $('gameChat').style.display = 'none';
  clearChat();
  $('waitScreen').style.display = 'none';
  $('spectatePrompt').style.display = 'none';
  $('status').innerText = 'Select a game mode';
  if (wasInRoom && $('friendsPanel').style.display !== 'none') loadFriends();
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
  const topSymbol = bottomSymbol === 'X' ? 'O' : 'X';

  $('timerLabelTop').innerText = `${onlinePlayerNames[topSymbol]} (${topSymbol})`;
  $('timerLabelBottom').innerText = `${onlinePlayerNames[bottomSymbol]} (${bottomSymbol})`;

  const bBox = $('myTimerBox');
  const tBox = $('oppTimerBox');

  if (!playerTimesMs) {
    updateTimerBox(bBox, false, 0, null);
    updateTimerBox(tBox, false, 0, null);
    return;
  }

  const now = Date.now();
  const isMyTurn = activeTurnSymbol === bottomSymbol;
  const hasActiveTurn = Boolean(activeTurnSymbol && localDeadline);
  const elapsedSinceSync = playerTimesUpdatedAt ? now - playerTimesUpdatedAt : 0;
  const bottomMs = Math.max(
    0,
    playerTimesMs[bottomSymbol] - (hasActiveTurn && isMyTurn ? elapsedSinceSync : 0)
  );
  const topMs = Math.max(
    0,
    playerTimesMs[topSymbol] - (hasActiveTurn && !isMyTurn ? elapsedSinceSync : 0)
  );
  const turnRemainingMs = activeTurnSymbol && localDeadline
    ? Math.max(0, localDeadline - now)
    : null;
  const turnProgress = turnRemainingMs !== null && turnDurationMs
    ? Math.max(0, Math.min(1, turnRemainingMs / turnDurationMs))
    : 0;

  $('myTime').innerText = formatGameTime(bottomMs);
  $('oppTime').innerText = formatGameTime(topMs);
  updateTimerBox(
    bBox,
    !onlineGameEnded && isMyTurn,
    bottomMs,
    turnRemainingMs !== null && turnRemainingMs < 5000,
    turnProgress
  );
  updateTimerBox(
    tBox,
    !onlineGameEnded && !isMyTurn,
    topMs,
    turnRemainingMs !== null && turnRemainingMs < 5000,
    turnProgress
  );
}

function updateTimerBox(box, isActive, gameTimeMs, isLowTurnTime, turnProgress = 0) {
  box.classList.toggle('active-timer', isActive);
  box.classList.toggle('low-game-time', gameTimeMs <= 10000);
  box.classList.toggle('low-turn-time', isActive && isLowTurnTime);
  const border = box.querySelector('.turn-border-progress');
  const length = border.getTotalLength();
  border.style.strokeDasharray = String(length);
  border.style.strokeDashoffset = String(length * (1 - (isActive ? turnProgress : 0)));
}

function formatGameTime(milliseconds) {
  const seconds = Math.ceil(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

setInterval(renderClock, 100);

function syncTurn(ms, turn) {
  if (turn !== activeTurnSymbol || !turnDurationMs) {
    turnDurationMs = ms;
  }
  activeTurnSymbol = turn;
  localDeadline = turn ? Date.now() + ms : null;
  if (!turn) turnDurationMs = null;
  renderClock();
}

function syncGameTimes(times) {
  if (!times) return;
  playerTimesMs = times;
  playerTimesUpdatedAt = Date.now();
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
  $('replayPlayBtn').innerText = 'Play';
}

function resetReplayUI() {
  stopReplayPlayback();
  replayMode = false;
  replayMoves = [];
  replayIndex = 0;
  $('replayControls').style.display = 'none';
  $('replayBtn').style.display = 'none';
  $('replayDownloadBtn').style.display = 'none';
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
  $('replayDownloadBtn').style.display = mySymbol ? 'inline-block' : 'none';
  renderOnlineBoard(
    replayMovesToBoard(onlineMoves.length, onlineMoves),
    null,
    onlineLastMove,
    onlineWinningCells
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
  const winningCells = replayIndex === replayMoves.length ? onlineWinningCells : [];
  renderOnlineBoard(replayMovesToBoard(replayIndex), null, lastMove, winningCells);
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

function drawReplayFrame(context, canvas, moves, moveCount, winningCells = []) {
  const styles = getComputedStyle(document.body);
  const background = styles.getPropertyValue('--bg').trim();
  const borderColor = styles.getPropertyValue('--border').trim();
  const xColor = styles.getPropertyValue('--x').trim();
  const oColor = styles.getPropertyValue('--o').trim();
  const cellSize = 38;
  const boardX = 1;
  const boardY = 1;
  const boardWidth = BOARD_SIZE * cellSize;
  const board = replayMovesToBoard(moveCount, moves);
  const lastMove = moves[moveCount - 1];

  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (lastMove) {
    context.fillStyle = 'rgba(255, 215, 0, 0.24)';
    context.fillRect(
      boardX + lastMove.col * cellSize,
      boardY + lastMove.row * cellSize,
      cellSize,
      cellSize
    );
  }

  context.strokeStyle = borderColor;
  context.lineWidth = 1;
  context.beginPath();
  for (let i = 0; i <= BOARD_SIZE; i++) {
    const offset = i * cellSize + 0.5;
    context.moveTo(boardX + offset, boardY);
    context.lineTo(boardX + offset, boardY + boardWidth);
    context.moveTo(boardX, boardY + offset);
    context.lineTo(boardX + boardWidth, boardY + offset);
  }
  context.stroke();

  if (moveCount === moves.length) {
    context.strokeStyle = '#f59e0b';
    context.lineWidth = 4;
    winningCells.forEach(({ row, col }) => {
      context.strokeRect(
        boardX + col * cellSize + 2,
        boardY + row * cellSize + 2,
        cellSize - 4,
        cellSize - 4
      );
    });
  }

  context.font = 'bold 25px sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  board.forEach((row, r) => {
    row.forEach((symbol, c) => {
      if (!symbol) return;
      context.fillStyle = symbol === 'X' ? xColor : oColor;
      context.fillText(
        symbol,
        boardX + c * cellSize + cellSize / 2,
        boardY + r * cellSize + cellSize / 2
      );
    });
  });

}

function waitForVideoFrame() {
  return new Promise(resolve => setTimeout(resolve, 1000));
}

async function downloadReplayVideo() {
  const downloadButton = $('replayDownloadBtn');
  downloadButton.disabled = true;
  downloadButton.innerText = 'Preparing Video...';

  let stream;
  let recorder;
  try {
    if (
      typeof MediaRecorder === 'undefined' ||
      typeof HTMLCanvasElement === 'undefined' ||
      typeof HTMLCanvasElement.prototype.captureStream !== 'function'
    ) {
      throw new Error('Video recording is not supported by this browser.');
    }

    const mimeType = [
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm'
    ].find(type => MediaRecorder.isTypeSupported(type));

    if (!mimeType) {
      throw new Error('This browser cannot record MP4 or WebM video.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = BOARD_SIZE * 38 + 2;
    canvas.height = BOARD_SIZE * 38 + 2;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create the replay video canvas.');

    const moves = onlineMoves.slice();
    stream = canvas.captureStream(30);
    recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 2500000
    });

    const chunks = [];
    const recordingFinished = new Promise((resolve, reject) => {
      recorder.ondataavailable = event => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = event => {
        reject(event.error || new Error('Video recording failed.'));
      };
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    });
    recordingFinished.catch(() => {});

    recorder.start(250);
    try {
      for (let moveCount = 0; moveCount <= moves.length; moveCount++) {
        drawReplayFrame(context, canvas, moves, moveCount, onlineWinningCells);
        await waitForVideoFrame();
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
      recorder.stop();
    } catch (error) {
      if (recorder.state === 'recording') recorder.stop();
      await recordingFinished.catch(() => {});
      throw error;
    }

    const video = await recordingFinished;
    if (!video.size) throw new Error('The browser produced an empty video.');

    const isMp4 = mimeType.startsWith('video/mp4');
    const extension = isMp4 ? 'mp4' : 'webm';
    const downloadLink = document.createElement('a');
    downloadLink.href = URL.createObjectURL(video);
    downloadLink.download = `connect5-replay-${Date.now()}.${extension}`;
    downloadLink.click();
    setTimeout(() => URL.revokeObjectURL(downloadLink.href), 1000);
    $('status').innerText = isMp4
      ? 'MP4 replay downloaded.'
      : 'MP4 recording is unavailable in this browser; downloaded a WebM video instead.';
  } catch (error) {
    $('status').innerText = error.message || 'Could not download the replay video.';
  } finally {
    if (stream) stream.getTracks().forEach(track => track.stop());
    downloadButton.disabled = false;
    downloadButton.innerText = 'Download Video';
  }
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
  onlinePlayerNames = { X: 'Guest', O: 'Guest' };
  onlineGameEnded = false;
  localDeadline = activeTurnSymbol = turnDurationMs = null;
  playerTimesMs = playerTimesUpdatedAt = null;
  onlineLastMove = null;
  onlineWinningCells = [];
  onlineMoves = [];
  onlineGameResultText = '';

  resetResignUI();
  $('spectatePrompt').style.display = 'none';
  $('drawPrompt').style.display = 'none';
  $('gameChat').style.display = 'none';
  clearChat();
  $('drawBtn').disabled = false;
  $('drawBtn').style.display = 'inline-block';
  $('drawBtn').innerText = 'Offer Draw';
  $('resignBtn').disabled = false;
  $('spectatorCount').innerText = '0';

  const roomCode = $('roomInput').value.trim();
  const rawGameTime = $('gameTimeInput').value.trim();
  const requestedMinutes = rawGameTime ? Number(rawGameTime) : 5;
  const gameTimeMinutes = Number.isFinite(requestedMinutes)
      && requestedMinutes >= 1
      && requestedMinutes <= 60
    ? Math.round(requestedMinutes)
    : 5;
  $('gameTimeInput').value = gameTimeMinutes;
  const rawMoveTime = $('moveTimeInput').value.trim();
  const requestedMoveTime = rawMoveTime ? Number(rawMoveTime) : 0;
  const moveTimeSeconds = Number.isFinite(requestedMoveTime)
      && requestedMoveTime >= 0
      && requestedMoveTime <= 20
    ? Math.round(requestedMoveTime)
    : 0;
  $('moveTimeInput').value = moveTimeSeconds;
  $('timeSettings').style.visibility = 'hidden';
  $('joinOnlineBtn').disabled = true;
  socket.emit('joinRoom', {
    roomCode,
    asSpectator: false,
    gameTimeMinutes,
    moveTimeSeconds,
    friendlyMode: $('friendlyModeInput').checked
  });
}

function confirmSpectate(accepted) {
  $('spectatePrompt').style.display = 'none';

  if (accepted && pendingSpectateRoom) {
    clearChat();
    currentRoom = pendingSpectateRoom;
    onlineLastMove = null;
    onlineWinningCells = [];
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
  const wasInRoom = Boolean(currentRoom);
  if (currentRoom) socket.emit('cancelWait', currentRoom);

  currentRoom = mySymbol = '';
  localDeadline = activeTurnSymbol = turnDurationMs = null;
  playerTimesMs = playerTimesUpdatedAt = null;
  onlineLastMove = null;

  $('roomInput').value = '';
  $('joinOnlineBtn').disabled = false;
  updateGameTimeSetting();
  $('waitScreen').style.display = 'none';
  $('status').innerText = 'Enter a room code or click Join Online Game to create one';
  $('myPing').innerText = $('oppPing').innerText = '--';
  $('spectatorCount').innerText = '0';
  if (wasInRoom && $('friendsPanel').style.display !== 'none') loadFriends();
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

socket.on('friendRequestUpdate', () => {
  if (currentUser) loadFriends();
});

socket.on('invitationList', renderInvitations);
socket.on('invitationUpdate', renderInvitations);

socket.on('roomCodeGenerated', code => {
  currentRoom = code;
  $('roomInput').value = code;
});

socket.on('roomFullPrompt', code => {
  pendingSpectateRoom = code;
  $('waitScreen').style.display = $('gameArea').style.display = 'none';
  $('spectatePrompt').style.display = 'block';
  $('joinOnlineBtn').disabled = false;
  $('status').innerText = 'Room is full';
});

socket.on('joinError', message => {
  $('joinOnlineBtn').disabled = false;
  $('status').innerText = message;
});

socket.on('playerAssigned', ({ symbol, roomCode }) => {
  currentRoom = roomCode || $('roomInput').value.trim();
  $('roomInput').value = currentRoom;
  mySymbol = symbol || '';
  $('matchActions').style.display = mySymbol ? 'flex' : 'none';
  renderClock();
  if (currentUser && $('friendsPanel').style.display !== 'none') loadFriends();
});

socket.on('playerNameUpdate', ({ symbol, displayName }) => {
  if (symbol !== 'X' && symbol !== 'O') return;
  onlinePlayerNames[symbol] = displayName || 'Guest';
  renderClock();
  if (currentMode === 'online' && !onlineGameEnded && $('gameArea').style.display === 'flex') {
    $('status').innerText =
      `${onlinePlayerNames.X} (X) vs ${onlinePlayerNames.O} (O) | Turn: ${activeTurnSymbol}`;
  }
});

socket.on('accountDeleted', () => {
  accountVersion++;
  updateAccount(null);
  $('settingsMenu').style.display = 'block';
  $('settingsBtn').setAttribute('aria-expanded', 'true');
  $('settingsAccountHint').innerText = 'This account was deleted from another session.';
});

socket.on('accountBanned', () => {
  accountVersion++;
  backToMenu();
  updateAccount(null);
  showAuthForm('signin');
  $('authMessage').innerText = 'This account is banned';
});

socket.on('spectatorUpdate', count => {
  $('spectatorCount').innerText = count;
});

socket.on('chatMessage', payload => {
  if (currentMode !== 'online' || !currentRoom) return;
  if (
    typeof payload?.senderName !== 'string'
    || typeof payload.message !== 'string'
    || (payload.senderSymbol !== null && payload.senderSymbol !== 'X' && payload.senderSymbol !== 'O')
  ) return;
  appendChatMessage(payload);
});

socket.on('roomKicked', ({ reason } = {}) => {
  backToMenu();
  $('status').innerText = typeof reason === 'string' ? reason : 'You were removed from the room.';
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

socket.on('timerUpdate', ({ remainingMs, turn, playerTimesMs: times }) => {
  if (currentMode === 'online') {
    syncTurn(remainingMs, turn);
    syncGameTimes(times);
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

  room.players.forEach(player => {
    onlinePlayerNames[player.symbol] = player.displayName || 'Guest';
  });
  $('spectatorCount').innerText = room.spectatorCount ?? 0;

  if (room.players.length < 2) {
    $('accountPanel').style.display = 'block';
    $('waitScreen').style.display = 'block';
    $('gameArea').style.display = 'none';
    $('gameChat').style.display = 'none';
    $('status').innerText = 'Waiting for opponent...';
    syncGameTimes(room.playerTimesMs);
    return;
  }

  $('accountPanel').style.display = 'none';
  $('waitScreen').style.display = 'none';
  $('gameArea').style.display = 'flex';
  $('gameChat').style.display = 'flex';

  syncTurn(room.remainingMs, room.turn);
  syncGameTimes(room.playerTimesMs);

  $('status').innerText =
    `${onlinePlayerNames.X} (X) vs ${onlinePlayerNames.O} (O) | Turn: ${room.turn}`;

  onlineLastMove = room.lastMove || null;
  onlineWinningCells = [];
  onlineMoves = room.moves || onlineMoves;
  renderOnlineBoard(room.board, room.turn, onlineLastMove);
});

socket.on('gameOver', ({
  reason,
  board,
  lastMove,
  moves,
  winningCells,
  playerTimesMs: times,
  ratingResults = [],
  ratingError = false,
  friendlyMode = false,
  ratingSuppressed = false
}) => {
  if (currentMode !== 'online') return;

  $('accountPanel').style.display = 'none';
  $('waitScreen').style.display = 'none';
  $('gameArea').style.display = 'flex';
  $('gameChat').style.display = 'flex';
  resetReplayUI();
  onlineGameEnded = true;
  if ($('friendsPanel').style.display !== 'none') loadFriends();
  localDeadline = activeTurnSymbol = turnDurationMs = null;
  onlineLastMove = lastMove || onlineLastMove;
  onlineWinningCells = winningCells || [];
  onlineMoves = moves || onlineMoves;
  onlineGameResultText = reason.replace(
    /Player ([XO])/g,
    (_, symbol) => `${onlinePlayerNames[symbol]} (${symbol})`
  );
  let resultText = onlineGameResultText;
  if (friendlyMode || ratingSuppressed) {
    resultText += ' Elo unchanged.';
  } else if (ratingError) {
    resultText += ' Elo could not be saved; please contact the game administrator.';
  } else if (ratingResults.length) {
    const result = ratingResults.find(item => item.username === currentUser?.username);
    if (result) {
      const previousRating = currentUser.rating;
      const change = result.change >= 0 ? `+${result.change}` : String(result.change);
      updateAccount({ ...currentUser, rating: result.rating, ratedGames: currentUser.ratedGames + 1 });
      resultText += ` Your Elo: ${previousRating} → ${result.rating} (${change}).`;
    }
  } else if (currentUser && mySymbol) {
    resultText += ' Unrated match: both players must be signed in for Elo.';
  }
  if (times) {
    playerTimesMs = times;
    playerTimesUpdatedAt = null;
  }

  resetResignUI();
  $('drawPrompt').style.display = 'none';
  $('resignBtn').style.display = 'none';
  $('replayBtn').style.display = mySymbol ? 'inline-block' : 'none';
  $('replayDownloadBtn').style.display = mySymbol ? 'inline-block' : 'none';
  $('drawBtn').style.display = 'none';
  $('resignBtn').disabled = $('drawBtn').disabled = true;

  renderClock();
  renderOnlineBoard(board, null, onlineLastMove, onlineWinningCells);

  $('status').innerText = resultText;
});

function renderOnlineBoard(board, currentTurn, lastMove = null, winningCells = []) {
  const boardDiv = $('board');
  const winningCellKeys = new Set(
    winningCells.map(({ row, col }) => `${row},${col}`)
  );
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

      if (winningCellKeys.has(`${r},${c}`)) {
        div.classList.add('winning-cell');
        if (winningCellKeys.has(`${r},${c - 1}`)) {
          div.classList.add('winning-cell-inner-left');
        }
        if (winningCellKeys.has(`${r - 1},${c}`)) {
          div.classList.add('winning-cell-inner-top');
        }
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
