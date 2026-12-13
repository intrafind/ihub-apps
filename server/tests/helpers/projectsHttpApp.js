// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The projects API (`/api/projects`, `/api/admin/projects`) as a real Express
 * app for supertest: the body parsers the server installs (JSON, and nested
 * form keys, `middleware/setup.js`), multipart through the routes' own
 * receivers, the global error middleware, and a stand-in for sign-in that
 * takes the user named by the `x-test-user` header.
 *
 * Used where a test needs what only HTTP has: the `Origin` and
 * `Sec-Fetch-Site` headers, a form-encoded body, an upload. Create the
 * configuration first (`ifinderTierHarness.js`); this module reads it at
 * request time.
 */
import express from 'express';

/**
 * @param {Object<string, Object>} users - `x-test-user` value → user; no header is anonymous
 * @returns {Promise<import('express').Express>}
 */
export async function createProjectsHttpApp(users) {
  const { default: registerProjectRoutes } = await import('../../routes/projectRoutes.js');
  const { default: registerAdminProjectsRoutes } = await import('../../routes/admin/projects.js');
  const { default: errorHandler } = await import('../../middleware/errorHandler.js');
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ limit: '10mb', extended: true }));
  app.use((req, _res, next) => {
    const user = users[req.get('x-test-user')];
    req.user = user
      ? { ...user, groups: [...(user.groups || [])] }
      : { id: 'anonymous', groups: ['anonymous'] };
    next();
  });
  registerProjectRoutes(app);
  registerAdminProjectsRoutes(app);
  app.use(errorHandler);
  return app;
}
