// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The demo account passwords of the test servers.
 *
 * iHub ships the local accounts `admin` and `user` without a password: a new
 * installation generates random ones on first start, unless
 * `IHUB_DEMO_ADMIN_PASSWORD` / `IHUB_DEMO_USER_PASSWORD` preset them
 * (server/utils/demoAccountPasswords.js). Test servers preset them.
 *
 * Importing this module sets both variables in this process when they are not
 * set yet, so every server a launcher starts with `...process.env` inherits
 * them, and specs sign in with the same values. Set the variables yourself to
 * run the suites against an installation of your own.
 *
 * The fallbacks exist only here, for servers these suites create; iHub itself
 * knows no demo password.
 */
process.env.IHUB_DEMO_ADMIN_PASSWORD ||= 'e2e-demo-admin';
process.env.IHUB_DEMO_USER_PASSWORD ||= 'e2e-demo-user';

/** The demo administrator (`user_demo_admin`, group `admins`). */
export const DEMO_ADMIN = Object.freeze({
  username: 'admin',
  password: process.env.IHUB_DEMO_ADMIN_PASSWORD
});

/** The demo user (`user_demo_user`, group `users`). */
export const DEMO_USER = Object.freeze({
  username: 'user',
  password: process.env.IHUB_DEMO_USER_PASSWORD
});
