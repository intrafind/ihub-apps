// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomUUID } from 'node:crypto';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import multer from 'multer';
import yauzl from 'yauzl';
import { z } from 'zod';
import { ZipArchive } from 'archiver';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { etagForIds, responseEtag } from '../../utils/etag.js';
import { assertValidId, resolveAndValidatePath } from '../../utils/pathSecurity.js';
import { requireFeature } from '../../featureRegistry.js';
import configCache from '../../configCache.js';
import registryService from '../../services/marketplace/RegistryService.js';
import { removeMarketplaceInstallation } from '../../utils/installationCleanup.js';
import {
  getSkillContent,
  getSkillResource,
  getSkillsDirectory,
  getSkillPath,
  getSystemSkillsDirectory,
  isSystemSkill,
  listSkillFiles,
  validateSkillDirectory,
  validateSkillName
} from '../../services/skillLoader.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { assertMayManageContent, manageableContent } from '../../utils/contentAdminScope.js';
import { grantNewContentToCreator } from '../../services/contentAdminGrant.js';
import { contentAdminAuth } from '../../middleware/contentAdminAuth.js';
import { logAudit } from '../../services/AuditLogService.js';
import { loadUsers } from '../../utils/userManager.js';
import { localUsersFile } from '../../utils/contentsPath.js';
import { userPromptPermissions } from '../../services/prompts/userPromptAccess.js';
import {
  getUserSkillRepository,
  isUserSkillId
} from '../../services/skills/UserSkillRepository.js';
import { userSkillSettings } from '../../services/skills/userSkillSettings.js';
import { serializeUserSkill } from '../../services/skills/userSkillView.js';
import {
  describeIssues,
  skillPromoteSchema,
  userSkillSettingsSchema
} from '../../validators/userSkillSchema.js';
import { sendCreated, segment } from '../../utils/created.js';
import {
  MAX_SKILL_DESCRIPTION_LENGTH,
  updateSkillOverride
} from '../../services/skills/skillOverrides.js';
import { updatePlatform } from '../../utils/platformConfigStore.js';
import configStore from '../../services/config/ConfigStore.js';
import { findSkillDependants } from '../../utils/resourceDependants.js';

/** `PUT /api/admin/skills/:name`: the settings an administrator may change. */
const skillSettingsBodySchema = z
  .object({
    configOverrides: z
      .object({ description: z.string().max(MAX_SKILL_DESCRIPTION_LENGTH).optional() })
      .strict()
      .optional(),
    // true assigns the skill to every app that turned skills on
    availableInAllApps: z.boolean().optional()
  })
  .strict()
  .refine(body => body.configOverrides || body.availableInAllApps !== undefined, {
    message: 'Give configOverrides or availableInAllApps'
  });

const MAX_SKILL_ZIP_SIZE = 10 * 1024 * 1024; // 10 MB
/** What a skill zip may unpack to: a small upload can expand to gigabytes. */
const MAX_SKILL_EXPANDED_SIZE = 50 * 1024 * 1024; // 50 MB in all entries together
const MAX_SKILL_ZIP_ENTRIES = 1000;

const skillUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SKILL_ZIP_SIZE, files: 1, fields: 5 }
});

/**
 * Parses the multipart upload of `POST /api/admin/skills/_import`: the zip in
 * the `skill` field lands in `req.file`, the other fields in `req.body`. Upload
 * failures are answered as ServiceErrors.
 */
function receiveSkillUpload(req, res, next) {
  skillUpload.single('skill')(req, res, uploadError => {
    if (!uploadError) return next();
    if (uploadError.code === 'LIMIT_FILE_SIZE') {
      return next(
        new ServiceError(
          'PAYLOAD_TOO_LARGE',
          `Skill zip must not exceed ${MAX_SKILL_ZIP_SIZE / 1024 / 1024} MB`
        )
      );
    }
    next(new ServiceError('BAD_REQUEST', 'Invalid upload. Send the zip in the "skill" field.'));
  });
}

/**
 * Whether a zip entry is metadata an archiver adds rather than part of the
 * skill: the `__MACOSX/` resource forks and `.DS_Store` files of a zip made
 * with macOS Finder's "Compress".
 * @param {string} entryPath - Path of the entry inside the zip
 * @returns {boolean}
 */
function isArchiverMetadata(entryPath) {
  const segments = entryPath.split('/').filter(Boolean);
  return segments[0] === '__MACOSX' || segments.at(-1) === '.DS_Store';
}

/**
 * Lists a zip's entries by the names written in the archive, and refuses a
 * name that climbs out of it (`..`, an absolute path, a drive letter). JSZip
 * cannot be asked this: it stores entries under cleaned-up names, so
 * `../../x/SKILL.md` becomes `x/SKILL.md`, a later entry of that name replaces
 * it, and a folder entry keeps no record of its original name. yauzl checks
 * every name as it reads the central directory.
 * @param {Buffer} zipBuffer - Raw zip file contents
 * @returns {Promise<string[]>} The entry names
 */
async function listArchiveEntries(zipBuffer) {
  let zipfile;
  try {
    zipfile = await yauzl.fromBufferPromise(zipBuffer);
  } catch (error) {
    throw new ServiceError('BAD_REQUEST', 'The file is not a valid zip archive.', {
      cause: error
    });
  }
  return new Promise((resolve, reject) => {
    const names = [];
    zipfile.on('entry', entry => {
      names.push(entry.fileName);
      if (names.length > MAX_SKILL_ZIP_ENTRIES) {
        zipfile.close();
        reject(
          new ServiceError(
            'BAD_REQUEST',
            `Skill zip must not contain more than ${MAX_SKILL_ZIP_ENTRIES} entries`
          )
        );
        return;
      }
      zipfile.readEntry();
    });
    zipfile.on('end', () => resolve(names));
    zipfile.on('error', error => {
      const escapes = /absolute path|invalid relative path/.test(error.message);
      reject(
        new ServiceError(
          'BAD_REQUEST',
          escapes
            ? 'Zip contains a path outside the skill directory.'
            : 'The file is not a valid zip archive.',
          { cause: error }
        )
      );
    });
    zipfile.readEntry();
  });
}

/**
 * Reads one zip entry, decompressing it chunk by chunk, and stops as soon as
 * it exceeds `budget` bytes, before the whole entry is held in memory.
 * @param {Object} zipEntry - JSZip entry
 * @param {number} budget - Bytes the entry may unpack to
 * @returns {Promise<Buffer>}
 */
function readEntryWithin(zipEntry, budget) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const stream = zipEntry.internalStream('nodebuffer');
    stream
      .on('data', chunk => {
        if (settled) return;
        size += chunk.length;
        if (size > budget) {
          settled = true;
          stream.pause();
          reject(
            new ServiceError(
              'PAYLOAD_TOO_LARGE',
              `Skill zip must not unpack to more than ${MAX_SKILL_EXPANDED_SIZE / 1024 / 1024} MB`
            )
          );
          return;
        }
        chunks.push(chunk);
      })
      .on('error', error => {
        if (settled) return;
        settled = true;
        reject(
          new ServiceError('BAD_REQUEST', 'The file is not a valid zip archive.', { cause: error })
        );
      })
      .on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks, size));
      })
      .resume();
  });
}

/**
 * Safely extract a zip file to a target directory using JSZip.
 * Validates every entry path to prevent zip-slip (path traversal) attacks and
 * bounds the number of entries and the bytes they unpack to (zip bombs).
 * @param {Buffer} zipBuffer - Raw zip file contents
 * @param {string} targetDir - Directory to extract into
 * @returns {Promise<void>}
 */
async function safeExtractZip(zipBuffer, targetDir) {
  // Checks every name and the entry count before JSZip cleans the names up.
  await listArchiveEntries(zipBuffer);

  let zip;
  try {
    zip = await JSZip.loadAsync(zipBuffer);
  } catch (error) {
    throw new ServiceError('BAD_REQUEST', 'The file is not a valid zip archive.', {
      cause: error
    });
  }

  const entries = Object.entries(zip.files);
  let remaining = MAX_SKILL_EXPANDED_SIZE;
  for (const [relativePath, zipEntry] of entries) {
    if (isArchiverMetadata(relativePath.replaceAll('\\', '/'))) continue;
    const normalised = path.normalize(relativePath).replaceAll('\\', '/');
    const destPath = await resolveAndValidatePath(normalised, targetDir);
    if (!destPath) {
      throw new ServiceError('BAD_REQUEST', 'Zip contains a path outside the skill directory.');
    }

    if (zipEntry.dir) {
      await fs.mkdir(destPath, { recursive: true });
    } else {
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      const content = await readEntryWithin(zipEntry, remaining);
      remaining -= content.length;
      await fs.writeFile(destPath, content);
    }
  }
}

/**
 * Moves a skill directory: a rename where source and target share a file
 * system, otherwise a copy followed by removing the source.
 * @param {string} skillDir - Skill directory to move
 * @param {string} targetPath - Path it ends up at (must not exist)
 * @returns {Promise<void>}
 */
async function moveDirectory(skillDir, targetPath) {
  try {
    await fs.rename(skillDir, targetPath);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.cp(skillDir, targetPath, { recursive: true });
    await fs.rm(skillDir, { recursive: true, force: true });
  }
}

/** Display name the admin API stamps on what an admin does. */
function adminName(req) {
  return String(req.user?.name ?? req.user?.username ?? req.user?.id ?? 'unknown');
}

/**
 * The user skills shared with a group or with everyone — what the admin page
 * lists. Private skills and skills shared only with named users stay out of
 * it, as for user prompts.
 *
 * @param {Object} req - Express request.
 * @returns {Promise<{skills: Object[], truncated: boolean, available: boolean}>}
 */
async function listSharedUserSkills(req) {
  const repo = getUserSkillRepository();
  if (!repo.isAvailable()) return { skills: [], truncated: false, available: false };
  const { skills, truncated } = await repo.scan({
    filter: skill =>
      (skill.shares || []).some(share => share.type === 'group' || share.type === 'everyone')
  });
  const platform = configCache.getPlatform() || {};
  const users = loadUsers(localUsersFile(platform.localAuth)).users || {};
  const items = skills.map(skill => {
    const owner = Object.hasOwn(users, skill.ownerId) ? users[skill.ownerId] : null;
    const ownerActive = Boolean(owner) && owner.active !== false;
    return serializeUserSkill(
      skill,
      userPromptPermissions(skill, req.user, { isAdmin: true, ownerActive }),
      { ownerActive, adminView: true }
    );
  });
  items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { skills: items, truncated, available: true };
}

/**
 * The installed skill an admin may change: it must exist and not be a system
 * skill (those ship with iHub and are always on).
 *
 * @param {string} name - From the path
 * @returns {object} The skill as the cache holds it
 */
function findChangeableSkill(name) {
  assertValidId(name, 'skill');
  const skill = (configCache.getSkills().data || []).find(entry => entry.name === name);
  if (!skill) throw new ServiceError('NOT_FOUND', 'Skill not found');
  if (skill.isSystem) {
    throw new ServiceError('FORBIDDEN', `'${name}' is a system skill and cannot be changed`);
  }
  return skill;
}

/**
 * The SKILL.md of a promoted user skill. Name and description go out as JSON
 * strings, which YAML reads as double-quoted scalars, so no description can
 * break the frontmatter.
 *
 * @param {Object} skill - Stored user skill.
 * @param {string} name - Name of the global skill.
 * @returns {string}
 */
export function skillMarkdownFromUserSkill(skill, name) {
  return [
    '---',
    `name: ${JSON.stringify(name)}`,
    `description: ${JSON.stringify(String(skill.description || ''))}`,
    'metadata:',
    `  author: ${JSON.stringify(String(skill.ownerName || skill.ownerId || ''))}`,
    `  sourceSkillId: ${JSON.stringify(String(skill.id))}`,
    '---',
    '',
    String(skill.body || '').trim(),
    ''
  ].join('\n');
}

export default function registerAdminSkillsRoutes(app) {
  /**
   * GET /api/admin/skills - List all skills
   */
  app.get(
    buildServerPath('/api/admin/skills'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      const { data: all = [], etag: skillsEtag } = configCache.getSkills();
      // A content admin lists the skills their groups grant (#4339).
      const skills = manageableContent(req.user, 'skills', all);
      const etag = responseEtag(
        skills.length < all.length
          ? etagForIds(
              skillsEtag,
              skills.map(skill => skill.name)
            )
          : skillsEtag
      );

      if (etag) {
        const clientEtag = req.headers['if-none-match'];
        if (clientEtag && clientEtag === etag) {
          return res.status(304).end();
        }
        res.setHeader('ETag', etag);
      }

      const platformConfig = configCache.getPlatform();
      const settings = platformConfig?.skills || {};

      res.json({ skills, settings });
    }
  );

  /**
   * GET /api/admin/skills/:name - Get specific skill details
   */
  app.get(
    buildServerPath('/api/admin/skills/:name'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      assertValidId(req.params.name, 'skill');
      assertMayManageContent(req.user, 'skills', req.params.name);

      const { data: skills } = configCache.getSkills();
      const skill = skills.find(s => s.name === req.params.name);

      if (!skill) {
        throw new ServiceError('NOT_FOUND', 'Skill not found');
      }

      const content = await getSkillContent(req.params.name);
      const files = await listSkillFiles(skill.path);

      // Look up marketplace source URL from installation manifest for relative link rewriting
      const { data: installationsData } = configCache.getInstallations();
      const installations = installationsData?.installations || {};
      const installation = installations[`skill:${req.params.name}`];
      const sourceUrl = installation?.sourceUrl || null;

      const body = registryService.rewriteSkillLinks(content?.body || '', sourceUrl);

      res.json({
        ...skill,
        body,
        frontmatter: content?.frontmatter || {},
        references: content?.references || [],
        scripts: content?.scripts || [],
        assets: content?.assets || [],
        files
      });
    }
  );

  /**
   * @swagger
   * /api/admin/skills/{name}:
   *   put:
   *     summary: Change the settings of an installed skill
   *     description: |
   *       Sets the description shown for the skill (`configOverrides.description`;
   *       an empty string removes the override) and whether the skill is available
   *       in all apps (`availableInAllApps`: assigned to every app that turned skills
   *       on, for the users whose groups grant it). A field left out stays as it is.
   *       The skill's own files are not touched. System skills cannot be changed.
   *       Answers the skill.
   *     tags:
   *       - Admin - Skills
   *     parameters:
   *       - name: name
   *         in: path
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               configOverrides:
   *                 type: object
   *                 properties:
   *                   description:
   *                     type: string
   *               availableInAllApps:
   *                 type: boolean
   *     responses:
   *       200:
   *         description: The skill with its settings applied
   *       400:
   *         description: Invalid body
   *       403:
   *         description: System skills cannot be changed
   *       404:
   *         description: Skill not found
   */
  app.put(
    buildServerPath('/api/admin/skills/:name'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      assertValidId(req.params.name, 'skill');
      assertMayManageContent(req.user, 'skills', req.params.name);
      const skill = findChangeableSkill(req.params.name);
      const body = skillSettingsBodySchema.parse(req.body ?? {});

      await updateSkillOverride(skill.name, {
        ...(body.configOverrides ? { description: body.configOverrides.description ?? '' } : {}),
        ...(body.availableInAllApps !== undefined
          ? { availableInAllApps: body.availableInAllApps }
          : {})
      });
      await configCache.refreshSkillsCache();

      await logAudit({
        req,
        action: 'update',
        resource: 'skill',
        resourceId: skill.name,
        summary: `Changed the settings of skill "${skill.name}"`
      });
      res.json(findChangeableSkill(skill.name));
    }
  );

  /**
   * @swagger
   * /api/admin/skills/{name}/_toggle:
   *   post:
   *     summary: Switch an installed skill on or off
   *     description: |
   *       A skill that is off is offered to no app, user or MCP client; its files stay
   *       installed. System skills cannot be switched off. Answers the skill.
   *     tags:
   *       - Admin - Skills
   *     parameters:
   *       - name: name
   *         in: path
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The skill with its new `enabled` state
   *       403:
   *         description: System skills cannot be switched off
   *       404:
   *         description: Skill not found
   */
  app.post(
    buildServerPath('/api/admin/skills/:name/_toggle'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      assertValidId(req.params.name, 'skill');
      assertMayManageContent(req.user, 'skills', req.params.name);
      const skill = findChangeableSkill(req.params.name);
      const enabled = skill.enabled === false;

      await updateSkillOverride(skill.name, { enabled });
      await configCache.refreshSkillsCache();

      await logAudit({
        req,
        action: 'update',
        resource: 'skill',
        resourceId: skill.name,
        summary: `${enabled ? 'Enabled' : 'Disabled'} skill "${skill.name}"`
      });
      res.json(findChangeableSkill(skill.name));
    }
  );

  /**
   * @swagger
   * /api/admin/skills/{name}/_dependants:
   *   get:
   *     summary: What refers to a skill
   *     description: |
   *       Read-only. Lists what names the skill, so the delete dialog can say what loses
   *       its reference before the skill is deleted. Nothing here blocks a delete: an app
   *       or agent that names a missing skill offers the others, a group entry naming no
   *       skill grants nothing.
   *     tags:
   *       - Admin - Skills
   *     security:
   *       - contentAdminAuth: []
   *     parameters:
   *       - in: path
   *         name: name
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The references
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 apps:
   *                   type: array
   *                   description: Apps that offer the skill
   *                   items:
   *                     type: object
   *                     properties:
   *                       id: { type: string }
   *                       name: { description: "Localized name object or text" }
   *                 agents:
   *                   type: array
   *                   description: Agent profiles that list the skill
   *                   items:
   *                     type: object
   *                     properties:
   *                       id: { type: string }
   *                       name: { description: "Localized name object or text" }
   *                 groups:
   *                   type: array
   *                   description: Groups whose skill permissions list it by name
   *                   items:
   *                     type: object
   *                     properties:
   *                       id: { type: string }
   *                       name: { type: string }
   *       400:
   *         description: "`BAD_REQUEST`: invalid skill name"
   *       404:
   *         description: "`NOT_FOUND`: no such skill"
   */
  app.get(
    buildServerPath('/api/admin/skills/:name/_dependants'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      const { name } = req.params;
      assertValidId(name, 'skill');
      assertMayManageContent(req.user, 'skills', name);
      if (!(configCache.getSkills().data || []).some(entry => entry.name === name)) {
        throw new ServiceError('NOT_FOUND', 'Skill not found');
      }
      const dependants = findSkillDependants(name, {
        apps: configCache.getApps(true)?.data ?? [],
        agents: configCache.getAgentProfiles?.(true)?.data ?? [],
        // The authored file: the cache's groups carry their parents' permissions as their own.
        groupsConfig: await configStore.readJson('config/groups.json').catch(() => null)
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(dependants);
    }
  );

  /**
   * DELETE /api/admin/skills/:name - Remove skill directory
   */
  app.delete(
    buildServerPath('/api/admin/skills/:name'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      assertValidId(req.params.name, 'skill');
      assertMayManageContent(req.user, 'skills', req.params.name);

      // System skills ship with iHub; they are not an installation's to remove.
      if (isSystemSkill(req.params.name)) {
        throw new ServiceError(
          'FORBIDDEN',
          `'${req.params.name}' is a system skill and cannot be deleted`
        );
      }

      const skillsDir = getSkillsDirectory();
      const skillPathResolved = await resolveAndValidatePath(req.params.name, skillsDir);
      if (!skillPathResolved) {
        logger.warn('Path traversal attempt blocked when deleting skill', {
          component: 'AdminSkills',
          name: req.params.name
        });
        throw new ServiceError('BAD_REQUEST', 'Invalid skill path');
      }

      if (!existsSync(skillPathResolved)) {
        throw new ServiceError('NOT_FOUND', 'Skill directory not found');
      }

      await fs.rm(skillPathResolved, { recursive: true, force: true });
      await configCache.refreshSkillsCache();

      await removeMarketplaceInstallation('skill', req.params.name);

      res.status(204).end();
    }
  );

  /**
   * GET /api/admin/skills/:name/export - Export single skill as zip
   */
  app.get(
    buildServerPath('/api/admin/skills/:name/export'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      const skillName = req.params.name;
      assertValidId(skillName, 'skill');
      assertMayManageContent(req.user, 'skills', skillName);

      const skillsRoot = isSystemSkill(skillName)
        ? getSystemSkillsDirectory()
        : getSkillsDirectory();
      const resolvedSkillPath = await resolveAndValidatePath(skillName, skillsRoot);
      if (!resolvedSkillPath || path.basename(resolvedSkillPath) !== skillName) {
        logger.warn('Skill export blocked for invalid path', {
          component: 'AdminSkills',
          skillName
        });
        throw new ServiceError('BAD_REQUEST', 'Invalid skill path');
      }

      if (!existsSync(resolvedSkillPath)) {
        throw new ServiceError('NOT_FOUND', 'Skill not found');
      }

      const archive = new ZipArchive({ zlib: { level: 9 } });
      const fileName = `${skillName}.zip`;

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

      archive.pipe(res);
      archive.directory(resolvedSkillPath, skillName);
      await archive.finalize();
    }
  );

  /**
   * POST /api/admin/skills/_import - Import a skill from a zip file.
   *
   * Expects multipart/form-data with a 'skill' file field.
   * Uses JSZip for safe in-process extraction — no shell commands are invoked.
   * Each entry path is validated to prevent zip-slip attacks.
   * Maximum upload size: 10 MB.
   */
  app.post(
    buildServerPath('/api/admin/skills/_import'),
    contentAdminAuth,
    requireFeature('skills'),
    receiveSkillUpload,
    async (req, res) => {
      const file = req.file;
      if (!file) {
        throw new ServiceError('BAD_REQUEST', 'No skill file uploaded');
      }
      // Multipart fields arrive as strings.
      const overwrite = ['true', true].includes(req.body?.overwrite);

      const skillsDir = getSkillsDirectory();
      const tempDir = path.join(skillsDir, '..', '.skill-import-tmp-' + randomUUID());
      let keepTempDir = false;

      try {
        await fs.mkdir(tempDir, { recursive: true });

        // Extract zip safely — no shell, no exec, path-traversal-safe
        await safeExtractZip(file.buffer, tempDir);

        // The zip must contain exactly one top-level directory (no symlinks)
        const entries = await fs.readdir(tempDir, { withFileTypes: true });
        const dirs = entries.filter(e => e.isDirectory() && !e.isSymbolicLink());

        if (dirs.length !== 1) {
          throw new ServiceError(
            'BAD_REQUEST',
            'Zip must contain exactly one top-level skill directory'
          );
        }

        const skillDir = path.join(tempDir, dirs[0].name);
        const validation = await validateSkillDirectory(skillDir);

        if (!validation.valid) {
          throw new ServiceError('BAD_REQUEST', 'Invalid skill', {
            details: { errors: validation.errors }
          });
        }

        const skillName = dirs[0].name;
        const nameValidation = validateSkillName(skillName);
        if (!nameValidation.valid) {
          throw new ServiceError('BAD_REQUEST', nameValidation.error);
        }

        // A system skill's name is reserved, overwrite or not.
        if (isSystemSkill(skillName)) {
          throw new ServiceError(
            'SKILL_NAME_RESERVED',
            `'${skillName}' is the name of a system skill. Rename the skill directory to import it.`
          );
        }

        const targetPath = getSkillPath(skillName);
        const exists = existsSync(targetPath);

        // Replacing a skill is changing it: only one the caller manages (#4339).
        if (exists) assertMayManageContent(req.user, 'skills', skillName);

        if (exists && !overwrite) {
          throw new ServiceError(
            'CONFLICT',
            `Skill '${skillName}' already exists. Set overwrite=true to replace.`,
            { details: { skillName } }
          );
        }

        // Move the installed skill aside first, so a failed copy can put it back.
        const previous = exists ? path.join(tempDir, '.previous') : null;
        if (previous) {
          try {
            await moveDirectory(targetPath, previous);
          } catch (error) {
            // Across file systems the move is copy-then-remove: if removing
            // failed partway, the copy is the only complete one. Keep it.
            if (existsSync(previous)) {
              keepTempDir = true;
              logger.error('Could not move the installed skill aside for an import', {
                component: 'AdminSkills',
                skillName,
                backupDir: previous,
                error
              });
            }
            throw error;
          }
        }
        try {
          await moveDirectory(skillDir, targetPath);
        } catch (error) {
          if (previous) {
            await fs.rm(targetPath, { recursive: true, force: true }).catch(() => {});
            try {
              await moveDirectory(previous, targetPath);
            } catch (restoreError) {
              // The moved-aside copy is the only one left: keep it for the operator.
              keepTempDir = true;
              logger.error('Could not restore the skill after a failed import', {
                component: 'AdminSkills',
                skillName,
                backupDir: previous,
                error: restoreError
              });
            }
          }
          throw error;
        }

        await configCache.refreshSkillsCache();
        // The imported files are the admin's, not a marketplace version.
        await removeMarketplaceInstallation('skill', skillName);

        await logAudit({
          req,
          action: 'import',
          resource: 'skill',
          resourceId: skillName,
          summary: exists
            ? `Imported skill "${skillName}", replacing the installed one`
            : `Imported skill "${skillName}"`
        });

        // A content admin keeps the skill they imported within reach (#4339).
        if (!exists) await grantNewContentToCreator(req, 'skills', skillName);

        res.json({ skillName, metadata: validation.metadata });
      } finally {
        if (!keepTempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  );

  /**
   * GET /api/admin/skills/:name/files/* - Read a skill resource file (admin view)
   */
  app.get(
    buildServerPath('/api/admin/skills/:name/files/*filePath'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      assertValidId(req.params.name, 'skill');
      assertMayManageContent(req.user, 'skills', req.params.name);

      // Express 5 named wildcards arrive as an array of path segments
      const filePath = Array.isArray(req.params.filePath)
        ? req.params.filePath.join('/')
        : req.params.filePath;
      if (!filePath) {
        throw new ServiceError('BAD_REQUEST', 'File path is required');
      }

      const content = await getSkillResource(req.params.name, filePath);
      if (content === null) {
        throw new ServiceError('NOT_FOUND', 'Resource not found');
      }

      res.type('text/plain').send(content);
    }
  );

  /**
   * @swagger
   * /api/admin/user-skills:
   *   get:
   *     summary: User skills shared with a group or with everyone
   *     tags:
   *       - Admin - Skills
   */
  app.get(
    buildServerPath('/api/admin/user-skills'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(await listSharedUserSkills(req));
    }
  );

  /**
   * @swagger
   * /api/admin/user-skills/settings:
   *   get:
   *     summary: The settings for user skills
   *     tags:
   *       - Admin - Skills
   *   put:
   *     summary: Update the settings for user skills (any subset)
   *     tags:
   *       - Admin - Skills
   */
  app.get(buildServerPath('/api/admin/user-skills/settings'), adminAuth, async (req, res) => {
    res.json({
      settings: userSkillSettings(configCache.getPlatform() || {}),
      storageAvailable: getUserSkillRepository().isAvailable()
    });
  });

  app.put(buildServerPath('/api/admin/user-skills/settings'), adminAuth, async (req, res) => {
    const settings = userSkillSettingsSchema.parse(req.body || {});
    const { sharing, ...rest } = settings;
    const { data: platformConfig } = await updatePlatform(platformConfig => {
      const stored = platformConfig.userSkills || {};
      platformConfig.userSkills = {
        ...stored,
        ...rest,
        sharing: { ...stored.sharing, ...sharing }
      };
    });
    await configCache.refreshCacheEntry('config/platform.json');
    await logAudit({
      req,
      action: 'update',
      resource: 'platform',
      resourceId: 'user-skills',
      summary: `Updated user skill settings (${[
        ...Object.keys(rest),
        ...Object.keys(sharing || {}).map(key => `sharing.${key}`)
      ].join(', ')})`
    });
    res.json({
      settings: userSkillSettings(configCache.getPlatform() || platformConfig),
      storageAvailable: getUserSkillRepository().isAvailable()
    });
  });

  /**
   * @swagger
   * /api/admin/user-skills/{skillId}/promote:
   *   post:
   *     summary: Promote a user skill to a global skill
   *     description: |
   *       Writes `contents/skills/<name>/` from the user skill's instructions
   *       and files. The user skill stays as it is and records where it was
   *       promoted to. Who can use the new global skill follows the groups'
   *       `skills` permission and the apps it is assigned to.
   *     tags:
   *       - Admin - Skills
   *     responses:
   *       201:
   *         description: The global skill was written
   *       409:
   *         description: A global skill with this name already exists
   */
  app.post(
    buildServerPath('/api/admin/user-skills/:skillId/promote'),
    contentAdminAuth,
    requireFeature('skills'),
    async (req, res) => {
      const { skillId } = req.params;
      assertValidId(skillId, 'skill');
      if (!isUserSkillId(skillId)) throw new ServiceError('NOT_FOUND', 'User skill not found');
      const repo = getUserSkillRepository();
      if (!repo.isAvailable()) {
        throw new ServiceError('USER_SKILLS_UNAVAILABLE', 'User skills are unavailable');
      }
      const parsed = skillPromoteSchema.safeParse(req.body || {});
      if (!parsed.success) {
        throw new ServiceError('BAD_REQUEST', `Invalid request: ${describeIssues(parsed.error)}`);
      }
      let created = false;
      let targetPath = null;
      try {
        const skill = await repo.get(skillId);
        if (!skill) throw new ServiceError('NOT_FOUND', 'User skill not found');
        const name = parsed.data.name || skill.name;
        const nameValidation = validateSkillName(name);
        if (!nameValidation.valid) throw new ServiceError('BAD_REQUEST', nameValidation.error);
        // A system skill's name is reserved.
        if (isSystemSkill(name)) {
          throw new ServiceError(
            'SKILL_NAME_RESERVED',
            `'${name}' is the name of a system skill. Promote the skill under another name.`
          );
        }

        targetPath = await resolveAndValidatePath(name, getSkillsDirectory());
        if (!targetPath) throw new ServiceError('BAD_REQUEST', 'Invalid skill name');
        const taken =
          existsSync(targetPath) ||
          (configCache.getSkills().data || []).some(entry => entry.name === name);
        if (taken) {
          throw new ServiceError(
            'SKILL_NAME_TAKEN',
            `A global skill named '${name}' already exists`
          );
        }

        // Claim the name with a non-recursive mkdir: of two promotions to the
        // same name, only one creates the folder; the other gets EEXIST and
        // leaves the winner's files alone.
        await fs.mkdir(path.dirname(targetPath), { recursive: true });
        try {
          await fs.mkdir(targetPath);
        } catch (err) {
          if (err.code !== 'EEXIST') throw err;
          throw new ServiceError(
            'SKILL_NAME_TAKEN',
            `A global skill named '${name}' already exists`
          );
        }
        created = true;
        const files = [
          { path: 'SKILL.md', content: skillMarkdownFromUserSkill(skill, name) },
          ...(skill.files || [])
        ];
        for (const file of files) {
          const destPath = await resolveAndValidatePath(file.path, targetPath);
          if (!destPath) throw new Error(`Skill file path escapes the skill folder: ${file.path}`);
          await fs.mkdir(path.dirname(destPath), { recursive: true });
          await fs.writeFile(destPath, String(file.content), 'utf8');
        }
        const validation = await validateSkillDirectory(targetPath);
        if (!validation.valid) {
          await fs.rm(targetPath, { recursive: true, force: true });
          created = false;
          throw new ServiceError('BAD_REQUEST', 'This skill cannot become a global skill', {
            details: { errors: validation.errors }
          });
        }

        await configCache.refreshSkillsCache();
        const promotedTo = {
          skillName: name,
          at: new Date().toISOString(),
          by: { id: String(req.user?.id ?? ''), name: adminName(req) }
        };
        // A content admin keeps the skill they promoted within reach (#4339).
        await grantNewContentToCreator(req, 'skills', name);
        await repo.markPromoted(skillId, promotedTo);
        await logAudit({
          req,
          action: 'create',
          resource: 'skill',
          resourceId: name,
          summary: `Promoted user skill "${skill.name}" by ${
            skill.ownerName || skill.ownerId
          } to global skill ${name}`
        });
        sendCreated(res, `/api/admin/skills/${segment(name)}`, { name, promotedTo });
      } catch (error) {
        if (created && targetPath) {
          await fs.rm(targetPath, { recursive: true, force: true }).catch(() => {});
        }
        throw error;
      }
    }
  );
}
