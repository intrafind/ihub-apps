// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { enhanceUserGroups } from '../utils/authorization.js';
import { generateJwt } from '../utils/tokenService.js';
import {
  equalsIgnoreCase,
  hashPasswordWithUserId,
  loadUsers,
  saveUsers,
  updateUsersFile
} from '../utils/userManager.js';
import configCache from '../configCache.js';
import { ensureFirstUserIsAdmin } from '../utils/adminRescue.js';
import { localUsersFile } from '../utils/contentsPath.js';
import {
  LoginLockedError,
  clearFailedLogins,
  lockoutKey,
  reserveLoginAttempt,
  resolveLockoutConfig,
  settleLoginAttempt
} from '../utils/loginLockout.js';
import { recordSessionGeneration } from '../utils/localSessionGeneration.js';
import { ServiceError } from '../utils/ServiceError.js';

const DUMMY_USER_ID = 'nonexistent-user';
const DUMMY_PASSWORD_HASH = '$2a$12$n6wyln4ERyOHBD6UAx2fAOkt0F7nX0x6X2ZiYAbBVvK7i7diOaJjG';

/**
 * Password checks allowed to run at once in this process. A bcrypt check at
 * cost 12 takes about 300 ms of CPU on the main thread; a flood of sign-ins
 * would otherwise interleave hundreds of them and starve every other request.
 * Further checks wait their turn. ponytail: the queue is unbounded; the
 * sign-in rate limiters bound how many requests can wait.
 */
const MAX_CONCURRENT_PASSWORD_CHECKS = 2;
let passwordChecksRunning = 0;
const passwordCheckQueue = [];

/**
 * Run `check` once a password-check slot is free.
 *
 * @template T
 * @param {() => Promise<T>} check
 * @returns {Promise<T>}
 */
async function withPasswordCheckSlot(check) {
  if (passwordChecksRunning < MAX_CONCURRENT_PASSWORD_CHECKS) passwordChecksRunning += 1;
  // The releasing check hands its slot straight to us, so the count stays.
  else await new Promise(resolve => passwordCheckQueue.push(resolve));
  try {
    return await check();
  } finally {
    const next = passwordCheckQueue.shift();
    if (next) next();
    else passwordChecksRunning -= 1;
  }
}

/**
 * Verify password against hash using user ID
 * @param {string} password - Plain text password
 * @param {string} userId - User ID used during hashing
 * @param {string} hash - Stored password hash
 * @returns {Promise<boolean>} True if password matches
 */
export async function verifyPasswordWithUserId(password, userId, hash) {
  // Combine password with user ID same way as during hashing
  const passwordWithUserId = `${userId}:${password}`;

  return withPasswordCheckSlot(() => bcrypt.compare(passwordWithUserId, hash));
}

/**
 * Local authentication middleware
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next function
 */
export default function localAuthMiddleware(req, res, next) {
  // Local auth middleware now only handles local authentication setup
  // JWT token validation is handled by the unified jwtAuthMiddleware

  // This middleware is now primarily a placeholder for any local auth specific logic
  // The actual JWT validation happens in jwtAuthMiddleware

  next();
}

/**
 * Login function for local authentication
 * @param {string} username - Username or email
 * @param {string} password - Password
 * @param {Object} localAuthConfig - Local auth configuration
 * @returns {Object} Login result with user and token
 * @throws {LoginLockedError} While the account is locked after repeated failures
 *   (`localAuthConfig.lockout`, see utils/loginLockout.js)
 */
export async function loginUser(username, password, localAuthConfig) {
  const usersConfig = loadUsers(localUsersFile(localAuthConfig));
  const users = usersConfig.users || {};

  // Find user by username or email (case-insensitive)
  const user = Object.values(users).find(
    u => equalsIgnoreCase(u.username, username) || equalsIgnoreCase(u.email, username)
  );

  // Reserve the attempt before any password is checked: a locked account is
  // refused here, and attempts sent in parallel cannot all slip past the check
  // while the comparison runs.
  const lockout = resolveLockoutConfig(localAuthConfig);
  const key = lockoutKey(user, username);
  let reservation = null;
  if (lockout.enabled) {
    reservation = await reserveLoginAttempt(key, lockout);
    if (reservation.waitMs > 0) throw new LoginLockedError(Math.ceil(reservation.waitMs / 1000));
  }

  // Only a sign-in that goes through settles as a success; a right password on
  // a disabled account does not clear the count.
  let signedIn = false;
  try {
    if (!user) {
      await verifyPasswordWithUserId(password, DUMMY_USER_ID, DUMMY_PASSWORD_HASH);
      throw new Error('Invalid credentials');
    }
    // Verify password using user ID
    const isValidPassword = await verifyPasswordWithUserId(password, user.id, user.passwordHash);
    if (!isValidPassword) {
      throw new Error('Invalid credentials');
    }

    // Check if user is active
    if (user.active === false) {
      throw new Error('Account is disabled');
    }
    signedIn = true;
  } finally {
    if (reservation) await settleLoginAttempt(key, lockout, signedIn, reservation.shared);
  }

  return issueLocalSession(user, localAuthConfig);
}

/**
 * A new session for a local user: the user as the client sees it and a signed
 * token for the `authToken` cookie.
 *
 * @param {Object} user - The user's record in users.json
 * @param {Object} localAuthConfig - `platform.localAuth`
 * @returns {Promise<{user: Object, token: string, expiresIn: number}>}
 */
export async function issueLocalSession(user, localAuthConfig) {
  // Create user response object (without sensitive information)
  let userResponse = {
    id: user.id,
    username: user.username,
    name: user.name,
    email: user.email,
    groups: user.internalGroups || ['users'],
    authenticated: true,
    authMethod: 'local'
  };

  // Enhance user with authenticated group
  const platform = configCache.getPlatform() || {};
  const authConfig = platform.auth || {};

  userResponse = enhanceUserGroups(userResponse, authConfig);

  // Admin rescue: Ensure first user gets admin rights if no admin exists
  const usersFilePath = localUsersFile(localAuthConfig);
  userResponse = await ensureFirstUserIsAdmin(userResponse, 'local', usersFilePath);

  // Create JWT token using centralized token service. The session generation
  // ends this session when the user changes their password elsewhere.
  const sessionTimeoutMinutes = localAuthConfig.sessionTimeoutMinutes || 480;
  const { token, expiresIn: sessionTimeoutSeconds } = generateJwt(userResponse, {
    authMode: 'local',
    expiresInMinutes: sessionTimeoutMinutes,
    additionalClaims: { sessionGeneration: recordSessionGeneration(user) }
  });

  return {
    user: userResponse,
    token: token,
    expiresIn: sessionTimeoutSeconds
  };
}

/** Shortest password a local user may choose; the admin user editor asks the same. */
export const MIN_PASSWORD_LENGTH = 6;
/** Longest password accepted, as at sign-in. */
export const MAX_PASSWORD_LENGTH = 1024;

/**
 * Whether local users may change their own password (`localAuth.allowPasswordChange`).
 * Off unless the admin turned it on.
 *
 * @param {Object} [localAuthConfig] - `platform.localAuth`
 * @returns {boolean}
 */
export function isPasswordChangeAllowed(localAuthConfig) {
  return localAuthConfig?.enabled === true && localAuthConfig.allowPasswordChange === true;
}

/**
 * Change a local user's own password.
 *
 * The current password is checked like a sign-in: a wrong one counts towards
 * the account lockout (`localAuth.lockout`), so a session left open cannot be
 * used to guess the password. The new password ends every other session of
 * the user (see utils/localSessionGeneration.js), the one that made the change
 * included: give it a new one with {@link renewLocalSession}.
 *
 * @param {string} userId - The signed-in user's id
 * @param {unknown} currentPassword - As typed
 * @param {unknown} newPassword - As typed
 * @param {Object} localAuthConfig - `platform.localAuth`
 * @returns {Promise<void>}
 * @throws {ServiceError} `CURRENT_PASSWORD_INVALID`, `PASSWORD_TOO_SHORT`,
 *   `PASSWORD_TOO_LONG`, `PASSWORD_UNCHANGED`, `BAD_REQUEST`, `FORBIDDEN`, `CONFLICT`
 * @throws {LoginLockedError} While the account is locked after repeated failures
 */
export async function changeOwnPassword(userId, currentPassword, newPassword, localAuthConfig) {
  if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
    throw new ServiceError('BAD_REQUEST', 'currentPassword is required');
  }
  if (typeof newPassword !== 'string' || newPassword.length === 0) {
    throw new ServiceError('BAD_REQUEST', 'newPassword is required');
  }
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new ServiceError(
      'PASSWORD_TOO_SHORT',
      `The new password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
      { details: { minLength: MIN_PASSWORD_LENGTH } }
    );
  }
  if (newPassword.length > MAX_PASSWORD_LENGTH || currentPassword.length > MAX_PASSWORD_LENGTH) {
    throw new ServiceError(
      'PASSWORD_TOO_LONG',
      `A password can be at most ${MAX_PASSWORD_LENGTH} characters long`,
      { details: { maxLength: MAX_PASSWORD_LENGTH } }
    );
  }
  if (newPassword === currentPassword) {
    throw new ServiceError(
      'PASSWORD_UNCHANGED',
      'The new password must differ from the current one'
    );
  }

  const usersFilePath = localUsersFile(localAuthConfig);
  const users = loadUsers(usersFilePath).users || {};
  const user = Object.hasOwn(users, userId) ? users[userId] : undefined;
  // Only an active local account with a password of its own: an OIDC or LDAP
  // user recorded in users.json has none to change here.
  if (!user?.passwordHash || user.active === false) {
    throw new ServiceError('FORBIDDEN', 'This account has no password that can be changed here');
  }

  const lockout = resolveLockoutConfig(localAuthConfig);
  const key = lockoutKey(user);
  let reservation = null;
  if (lockout.enabled) {
    reservation = await reserveLoginAttempt(key, lockout);
    if (reservation.waitMs > 0) throw new LoginLockedError(Math.ceil(reservation.waitMs / 1000));
  }
  let valid = false;
  try {
    valid = await verifyPasswordWithUserId(currentPassword, user.id, user.passwordHash);
  } finally {
    if (reservation) await settleLoginAttempt(key, lockout, valid, reservation.shared);
  }
  if (!valid) {
    throw new ServiceError('CURRENT_PASSWORD_INVALID', 'The current password is not correct');
  }
  // Equal in effect, not only in text: bcrypt reads the first 72 bytes, so a
  // longer password that differs only after them would leave the old one valid.
  if (await verifyPasswordWithUserId(newPassword, user.id, user.passwordHash)) {
    throw new ServiceError(
      'PASSWORD_UNCHANGED',
      'The new password must differ from the current one'
    );
  }

  // Hashed before the write (slow); the salt is the user id.
  const newPasswordHash = await hashPasswordWithUserId(newPassword, user.id);
  let updated = false;
  let changedMeanwhile = false;
  await updateUsersFile(usersFilePath, usersConfig => {
    const target = Object.hasOwn(usersConfig.users, userId) ? usersConfig.users[userId] : null;
    // The password was checked against what was read above: if an admin set a
    // new one (or removed the account) in between, the check no longer holds.
    if (!target || target.passwordHash !== user.passwordHash || target.active === false) {
      changedMeanwhile = true;
      return false;
    }
    changedMeanwhile = false;
    target.passwordHash = newPasswordHash;
    target.sessionGeneration = recordSessionGeneration(target) + 1;
    target.updatedAt = new Date().toISOString();
    updated = true;
    return true;
  });
  if (changedMeanwhile || !updated) {
    throw new ServiceError('CONFLICT', 'The account was changed in the meantime. Try again.');
  }

  await clearFailedLogins(key);
}

/**
 * A new session for a local user, from their record as stored now: after a
 * password change, whose new session generation ended the one they had.
 *
 * @param {string} userId - The user's id
 * @param {Object} localAuthConfig - `platform.localAuth`
 * @returns {Promise<{user: Object, token: string, expiresIn: number}>}
 * @throws {ServiceError} `FORBIDDEN` when the account is gone or disabled
 */
export async function renewLocalSession(userId, localAuthConfig) {
  const users = loadUsers(localUsersFile(localAuthConfig)).users || {};
  const user = Object.hasOwn(users, userId) ? users[userId] : undefined;
  if (!user || user.active === false) {
    throw new ServiceError('FORBIDDEN', 'The account is no longer available');
  }
  return issueLocalSession(user, localAuthConfig);
}

/**
 * Create a new user (for admin use)
 * @param {Object} userData - User data
 * @param {string} usersFilePath - Path to users.json file
 * @returns {Object} Created user (without password)
 */
export async function createUser(userData, usersFilePath) {
  const { username, email, password, name, internalGroups = ['users'], active = true } = userData;

  if (!username || !email || !password || !name) {
    throw new Error('Missing required fields: username, email, password, name');
  }

  const usersConfig = loadUsers(usersFilePath);
  const users = usersConfig.users || {};

  // Check if user already exists (case-insensitive)
  const existingUser = Object.values(users).find(
    u => equalsIgnoreCase(u.username, username) || equalsIgnoreCase(u.email, email)
  );

  if (existingUser) {
    throw new Error('User with this username or email already exists');
  }

  // Create user ID first (needed for password hashing)
  const userId = `user_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;

  // Hash password with user ID for unique hash
  const passwordHash = await hashPasswordWithUserId(password, userId);

  // Create user object
  const newUser = {
    id: userId,
    username,
    email,
    name,
    internalGroups,
    active,
    passwordHash,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  // Add user to config
  users[userId] = newUser;
  usersConfig.users = users;

  // `saveUsers` is the only writer of this file: it goes through the
  // `ConfigStore`, refreshes the cache entry and tells the other cluster
  // workers to re-read it. Writing the file here directly — as this did —
  // left every other worker authenticating against a users file it still
  // believed was current, and the next save from one of them rewrote the
  // whole file from that stale snapshot, dropping the new user.
  await saveUsers(usersConfig, usersFilePath);

  // Return user without sensitive data

  const { passwordHash: _pw, ...userResponse } = newUser;
  return userResponse;
}
