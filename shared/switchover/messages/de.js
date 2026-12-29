// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * German for every text of the report, by its English pattern: `{1}` stands for the first value.
 * One file per area; a text several areas use stands once, in the first of them.
 */
import shared from './de/shared.js';
import copilotStudio from './de/copilotStudio.js';
import customGpt from './de/customGpt.js';
import langdock from './de/langdock.js';
import libreChat from './de/libreChat.js';
import openWebUi from './de/openWebUi.js';
import importer from './de/importer.js';

export default {
  ...importer,
  ...shared,
  ...copilotStudio,
  ...customGpt,
  ...langdock,
  ...libreChat,
  ...openWebUi
};
