// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Registers the built-in native connectors. Imported once at server start
 * (and by tests that need them); the connector registry itself imports no
 * connector, so the services the connectors use can import the registry.
 */
import { registerConnector } from './index.js';
import ifinder from './ifinder/index.js';
import iassistant from './iassistant.js';
import {
  braveSearchConnector,
  searxngSearchConnector,
  staanSearchConnector
} from './websearch/index.js';
import jira from './jira/index.js';
import entra from './entra/index.js';
import ldapDirectory from './ldapDirectory/index.js';
import ldapBrowser from './ldapBrowser/index.js';
import ihub from './ihub/index.js';
import websiteCorpus from './websiteCorpus/index.js';
import ifinderOcr from './ifinderOcr/index.js';
import pdfConversion from './pdfConversion/index.js';
import {
  googleDriveConnector,
  nextcloudConnector,
  office365Connector
} from './cloudStorage/index.js';
import outlookMail from './outlookMail/index.js';
import { registerTestTools } from './testTools.js';
import logger from '../../../../../utils/logger.js';

registerConnector(ifinder);
registerConnector(iassistant);
registerConnector(braveSearchConnector);
registerConnector(staanSearchConnector);
registerConnector(searxngSearchConnector);
registerConnector(jira);
registerConnector(entra);
registerConnector(ldapDirectory);
registerConnector(ldapBrowser);
registerConnector(ihub);
registerConnector(websiteCorpus);
registerConnector(ifinderOcr);
registerConnector(pdfConversion);
registerConnector(office365Connector);
registerConnector(googleDriveConnector);
registerConnector(nextcloudConnector);
registerConnector(outlookMail);
// The counter tools of the fault tests and the browser suite. Registered only
// in a server that was started for a test (the two conditions are in
// testTools.js); a warning in the log says when they are.
registerTestTools(registerConnector, { warn: (message, meta) => logger.warn(message, meta) });
