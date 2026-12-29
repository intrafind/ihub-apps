// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An installation for tests of the switch-over: the golden harness (real
 * storage, a scripted model) with its configuration on disk, because an import
 * writes apps, integrations and group grants there. Import it before any
 * server module.
 *
 * Groups: `admins` (full admin), `editors` (content admin), `users`.
 *
 * @module tests/helpers/switchOverEnv
 */
import { startGoldenEnv } from '../golden/harness.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureMasterKey } from '../../crypto/KeyProvider.js';
import configStore from '../../services/config/ConfigStore.js';
import { getContentsPath } from '../../utils/contentsPath.js';
import { MODEL } from './appRunEnv.js';
import { scriptedModel } from './scriptedModel.js';

const group = (id, permissions) => ({
  id,
  name: id,
  permissions: { apps: [], models: ['*'], prompts: [], integrations: [], ...permissions }
});

const GROUPS = {
  groups: {
    admins: group('admins', { apps: ['*'], integrations: ['*'], adminAccess: true }),
    editors: group('editors', { contentAdmin: true }),
    users: group('users', { apps: ['*'] })
  }
};

export async function startSwitchOverEnv() {
  const root = getContentsPath();
  await fs.mkdir(path.join(root, 'config'), { recursive: true });
  await fs.mkdir(path.join(root, 'apps'), { recursive: true });
  const write = (file, data) => fs.writeFile(path.join(root, file), JSON.stringify(data));
  await write('config/groups.json', GROUPS);
  await write('config/integrations.json', { installed: [] });
  await ensureMasterKey();
  const features = { switchOver: true, projects: true, integrations: true };
  const env = await startGoldenEnv({
    features,
    models: [MODEL],
    groups: GROUPS,
    platform: { auth: {}, defaultLanguage: 'en' }
  });
  // The configuration is written through the storage, which has a directory of its own here.
  await configStore.writeJson('config/groups.json', GROUPS);
  return Object.assign(env, {
    modelId: MODEL.id,
    user: (id, groups) => env.principal({ id, name: id, groups }),
    setFeature(id, on) {
      features[id] = on;
      env.configCache.setCacheEntry('config/features.json', { runLog: true, ...features });
    },
    /** Script the model for one test; the script must be used exactly. */
    script(t, turns) {
      env.model = scriptedModel(turns);
      const { model } = env;
      t.after(() => model.assertDone());
    }
  });
}
