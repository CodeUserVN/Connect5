const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.set('trust proxy', 1);

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const FRIENDSHIPS_FILE = path.join(DATA_DIR, 'friendships.json');
const SESSION_COOKIE = 'c5_session';
const STARTING_RATING = 1400;
const MAX_ADMIN_RATING = 10000;
const ADMIN_USERS_PAGE_SIZE = 10;
const ADMIN_USERNAMES = new Set(
  (process.env.ADMIN_USERNAMES || '')
    .split(',')
    .map(username => username.trim().replace(/^@/, '').toLowerCase())
    .filter(Boolean)
);
const SESSION_MAX_AGE_SECONDS = 2592000;
const SESSION_LIFETIME_MS = SESSION_MAX_AGE_SECONDS * 1000;
const USERNAME_CHANGE_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
const users = new Map();
const sessions = new Map();
const friendships = new Map();
const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;

if (pool) {
  pool.on('error', error => console.error('Unexpected database error:', error));
} else {
  console.warn('DATABASE_URL is unset; account data will use local JSON files.');
}

app.use(express.json({ limit: '10kb' }));
app.use('/assets', express.static(path.join(__dirname, 'assets')));
app.use(express.static(path.join(__dirname, 'public')));

const BOARD_SIZE = 20;
const TURN_TIME = 30000;
const MAX_MOVE_GRACE_TIME = 2000;
const DEFAULT_GAME_TIME_MINUTES = 5;
const MAX_GAME_TIME_MINUTES = 60;
const DEFAULT_MOVE_TIME_SECONDS = 0;
const MAX_MOVE_TIME_SECONDS = 20;
const rooms = {};
const roomInvitations = new Map();

function getRoomInvitations(userId) {
  return Array.from(roomInvitations.values())
    .filter(invitation => invitation.recipientUserId === userId)
    .map(({ id, roomCode, senderDisplayName, senderUsername }) => ({
      id,
      roomCode,
      senderDisplayName,
      senderUsername
    }));
}

function notifyRoomInvitations(userId) {
  const invitations = getRoomInvitations(userId);
  for (const connectedSocket of io.sockets.sockets.values()) {
    if (connectedSocket.data.userId === userId) {
      connectedSocket.emit('invitationUpdate', invitations);
    }
  }
}

function removeRoomInvitations(predicate) {
  const affectedUsers = new Set();
  for (const [id, invitation] of roomInvitations) {
    if (!predicate(invitation)) continue;
    roomInvitations.delete(id);
    affectedUsers.add(invitation.recipientUserId);
  }
  affectedUsers.forEach(notifyRoomInvitations);
}

function friendshipKey(firstUserId, secondUserId) {
  return [firstUserId, secondUserId].sort().join(':');
}

function makeFriendship(firstUserId, secondUserId, requesterId, status) {
  const [userAId, userBId] = [firstUserId, secondUserId].sort();
  return { userAId, userBId, requesterId, status };
}

async function initializeStorage() {
  if (!pool) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(USERS_FILE)) {
      for (const user of JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'))) {
        users.set(user.id, user);
      }
    }
    if (fs.existsSync(FRIENDSHIPS_FILE)) {
      for (const friendship of JSON.parse(fs.readFileSync(FRIENDSHIPS_FILE, 'utf8'))) {
        if (
          friendship &&
          users.has(friendship.userAId) &&
          users.has(friendship.userBId) &&
          friendship.userAId !== friendship.userBId &&
          (friendship.status === 'pending' || friendship.status === 'accepted') &&
          (friendship.requesterId === friendship.userAId || friendship.requesterId === friendship.userBId)
        ) {
          friendships.set(
            friendshipKey(friendship.userAId, friendship.userBId),
            makeFriendship(
              friendship.userAId,
              friendship.userBId,
              friendship.requesterId,
              friendship.status
            )
          );
        }
      }
    }
    if (fs.existsSync(SESSIONS_FILE)) {
      for (const [token, session] of JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'))) {
        if (
          /^[a-f0-9]{64}$/.test(token) &&
          session &&
          users.has(session.userId) &&
          Number.isFinite(session.expiresAt) &&
          session.expiresAt > Date.now()
        ) {
          sessions.set(token, session);
        }
      }
    }
    return;
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS c5_users (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      username_changed_at BIGINT NOT NULL,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      rating DOUBLE PRECISION NOT NULL,
      rated_games INTEGER NOT NULL,
      banned BOOLEAN NOT NULL DEFAULT FALSE
    )
  `);
  await pool.query('ALTER TABLE c5_users ADD COLUMN IF NOT EXISTS banned BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS c5_sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES c5_users(id) ON DELETE CASCADE,
      expires_at BIGINT NOT NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS c5_friendships (
      user_a_id TEXT NOT NULL REFERENCES c5_users(id) ON DELETE CASCADE,
      user_b_id TEXT NOT NULL REFERENCES c5_users(id) ON DELETE CASCADE,
      requester_id TEXT NOT NULL REFERENCES c5_users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
      PRIMARY KEY (user_a_id, user_b_id),
      CHECK (user_a_id <> user_b_id),
      CHECK (requester_id = user_a_id OR requester_id = user_b_id)
    )
  `);
  await pool.query('DELETE FROM c5_sessions WHERE expires_at <= $1', [Date.now()]);

  const [userResult, sessionResult, friendshipResult] = await Promise.all([
    pool.query('SELECT * FROM c5_users'),
    pool.query('SELECT token, user_id, expires_at FROM c5_sessions'),
    pool.query('SELECT user_a_id, user_b_id, requester_id, status FROM c5_friendships')
  ]);
  for (const row of userResult.rows) {
    users.set(row.id, {
      id: row.id,
      displayName: row.display_name,
      username: row.username,
      usernameChangedAt: Number(row.username_changed_at),
      passwordSalt: row.password_salt,
      passwordHash: row.password_hash,
      rating: Number(row.rating),
      ratedGames: row.rated_games,
      banned: row.banned
    });
  }
  for (const row of sessionResult.rows) {
    sessions.set(row.token, {
      userId: row.user_id,
      expiresAt: Number(row.expires_at)
    });
  }
  for (const row of friendshipResult.rows) {
    friendships.set(
      friendshipKey(row.user_a_id, row.user_b_id),
      makeFriendship(row.user_a_id, row.user_b_id, row.requester_id, row.status)
    );
  }
}

async function saveUsers(usersToSave = Array.from(users.values())) {
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const user of usersToSave) {
        await client.query(`
          INSERT INTO c5_users (
            id, display_name, username, username_changed_at,
            password_salt, password_hash, rating, rated_games, banned
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          ON CONFLICT (id) DO UPDATE SET
            display_name = EXCLUDED.display_name,
            username = EXCLUDED.username,
            username_changed_at = EXCLUDED.username_changed_at,
            password_salt = EXCLUDED.password_salt,
            password_hash = EXCLUDED.password_hash,
            rating = EXCLUDED.rating,
            rated_games = EXCLUDED.rated_games,
            banned = EXCLUDED.banned
        `, [
          user.id,
          user.displayName,
          user.username,
          user.usernameChangedAt || 0,
          user.passwordSalt,
          user.passwordHash,
          user.rating,
          user.ratedGames,
          Boolean(user.banned)
        ]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return;
  }

  const temporaryFile = `${USERS_FILE}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify(Array.from(users.values()), null, 2));
  fs.renameSync(temporaryFile, USERS_FILE);
}

async function saveSession(token, session) {
  if (pool) {
    await pool.query(`
      INSERT INTO c5_sessions (token, user_id, expires_at)
      VALUES ($1, $2, $3)
      ON CONFLICT (token) DO UPDATE SET
        user_id = EXCLUDED.user_id,
        expires_at = EXCLUDED.expires_at
    `, [token, session.userId, session.expiresAt]);
    return;
  }
  await saveSessions();
}

async function saveSessions() {
  const temporaryFile = `${SESSIONS_FILE}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify(Array.from(sessions.entries()), null, 2));
  fs.renameSync(temporaryFile, SESSIONS_FILE);
}

async function saveFriendships() {
  if (pool) {
    throw new Error('Friendships must be saved individually when using PostgreSQL.');
  }
  const temporaryFile = `${FRIENDSHIPS_FILE}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify(Array.from(friendships.values()), null, 2));
  fs.renameSync(temporaryFile, FRIENDSHIPS_FILE);
}

async function updateFriendships(upserts = [], removals = []) {
  if (!upserts.length && !removals.length) return;

  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const friendship of upserts) {
        await client.query(`
          INSERT INTO c5_friendships (user_a_id, user_b_id, requester_id, status)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (user_a_id, user_b_id) DO UPDATE SET
            requester_id = EXCLUDED.requester_id,
            status = EXCLUDED.status
        `, [friendship.userAId, friendship.userBId, friendship.requesterId, friendship.status]);
      }
      for (const friendship of removals) {
        await client.query(
          'DELETE FROM c5_friendships WHERE user_a_id = $1 AND user_b_id = $2',
          [friendship.userAId, friendship.userBId]
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    upserts.forEach(friendship =>
      friendships.set(friendshipKey(friendship.userAId, friendship.userBId), friendship)
    );
    removals.forEach(friendship =>
      friendships.delete(friendshipKey(friendship.userAId, friendship.userBId))
    );
    return;
  }

  const keys = new Set(
    [...upserts, ...removals].map(friendship =>
      friendshipKey(friendship.userAId, friendship.userBId)
    )
  );
  const previous = new Map(Array.from(keys, key => [key, friendships.get(key)]));
  upserts.forEach(friendship =>
    friendships.set(friendshipKey(friendship.userAId, friendship.userBId), friendship)
  );
  removals.forEach(friendship =>
    friendships.delete(friendshipKey(friendship.userAId, friendship.userBId))
  );
  try {
    await saveFriendships();
  } catch (error) {
    previous.forEach((friendship, key) => {
      if (friendship) friendships.set(key, friendship);
      else friendships.delete(key);
    });
    throw error;
  }
}

async function setFriendship(friendship) {
  await updateFriendships([friendship]);
}

async function removeFriendship(friendship) {
  await updateFriendships([], [friendship]);
}

async function removeFriendshipsForUser(userId) {
  const removed = Array.from(friendships.values()).filter(friendship =>
    friendship.userAId === userId || friendship.userBId === userId
  );
  if (!removed.length) return [];

  removed.forEach(friendship =>
    friendships.delete(friendshipKey(friendship.userAId, friendship.userBId))
  );
  if (pool) return removed;

  try {
    await saveFriendships();
  } catch (error) {
    removed.forEach(friendship =>
      friendships.set(friendshipKey(friendship.userAId, friendship.userBId), friendship)
    );
    throw error;
  }
  return removed;
}

async function deleteSession(token) {
  if (pool) {
    await pool.query('DELETE FROM c5_sessions WHERE token = $1', [token]);
    return;
  }
  await saveSessions();
}

async function setAccountBanned(user, banned) {
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE c5_users SET banned = $2 WHERE id = $1', [user.id, banned]);
      if (banned) {
        await client.query('DELETE FROM c5_sessions WHERE user_id = $1', [user.id]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    user.banned = banned;
    if (banned) {
      for (const [token, session] of sessions) {
        if (session.userId === user.id) sessions.delete(token);
      }
    }
    return;
  }

  const previousBanned = user.banned === true;
  const revokedSessions = banned
    ? Array.from(sessions.entries()).filter(([, session]) => session.userId === user.id)
    : [];
  user.banned = banned;
  revokedSessions.forEach(([token]) => sessions.delete(token));
  try {
    await saveUsers([user]);
    if (banned) await saveSessions();
  } catch (error) {
    user.banned = previousBanned;
    revokedSessions.forEach(([token, session]) => sessions.set(token, session));
    try {
      await saveUsers([user]);
      if (banned) await saveSessions();
    } catch (rollbackError) {
      console.error('Could not roll back account ban changes:', rollbackError);
    }
    throw error;
  }
}

async function deleteUser(userId) {
  await pool.query('DELETE FROM c5_users WHERE id = $1', [userId]);
}

function getSessionToken(cookieHeader = '') {
  const cookie = cookieHeader.split(';').map(part => part.trim())
    .find(part => part.startsWith(`${SESSION_COOKIE}=`));
  return cookie ? cookie.slice(SESSION_COOKIE.length + 1) : '';
}

function getUserFromCookie(cookieHeader) {
  const token = getSessionToken(cookieHeader);
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now() || !users.has(session.userId)) {
    sessions.delete(token);
    return null;
  }
  return users.get(session.userId);
}

function isAdminUser(user) {
  return Boolean(user && ADMIN_USERNAMES.has(user.username.toLowerCase()));
}

function getFriendshipStatus(userId, otherUserId) {
  const friendship = friendships.get(friendshipKey(userId, otherUserId));
  if (!friendship) return 'none';
  if (friendship.status === 'accepted') return 'friends';
  return friendship.requesterId === userId ? 'outgoing' : 'incoming';
}

function friendAccountSummary(user) {
  return {
    id: user.id,
    displayName: user.displayName,
    username: user.username,
    rating: user.rating
  };
}

function notifyFriendshipChanged(...userIds) {
  const affectedUsers = new Set(userIds);
  for (const connectedSocket of io.sockets.sockets.values()) {
    if (affectedUsers.has(connectedSocket.data.userId)) {
      connectedSocket.emit('friendRequestUpdate');
    }
  }
}

function publicUser(user) {
  return {
    displayName: user.displayName,
    username: user.username,
    rating: user.rating,
    ratedGames: user.ratedGames,
    usernameChangeAvailableAt: (user.usernameChangedAt || 0) + USERNAME_CHANGE_COOLDOWN_MS
  };
}

function accountResponseUser(user) {
  return { ...publicUser(user), isAdmin: isAdminUser(user) };
}

function setSessionCookie(req, res, token) {
  const secure = req.secure ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`
  );
}

async function createSession(user, req, res) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    userId: user.id,
    expiresAt: Date.now() + SESSION_LIFETIME_MS
  });
  const session = sessions.get(token);
  try {
    await saveSession(token, session);
  } catch (error) {
    sessions.delete(token);
    throw error;
  }
  setSessionCookie(req, res, token);
}

function passwordHash(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function validSignup({ displayName, username, password, confirmPassword }) {
  return typeof displayName === 'string'
    && displayName.trim().length >= 3
    && displayName.trim().length <= 20
    && typeof username === 'string'
    && /^[a-zA-Z0-9_]{3,20}$/.test(username)
    && typeof password === 'string'
    && password.length >= 8
    && password.length <= 128
    && password === confirmPassword;
}

app.get('/api/me', (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  res.json({ user: user ? accountResponseUser(user) : null });
});

app.get('/api/accounts', (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to view accounts.' });

  if (req.query.search !== undefined && typeof req.query.search !== 'string') {
    return res.status(400).json({ error: 'Enter a valid username search.' });
  }
  const query = (req.query.search || '').trim().replace(/^@/, '').toLowerCase();
  if (query.length > 20) return res.status(400).json({ error: 'Username search is too long.' });

  if (req.query.page !== undefined && typeof req.query.page !== 'string') {
    return res.status(400).json({ error: 'Enter a valid page number.' });
  }
  const requestedPage = req.query.page === undefined ? 1 : Number(req.query.page);
  if (!Number.isInteger(requestedPage) || requestedPage < 1) {
    return res.status(400).json({ error: 'Enter a valid page number.' });
  }

  const matchingUsers = Array.from(users.values())
    .filter(candidate => isAdminUser(user) || candidate.banned !== true)
    .filter(candidate => candidate.username.toLowerCase().startsWith(query))
    .sort((a, b) => a.username.localeCompare(b.username, undefined, { sensitivity: 'base' }));
  const totalUsers = matchingUsers.length;
  const totalPages = Math.max(1, Math.ceil(totalUsers / ADMIN_USERS_PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  const results = matchingUsers
    .slice((page - 1) * ADMIN_USERS_PAGE_SIZE, page * ADMIN_USERS_PAGE_SIZE)
    .map(candidate => ({
      ...friendAccountSummary(candidate),
      friendStatus: getFriendshipStatus(user.id, candidate.id),
      ...(isAdminUser(user) ? {
        banned: candidate.banned === true,
        isAdmin: isAdminUser(candidate)
      } : {})
    }));
  res.json({ users: results, page, totalPages, totalUsers });
});

app.get('/api/friends', (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to view friends.' });

  const incomingRequests = [];
  const sentRequests = [];
  const acceptedFriends = [];
  for (const friendship of friendships.values()) {
    if (friendship.userAId !== user.id && friendship.userBId !== user.id) continue;
    const otherUserId = friendship.userAId === user.id
      ? friendship.userBId
      : friendship.userAId;
    const otherUser = users.get(otherUserId);
    if (!otherUser) continue;
    const summary = friendAccountSummary(otherUser);

    if (friendship.status === 'accepted') {
      acceptedFriends.push(summary);
    } else if (friendship.requesterId === user.id) {
      sentRequests.push(summary);
    } else {
      incomingRequests.push(summary);
    }
  }

  const sortByUsername = (first, second) =>
    first.username.localeCompare(second.username, undefined, { sensitivity: 'base' });
  incomingRequests.sort(sortByUsername);
  sentRequests.sort(sortByUsername);
  acceptedFriends.sort(sortByUsername);
  res.json({ incomingRequests, sentRequests, friends: acceptedFriends });
});

app.post('/api/friends/requests/bulk', async (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to manage friend requests.' });

  const action = req.body?.action;
  if (action !== 'accept' && action !== 'decline') {
    return res.status(400).json({ error: 'Choose whether to accept or decline requests.' });
  }

  const incomingRequests = Array.from(friendships.values()).filter(friendship =>
    friendship.status === 'pending'
    && friendship.requesterId !== user.id
    && (friendship.userAId === user.id || friendship.userBId === user.id)
  );
  try {
    if (action === 'accept') {
      await updateFriendships(
        incomingRequests.map(friendship => ({ ...friendship, status: 'accepted' }))
      );
    } else {
      await updateFriendships([], incomingRequests);
    }
  } catch (error) {
    console.error(`Could not ${action} all friend requests:`, error);
    return res.status(500).json({ error: `Could not ${action} all friend requests. Please try again.` });
  }

  if (incomingRequests.length) {
    notifyFriendshipChanged(
      user.id,
      ...incomingRequests.map(friendship =>
        friendship.userAId === user.id ? friendship.userBId : friendship.userAId
      )
    );
  }
  res.json({ action, updated: incomingRequests.length });
});

app.post('/api/friends/:userId/request', async (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to send friend requests.' });

  const target = users.get(req.params.userId);
  if (!target || target.banned === true) {
    return res.status(404).json({ error: 'Account not found.' });
  }
  if (target.id === user.id) {
    return res.status(400).json({ error: 'You cannot send a friend request to yourself.' });
  }

  const existing = friendships.get(friendshipKey(user.id, target.id));
  if (existing) {
    const message = existing.status === 'accepted'
      ? 'You are already friends.'
      : existing.requesterId === user.id
        ? 'You already sent a friend request.'
        : 'This player already sent you a request. Review it in Friends.';
    return res.status(409).json({ error: message });
  }

  try {
    await setFriendship(makeFriendship(user.id, target.id, user.id, 'pending'));
  } catch (error) {
    console.error('Could not send friend request:', error);
    return res.status(500).json({ error: 'Could not send the friend request. Please try again.' });
  }
  notifyFriendshipChanged(user.id, target.id);
  res.status(201).json({ status: 'outgoing' });
});

app.delete('/api/friends/:userId/request', async (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to manage friend requests.' });

  const friendship = friendships.get(friendshipKey(user.id, req.params.userId));
  if (!friendship || friendship.status !== 'pending' || friendship.requesterId !== user.id) {
    return res.status(409).json({ error: 'There is no outgoing friend request to cancel.' });
  }
  try {
    await removeFriendship(friendship);
  } catch (error) {
    console.error('Could not cancel friend request:', error);
    return res.status(500).json({ error: 'Could not cancel the friend request. Please try again.' });
  }
  notifyFriendshipChanged(friendship.userAId, friendship.userBId);
  res.json({ status: 'none' });
});

app.post('/api/friends/:userId/accept', async (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to manage friend requests.' });

  const friendship = friendships.get(friendshipKey(user.id, req.params.userId));
  if (!friendship || friendship.status !== 'pending' || friendship.requesterId === user.id) {
    return res.status(409).json({ error: 'There is no incoming friend request to accept.' });
  }
  try {
    await setFriendship({ ...friendship, status: 'accepted' });
  } catch (error) {
    console.error('Could not accept friend request:', error);
    return res.status(500).json({ error: 'Could not accept the friend request. Please try again.' });
  }
  notifyFriendshipChanged(friendship.userAId, friendship.userBId);
  res.json({ status: 'friends' });
});

app.post('/api/friends/:userId/decline', async (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to manage friend requests.' });

  const friendship = friendships.get(friendshipKey(user.id, req.params.userId));
  if (!friendship || friendship.status !== 'pending' || friendship.requesterId === user.id) {
    return res.status(409).json({ error: 'There is no incoming friend request to decline.' });
  }
  try {
    await removeFriendship(friendship);
  } catch (error) {
    console.error('Could not decline friend request:', error);
    return res.status(500).json({ error: 'Could not decline the friend request. Please try again.' });
  }
  notifyFriendshipChanged(friendship.userAId, friendship.userBId);
  res.json({ status: 'none' });
});

app.delete('/api/friends/:userId', async (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to manage friends.' });

  const friendship = friendships.get(friendshipKey(user.id, req.params.userId));
  if (!friendship || friendship.status !== 'accepted') {
    return res.status(409).json({ error: 'You are not friends with this account.' });
  }
  try {
    await removeFriendship(friendship);
  } catch (error) {
    console.error('Could not remove friend:', error);
    return res.status(500).json({ error: 'Could not remove this friend. Please try again.' });
  }
  notifyFriendshipChanged(friendship.userAId, friendship.userBId);
  res.json({ status: 'none' });
});

app.get('/api/admin/banned-users', (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to access the admin panel.' });
  if (!isAdminUser(user)) return res.status(403).json({ error: 'Admin access required.' });

  const bannedUsers = Array.from(users.values())
    .filter(candidate => candidate.banned === true)
    .map(candidate => ({
      id: candidate.id,
      displayName: candidate.displayName,
      username: candidate.username
    }))
    .sort((a, b) => a.username.localeCompare(b.username));
  res.json({ users: bannedUsers });
});

app.patch('/api/admin/users/:userId/ban', async (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to access the admin panel.' });
  if (!isAdminUser(user)) return res.status(403).json({ error: 'Admin access required.' });

  const banned = req.body?.banned;
  if (typeof banned !== 'boolean') {
    return res.status(400).json({ error: 'Choose whether the account should be banned.' });
  }

  const target = users.get(req.params.userId);
  if (!target) return res.status(404).json({ error: 'Account not found.' });
  if (banned && isAdminUser(target)) {
    return res.status(403).json({ error: 'Admin accounts cannot be banned.' });
  }

  try {
    await setAccountBanned(target, banned);
  } catch (error) {
    console.error('Could not update account ban status:', error);
    return res.status(500).json({ error: 'Could not update the account ban status. Please try again.' });
  }

  if (banned) {
    removeRoomInvitations(invitation =>
      invitation.senderUserId === target.id || invitation.recipientUserId === target.id
    );
    for (const connectedSocket of io.sockets.sockets.values()) {
      if (connectedSocket.data.userId !== target.id) continue;
      connectedSocket.data.userId = null;
      connectedSocket.emit('accountBanned');
      connectedSocket.disconnect(true);
    }
  }

  res.json({
    user: {
      id: target.id,
      displayName: target.displayName,
      username: target.username,
      rating: target.rating,
      banned: target.banned === true,
      isAdmin: isAdminUser(target)
    }
  });
});

app.patch('/api/admin/users/:userId/rating', async (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to access the admin panel.' });
  if (!isAdminUser(user)) return res.status(403).json({ error: 'Admin access required.' });

  const rating = req.body?.rating;
  if (
    typeof rating !== 'number'
    || !Number.isFinite(rating)
    || Math.round(rating * 10) / 10 !== rating
    || rating < 0
    || rating > MAX_ADMIN_RATING
  ) {
    return res.status(400).json({
      error: `Elo must be from 0 to ${MAX_ADMIN_RATING}, with at most one decimal place.`
    });
  }

  const target = users.get(req.params.userId);
  if (!target) return res.status(404).json({ error: 'Account not found.' });

  const previousRating = target.rating;
  target.rating = rating;
  try {
    await saveUsers([target]);
  } catch (error) {
    target.rating = previousRating;
    console.error('Could not save admin Elo change:', error);
    return res.status(500).json({ error: 'Could not save the Elo change. Please try again.' });
  }

  res.json({
    user: {
      id: target.id,
      displayName: target.displayName,
      username: target.username,
      rating: target.rating
    }
  });
});

app.patch('/api/profile', async (req, res) => {
  const user = getUserFromCookie(req.headers.cookie || '');
  if (!user) return res.status(401).json({ error: 'Sign in to edit your profile.' });

  const payload = req.body || {};
  const displayName = typeof payload.displayName === 'string' ? payload.displayName.trim() : '';
  const username = payload.username === undefined
    ? user.username
    : typeof payload.username === 'string'
      ? payload.username.trim().toLowerCase()
      : '';
  if (
    displayName.length < 3 ||
    displayName.length > 20 ||
    !/^[a-zA-Z0-9_]{3,20}$/.test(username)
  ) {
    return res.status(400).json({
      error: 'Display name and username must each be 3-20 characters. Usernames may contain letters, numbers, and underscores.'
    });
  }

  if (Array.from(users.values()).some(candidate =>
    candidate.id !== user.id && candidate.username.toLowerCase() === username
  )) {
    return res.status(409).json({ error: 'That username is already taken.' });
  }

  const usernameChanged = username !== user.username.toLowerCase();
  if (isAdminUser(user) && usernameChanged) {
    return res.status(403).json({ error: 'Admin usernames cannot be changed while configured as admins.' });
  }
  const now = Date.now();
  const usernameChangeAvailableAt = (user.usernameChangedAt || 0) + USERNAME_CHANGE_COOLDOWN_MS;
  if (usernameChanged && now < usernameChangeAvailableAt) {
    return res.status(429).json({
      error: `You can change your username after ${new Date(usernameChangeAvailableAt).toLocaleDateString()}.`,
      usernameChangeAvailableAt
    });
  }

  const previous = {
    displayName: user.displayName,
    username: user.username,
    usernameChangedAt: user.usernameChangedAt
  };
  user.displayName = displayName;
  if (usernameChanged) {
    user.username = username;
    user.usernameChangedAt = now;
  }

  try {
    await saveUsers([user]);
  } catch (error) {
    Object.assign(user, previous);
    console.error('Could not save profile changes:', error);
    return res.status(500).json({ error: 'Could not save profile changes. Please try again.' });
  }

  res.json({ user: accountResponseUser(user) });
});

app.post('/api/signup', async (req, res) => {
  const payload = req.body || {};
  if (!validSignup(payload)) {
    return res.status(400).json({
      error: 'Use a display name (3-20 characters), username (3-20 letters, numbers, or underscores), and matching password of at least 8 characters.'
    });
  }

  const username = payload.username.trim().replace(/^@/, '').toLowerCase();
  if (ADMIN_USERNAMES.has(username)) {
    return res.status(403).json({ error: 'That username is reserved for an admin account.' });
  }
  if (Array.from(users.values()).some(user => user.username.toLowerCase() === username)) {
    return res.status(409).json({ error: 'That username is already taken.' });
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const user = {
    id: crypto.randomUUID(),
    displayName: payload.displayName.trim(),
    username,
    usernameChangedAt: Date.now(),
    passwordSalt: salt,
    passwordHash: passwordHash(payload.password, salt),
    rating: STARTING_RATING,
    ratedGames: 0,
    banned: false
  };

  users.set(user.id, user);
  try {
    await saveUsers([user]);
  } catch (error) {
    users.delete(user.id);
    console.error('Could not save new account:', error);
    return res.status(500).json({ error: 'Could not create the account. Please try again.' });
  }

  try {
    await createSession(user, req, res);
  } catch (error) {
    console.error('Could not save account session:', error);
    return res.status(500).json({ error: 'Your account was created, but sign-in could not be saved. Please sign in.' });
  }
  res.status(201).json({ user: accountResponseUser(user) });
});

app.post('/api/signin', async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length > 128) {
    return res.status(401).json({ error: 'Incorrect username or password.' });
  }
  const user = Array.from(users.values()).find(candidate => candidate.username.toLowerCase() === username);
  const submittedHash = passwordHash(password, user?.passwordSalt || 'invalid-account-salt');
  const expectedHash = user?.passwordHash || '0'.repeat(submittedHash.length);
  const matches = crypto.timingSafeEqual(Buffer.from(submittedHash, 'hex'), Buffer.from(expectedHash, 'hex'));

  if (!user || !matches) {
    return res.status(401).json({ error: 'Incorrect username or password.' });
  }
  if (user.banned === true) {
    return res.status(403).json({ error: 'This account is banned' });
  }

  try {
    await createSession(user, req, res);
  } catch (error) {
    console.error('Could not save account session:', error);
    return res.status(500).json({ error: 'Could not save your sign-in. Please try again.' });
  }
  res.json({ user: accountResponseUser(user) });
});

app.post('/api/signout', async (req, res) => {
  const token = getSessionToken(req.headers.cookie || '');
  const session = sessions.get(token);
  if (session) {
    sessions.delete(token);
    try {
      await deleteSession(token);
    } catch (error) {
      sessions.set(token, session);
      console.error('Could not revoke account session:', error);
      return res.status(500).json({ error: 'Could not sign out. Please try again.' });
    }
  }
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.json({ user: null });
});

app.post('/api/account/delete', async (req, res) => {
  const token = getSessionToken(req.headers.cookie || '');
  const session = sessions.get(token);
  const user = session ? users.get(session.userId) : null;
  if (!user) return res.status(401).json({ error: 'Sign in again before deleting your account.' });
  if (isAdminUser(user)) {
    return res.status(403).json({ error: 'Admin accounts cannot be deleted while configured as admins.' });
  }

  const username = typeof req.body?.username === 'string'
    ? req.body.username.trim().toLowerCase()
    : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length > 128) {
    return res.status(401).json({ error: 'Username or password is incorrect.' });
  }
  const submittedHash = passwordHash(password, user.passwordSalt);
  const passwordMatches = crypto.timingSafeEqual(
    Buffer.from(submittedHash, 'hex'),
    Buffer.from(user.passwordHash, 'hex')
  );
  if (username !== user.username.toLowerCase() || !passwordMatches) {
    return res.status(401).json({ error: 'Username or password is incorrect.' });
  }

  const isPlaying = Object.values(rooms).some(room =>
    room.players.some(player => player.userId === user.id)
  );
  if (isPlaying) {
    return res.status(409).json({ error: 'Leave your online room before deleting your account.' });
  }

  const userSessions = Array.from(sessions.entries())
    .filter(([, storedSession]) => storedSession.userId === user.id);
  let removedFriendships = [];
  users.delete(user.id);
  userSessions.forEach(([sessionToken]) => sessions.delete(sessionToken));

  let userDataSaved = false;
  try {
    if (pool) {
      await deleteUser(user.id);
      removedFriendships = await removeFriendshipsForUser(user.id);
    } else {
      await saveUsers();
      userDataSaved = true;
      removedFriendships = await removeFriendshipsForUser(user.id);
    }
  } catch (error) {
    users.set(user.id, user);
    userSessions.forEach(([sessionToken, storedSession]) => sessions.set(sessionToken, storedSession));
    if (!pool && userDataSaved) {
      try {
        await saveUsers();
      } catch (rollbackError) {
        console.error('Could not restore account data after deletion failed:', rollbackError);
      }
    }
    console.error('Could not delete account data:', error);
    return res.status(500).json({ error: 'Could not delete the account. Please try again.' });
  }

  let warning = null;
  if (!pool) {
    try {
      await saveSessions();
    } catch (error) {
      warning = 'The account was deleted, but old session data could not be cleaned up.';
      console.error(warning, error);
    }
  }

  removedFriendships.forEach(friendship => {
    const otherUserId = friendship.userAId === user.id
      ? friendship.userBId
      : friendship.userAId;
    notifyFriendshipChanged(otherUserId);
  });

  removeRoomInvitations(invitation =>
    invitation.senderUserId === user.id || invitation.recipientUserId === user.id
  );

  for (const connectedSocket of io.sockets.sockets.values()) {
    if (connectedSocket.data.userId === user.id) {
      connectedSocket.data.userId = null;
      connectedSocket.emit('accountDeleted');
    }
  }

  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
  res.json({ user: null, warning });
});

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

function getPublicPlayers(room) {
  return room.players.map(({ id, symbol, ping, account }) => ({
    id,
    symbol,
    ping,
    displayName: account?.displayName || 'Guest',
    account
  }));
}

function calculateRatingChange(player, opponent, score) {
  const expectedScore = 1 / (1 + 10 ** ((opponent.rating - player.rating) / 400));
  const kFactor = player.rating < 2400 ? 20 : 10;
  return Math.round(kFactor * (score - expectedScore) * 10) / 10;
}

async function finishGame(code, room, { winner, reason, winningCells, suppressRating = false }) {
  clearTimer(room);
  room.playerTimeRemaining = getPlayerTimes(room);
  room.turnStartedAt = null;
  const ratingResults = [];
  let ratingError = false;
  const [playerX, playerO] = ['X', 'O'].map(symbol =>
    room.players.find(player => player.symbol === symbol)
  );
  const userX = playerX?.userId ? users.get(playerX.userId) : null;
  const userO = playerO?.userId ? users.get(playerO.userId) : null;

  if (!suppressRating && !room.friendlyMode && userX && userO && userX.id !== userO.id) {
    const oldValues = [userX, userO].map(user => ({
      user,
      rating: user.rating,
      ratedGames: user.ratedGames
    }));
    const scoreX = winner === 'Draw' ? 0.5 : winner === 'X' ? 1 : 0;
    const scoreO = 1 - scoreX;
    const changeX = calculateRatingChange(userX, userO, scoreX);
    const changeO = calculateRatingChange(userO, userX, scoreO);
    userX.rating = Math.round((userX.rating + changeX) * 10) / 10;
    userO.rating = Math.round((userO.rating + changeO) * 10) / 10;
    userX.ratedGames++;
    userO.ratedGames++;

    try {
      await saveUsers([userX, userO]);
      ratingResults.push(
        { username: userX.username, rating: userX.rating, change: changeX },
        { username: userO.username, rating: userO.rating, change: changeO }
      );
    } catch (error) {
      oldValues.forEach(({ user, rating, ratedGames }) => {
        user.rating = rating;
        user.ratedGames = ratedGames;
      });
      ratingError = true;
      console.error('Could not save match ratings:', error);
    }
  }

  io.to(code).emit('gameOver', {
    winner,
    reason,
    board: room.board,
    lastMove: room.lastMove,
    moves: room.moves,
    playerTimesMs: getPlayerTimes(room),
    winningCells,
    friendlyMode: room.friendlyMode,
    ratingSuppressed: suppressRating,
    ratingResults,
    ratingError
  });
  removeRoomInvitations(invitation => invitation.roomCode === code);
  delete rooms[code];
}

function finishTimedOutGame(code, room, now = Date.now()) {
  const playerTimesMs = getPlayerTimes(room, now);
  room.playerTimeRemaining = playerTimesMs;
  room.turnStartedAt = null;

  const loser = room.turn;
  const winner = loser === 'X' ? 'O' : 'X';
  const reason = playerTimesMs[loser] === 0
    ? `Player ${loser} ran out of time. Player ${winner} wins!`
    : `Player ${loser} took too long to move. Player ${winner} wins!`;
  finishGame(code, room, { winner, reason });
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

function settleRoomClock(room) {
  clearTimer(room);
  room.playerTimeRemaining = getPlayerTimes(room);
  room.turnStartedAt = null;
}

function emitRoomGameState(code, room) {
  io.to(code).emit('gameState', {
    board: room.board,
    players: getPublicPlayers(room),
    spectatorCount: room.spectators.length,
    turn: room.turn,
    remainingMs: room.turnDeadline ? Math.max(0, room.turnDeadline - Date.now()) : TURN_TIME,
    playerTimesMs: getPlayerTimes(room),
    lastMove: room.lastMove,
    moves: room.moves
  });
}

function emitAdminCommand(code, player, command, senderName) {
  io.to(code).emit('chatMessage', {
    senderName,
    senderSymbol: player?.symbol || null,
    message: command,
    timestamp: Date.now()
  });
}

io.on('connection', socket => {
  socket.data.userId = getUserFromCookie(socket.request.headers.cookie || '')?.id || null;

  socket.emit('invitationList', getRoomInvitations(socket.data.userId));

  socket.on('requestInvitations', () => {
    if (!socket.data.userId) {
      socket.emit('invitationList', []);
      return;
    }
    socket.emit('invitationList', getRoomInvitations(socket.data.userId));
  });

  socket.on('inviteFriend', (payload, callback) => {
    const respond = result => {
      if (typeof callback === 'function') callback(result);
    };
    const inviter = socket.data.userId ? users.get(socket.data.userId) : null;
    const friendId = typeof payload?.friendId === 'string' ? payload.friendId : '';
    const roomCode = typeof payload?.roomCode === 'string' ? payload.roomCode.trim() : '';
    const friend = users.get(friendId);
    const room = rooms[roomCode];
    const player = room?.players.find(candidate =>
      candidate.id === socket.id && candidate.userId === inviter?.id
    );

    if (!inviter || !friend || friend.banned === true) {
      respond({ ok: false, error: 'Could not find that friend.' });
      return;
    }
    if (!roomCode || !socket.rooms.has(roomCode) || !player) {
      respond({ ok: false, error: 'Join a room as a player before inviting a friend.' });
      return;
    }
    if (getFriendshipStatus(inviter.id, friend.id) !== 'friends') {
      respond({ ok: false, error: 'You can only invite accepted friends.' });
      return;
    }

    const existing = Array.from(roomInvitations.values()).find(invitation =>
      invitation.roomCode === roomCode
      && invitation.senderSocketId === socket.id
      && invitation.recipientUserId === friend.id
    );
    if (!existing) {
      const id = crypto.randomBytes(12).toString('hex');
      roomInvitations.set(id, {
        id,
        roomCode,
        senderSocketId: socket.id,
        senderUserId: inviter.id,
        senderDisplayName: inviter.displayName,
        senderUsername: inviter.username,
        recipientUserId: friend.id
      });
      notifyRoomInvitations(friend.id);
    }
    respond({ ok: true });
  });

  socket.on('profileUpdated', () => {
    const user = socket.data.userId ? users.get(socket.data.userId) : null;
    if (!user) return;

    for (const [code, room] of Object.entries(rooms)) {
      const player = room.players.find(candidate =>
        candidate.id === socket.id && candidate.userId === user.id
      );
      if (!player) continue;

      player.account = publicUser(user);
      io.to(code).emit('playerNameUpdate', {
        symbol: player.symbol,
        displayName: user.displayName
      });
    }
  });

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
    const friendlyMode = payload?.friendlyMode === true;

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

    const user = socket.data.userId ? users.get(socket.data.userId) : null;
    if (
      user &&
      !asSpectator &&
      existingRoom?.players.some(player => player.userId === user.id && player.id !== socket.id)
    ) {
      return socket.emit('joinError', 'You cannot play against another session of your own account.');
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
        initialGameTimeMs: gameTimeMinutes * 60 * 1000,
        playerTimeRemaining: {
          X: gameTimeMinutes * 60 * 1000,
          O: gameTimeMinutes * 60 * 1000
        },
        moveTimeMs: moveTimeSeconds * 1000,
        friendlyMode,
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
      r.players.push({
        id: socket.id,
        symbol,
        ping: null,
        userId: user?.id || null,
        account: user ? publicUser(user) : null
      });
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

    if (user && r.players.some(player => player.id === socket.id)) {
      removeRoomInvitations(invitation =>
        invitation.roomCode === code && invitation.recipientUserId === user.id
      );
    }

    io.to(code).emit('gameState', {
      board: r.board,
      players: getPublicPlayers(r),
      spectatorCount: r.spectators.length,
      turn: r.turn,
      remainingMs: r.turnDeadline ? Math.max(0, r.turnDeadline - Date.now()) : TURN_TIME,
      playerTimesMs: getPlayerTimes(r),
      moves: r.moves
    });
    io.to(code).emit('pingUpdate', getPublicPlayers(r));
    io.to(code).emit('spectatorUpdate', r.spectators.length);
  });

  socket.on('sendChatMessage', payload => {
    const roomCode = typeof payload?.roomCode === 'string' ? payload.roomCode.trim() : '';
    const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
    if (!roomCode || !message || message.length > 300 || !socket.rooms.has(roomCode)) return;

    const room = rooms[roomCode];
    if (!room) return;
    const player = room.players.find(candidate => candidate.id === socket.id);
    const isSpectator = room.spectators.includes(socket.id);
    if (!player && !isSpectator) return;

    const user = socket.data.userId ? users.get(socket.data.userId) : null;
    io.to(roomCode).emit('chatMessage', {
      senderName: player?.account?.displayName || (player ? 'Guest' : user?.displayName || 'Spectator'),
      senderSymbol: player?.symbol || null,
      message,
      timestamp: Date.now()
    });
  });

  socket.on('roomCommand', async payload => {
    const roomCode = typeof payload?.roomCode === 'string' ? payload.roomCode.trim() : '';
    const command = typeof payload?.command === 'string' ? payload.command.trim() : '';
    if (!roomCode || !command || command.length > 80 || !socket.rooms.has(roomCode)) {
      return;
    }

    const room = rooms[roomCode];
    if (!room) return;
    const actor = room.players.find(player => player.id === socket.id);
    const isSpectator = room.spectators.includes(socket.id);
    if (!actor && !isSpectator) return;

    const user = socket.data.userId ? users.get(socket.data.userId) : null;
    if (!isAdminUser(user)) return;
    emitAdminCommand(roomCode, actor, command, user.displayName);

    const [name, ...args] = command.split(/\s+/);
    const commandName = name.toLowerCase();
    if (commandName === '/time' && !args.length) return;
    const activeGame = () => {
      if (room.players.length < 2 || !room.turnDeadline) {
        return false;
      }
      if (Date.now() >= room.turnGraceDeadline) {
        finishTimedOutGame(roomCode, room);
        return false;
      }
      return true;
    };

    if (commandName === '/win' || commandName === '/lose') {
      if (args.length || !actor) return;
      if (!activeGame()) return;

      const opponent = room.players.find(player => player.id !== socket.id);
      if (!opponent) return;
      const winner = commandName === '/win' ? actor.symbol : opponent.symbol;
      const reason = commandName === '/win'
        ? `Player ${actor.symbol} wins by admin command.`
        : `Player ${actor.symbol} loses by admin command. Player ${opponent.symbol} wins!`;
      await finishGame(roomCode, room, { winner, reason, suppressRating: true });
      return;
    }

    if (commandName === '/undo') {
      if (args.length > 1 || (args.length === 1 && !/^[1-9]\d*$/.test(args[0]))) {
        return;
      }
      if (!activeGame()) return;
      if (!actor) return;
      if (room.turn !== actor.symbol) return;

      const count = args.length ? Number(args[0]) : 1;
      if (!Number.isSafeInteger(count) || count > room.moves.length) {
        return;
      }

      settleRoomClock(room);
      for (let index = 0; index < count; index++) {
        const move = room.moves.pop();
        const timeAdded = Number.isFinite(move.timeAddedMs) ? move.timeAddedMs : room.moveTimeMs;
        room.playerTimeRemaining[move.symbol] = Math.max(
          0,
          room.playerTimeRemaining[move.symbol] - timeAdded
        );
      }

      room.board = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
      room.moves.forEach(move => {
        room.board[move.row][move.col] = move.symbol;
      });
      const lastMove = room.moves[room.moves.length - 1];
      room.lastMove = lastMove ? { row: lastMove.row, col: lastMove.col } : null;
      room.turn = lastMove ? (lastMove.symbol === 'X' ? 'O' : 'X') : 'X';

      startTimer(roomCode);
      emitRoomGameState(roomCode, room);
      return;
    }

    if (commandName === '/swap') {
      if (args.length) return;
      if (!activeGame()) return;

      settleRoomClock(room);
      room.board = room.board.map(row => row.map(symbol =>
        symbol === 'X' ? 'O' : symbol === 'O' ? 'X' : null
      ));
      room.moves.forEach(move => {
        move.symbol = move.symbol === 'X' ? 'O' : 'X';
      });
      room.players.forEach(player => {
        player.symbol = player.symbol === 'X' ? 'O' : 'X';
        io.to(player.id).emit('playerAssigned', {
          symbol: player.symbol,
          roomCode
        });
      });
      [room.playerTimeRemaining.X, room.playerTimeRemaining.O] = [
        room.playerTimeRemaining.O,
        room.playerTimeRemaining.X
      ];
      startTimer(roomCode);
      emitRoomGameState(roomCode, room);
      return;
    }

    if (commandName === '/kick') {
      if (args.length !== 1 || !/^(x|o|all)$/i.test(args[0])) {
        return;
      }

      const requestedTarget = args[0].toLowerCase();
      if (requestedTarget === 'all') {
        clearTimer(room);
        removeRoomInvitations(invitation => invitation.roomCode === roomCode);
        delete rooms[roomCode];
        const roomSockets = await io.in(roomCode).fetchSockets();
        roomSockets.forEach(roomSocket => {
          roomSocket.emit('roomKicked', { reason: 'The room was closed by an admin.' });
          roomSocket.leave(roomCode);
        });
        return;
      }

      const target = requestedTarget
        ? room.players.find(player => player.symbol === requestedTarget.toUpperCase())
        : null;
      if (!target) return;

      const targetSocket = io.sockets.sockets.get(target.id);
      if (room.players.length === 2) {
        const winner = target.symbol === 'X' ? 'O' : 'X';
        await finishGame(roomCode, room, {
          winner,
          reason: `Player ${target.symbol} was kicked. Player ${winner} wins!`,
          suppressRating: true
        });
      } else {
        clearTimer(room);
        room.players = room.players.filter(player => player.id !== target.id);
        room.spectators = room.spectators.filter(id => id !== target.id);
        removeRoomInvitations(invitation => invitation.roomCode === roomCode);
        delete rooms[roomCode];
      }

      targetSocket?.emit('roomKicked', { reason: 'You were kicked from the room. Elo was not changed.' });
      targetSocket?.leave(roomCode);
      return;
    }

    if (commandName === '/time') {
      if (args.length < 2 || !/^(x|o|all)$/i.test(args[0])) {
        return;
      }

      const target = args[0].toLowerCase();
      const action = args[1].toLowerCase();
      const validActions = ['set', 'reduce', 'add', 'reset'];
      if (!validActions.includes(action)) {
        return;
      }
      if (
        (action === 'reset' && args.length !== 2)
        || (action !== 'reset' && (
          args.length !== 3
          || !/^\d+$/.test(args[2])
          || !Number.isSafeInteger(Number(args[2]))
          || Number(args[2]) > Math.floor(Number.MAX_SAFE_INTEGER / 1000)
        ))
      ) {
        return;
      }
      if (!activeGame()) return;

      const seconds = action === 'reset' ? null : Number(args[2]);
      const changeMs = seconds === null ? null : seconds * 1000;
      const targets = target === 'all' ? ['X', 'O'] : [target.toUpperCase()];
      const currentTimes = getPlayerTimes(room);
      if (action === 'add' && targets.some(symbol =>
        currentTimes[symbol] + changeMs > Number.MAX_SAFE_INTEGER
      )) {
        return;
      }

      settleRoomClock(room);
      targets.forEach(symbol => {
        if (action === 'set') {
          room.playerTimeRemaining[symbol] = changeMs;
        } else if (action === 'reduce') {
          room.playerTimeRemaining[symbol] = Math.max(0, room.playerTimeRemaining[symbol] - changeMs);
        } else if (action === 'add') {
          room.playerTimeRemaining[symbol] += changeMs;
        } else {
          room.playerTimeRemaining[symbol] = room.initialGameTimeMs;
        }
      });

      startTimer(roomCode);
      return;
    }

  });

  socket.on('cancelWait', code => {
    if (typeof code !== 'string' || !code.trim()) return;
    removeRoomInvitations(invitation =>
      invitation.roomCode === code && invitation.senderSocketId === socket.id
    );
    const r = rooms[code];
    if (!r) return;
    socket.leave(code);
    if (r.players.length < 2) {
      clearTimer(r);
      removeRoomInvitations(invitation => invitation.roomCode === code);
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
    r.moves.push({ row, col, symbol: player.symbol, timeAddedMs: r.moveTimeMs });
    const winningCells = findWinningCells(r.board, row, col, player.symbol);
    if (winningCells.length) {
      clearTimer(r);
      r.turnStartedAt = null;
      finishGame(roomCode, r, {
        winner: player.symbol,
        reason: `Player ${player.symbol} wins!`,
        winningCells
      });
    } else {
      r.turn = r.turn === 'X' ? 'O' : 'X';
      startTimer(roomCode);
      io.to(roomCode).emit('gameState', {
        board: r.board,
        players: getPublicPlayers(r),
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

    const winner = player.symbol === 'X' ? 'O' : 'X';
    finishGame(code, r, {
      winner,
      reason: `Player ${player.symbol} resigned. Player ${winner} wins!`
    });
  });

  socket.on('offerDraw', code => {
    const r = rooms[code];
    if (r && r.players.length >= 2) socket.to(code).emit('drawOffered');
  });

  socket.on('respondDraw', ({ roomCode, accepted }) => {
    const r = rooms[roomCode];
    if (!r || r.players.length < 2) return;

    if (accepted) {
      finishGame(roomCode, r, {
        winner: 'Draw',
        reason: 'Match ended in a Draw by agreement!'
      });
    } else {
      socket.to(roomCode).emit('drawDeclined');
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
      io.to(roomCode).emit('pingUpdate', getPublicPlayers(r));
    }
  });

  socket.on('disconnect', () => {
    removeRoomInvitations(invitation => invitation.senderSocketId === socket.id);
    for (const [code, r] of Object.entries(rooms)) {
      const pIdx = r.players.findIndex(p => p.id === socket.id);
      if (pIdx !== -1) {
        if (r.players.length === 2) {
          const loser = r.players[pIdx].symbol;
          const winner = loser === 'X' ? 'O' : 'X';
          finishGame(code, r, {
            winner,
            reason: `Player ${loser} disconnected. Player ${winner} wins!`
          });
        } else {
          clearTimer(r);
          removeRoomInvitations(invitation => invitation.roomCode === code);
          delete rooms[code];
        }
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
async function startServer() {
  await initializeStorage();
  server.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
}

startServer().catch(async error => {
  console.error('Could not initialize account storage:', error);
  if (pool) {
    await pool.end();
  }
  process.exitCode = 1;
});
