// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { peopleIn } from './openWebUi/access.js';
import { readAssistant } from './openWebUi/assistants.js';
import { readFunction, readTool } from './openWebUi/code.js';
import { indexServers, readConfigs } from './openWebUi/connections.js';
import { settleCopies } from './openWebUi/copies.js';
import { noteGaps } from './openWebUi/gaps.js';
import { readKnowledgeRecords } from './openWebUi/knowledge.js';
import { indexKnowledge } from './openWebUi/knowledgeIndex.js';
import { isAssistant, readBaseModel, unwrapModel } from './openWebUi/models.js';
import { readOtherFiles } from './openWebUi/otherFiles.js';
import { readGroup, readPerson } from './openWebUi/people.js';
import { readNotes } from './openWebUi/notes.js';
import { readPrompt, readPromptVersions } from './openWebUi/prompts.js';
import { enterDocuments, findRecords, KINDS, nameRecords, TELLING } from './openWebUi/records.js';
import { readSkill } from './openWebUi/skills.js';
import { firstText, PRODUCT } from './openWebUi/values.js';

/**
 * Open WebUI. Its export buttons write one JSON file per kind of thing, and
 * none of them says which format it is in, so records are known by their keys:
 *
 * - **Models** (`/models/export`): the assistants, by ID only what they use.
 * - **Tools**, **functions**, **prompts**, **skills**: one file each.
 * - **Knowledge** (`/knowledge/{id}/export`): a ZIP named after the knowledge
 *   base, holding the text Open WebUI read from each file.
 * - From the API only: knowledge bases and their file lists, original files
 *   (`<id>_<name>`), groups, people, settings of tools, base models, the
 *   connections to tool servers, the server configuration, notes, older
 *   versions of prompts.
 *
 * Any number of them can be read together; they are joined by ID. A knowledge
 * ZIP and a file list do not say which knowledge base they belong to: see
 * `openWebUi/knowledgeIndex.js` for what tells, and the report names those nothing tells.
 *
 * @module shared/switchover/readers/openWebUi
 */

export const openWebUi = {
  id: PRODUCT,
  label: 'Open WebUI',

  detect(files) {
    return files.paths.some(path => {
      if (!/\.json$/i.test(path)) return false;
      return findRecords(files.json(path) ?? null).some(({ kind }) => TELLING.has(kind));
    });
  },

  read(files, ledger) {
    const context = {
      files,
      ledger,
      assistants: [],
      of: kind => context.records.filter(record => record.kind === kind),
      records: [],
      used: new Set()
    };
    enterDocuments(context);
    nameRecords(context);
    for (const [kind] of KINDS) settleCopies(context, kind);
    readPromptVersions(context);
    context.groups = new Map(context.of('group').map(({ value }) => [value.id, value.name]));
    context.people = peopleIn(context);
    indexServers(context);
    indexKnowledge(context);

    const models = context.of('model').map(record => unwrapModel(context, record));
    context.modelNames = new Map(
      models.map(({ model }) => [model.id, firstText(model.name, model.id)])
    );
    context.assistantIds = new Set(models.filter(isAssistant).map(({ model }) => model.id));
    for (const entry of models) {
      if (isAssistant(entry)) readAssistant(context, entry);
      else readBaseModel(context, entry);
    }

    for (const record of context.of('tool')) readTool(context, record);
    for (const record of context.of('function')) readFunction(context, record);
    for (const record of context.of('prompt')) readPrompt(context, record);
    for (const record of context.of('skill')) readSkill(context, record);
    for (const record of context.of('group')) readGroup(context, record);
    for (const record of context.of('person')) readPerson(context, record);
    readConfigs(context);
    readKnowledgeRecords(context);
    readNotes(context);
    readOtherFiles(context);
    noteGaps(context, models);
    return context.assistants;
  }
};
