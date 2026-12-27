// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The input of the run a mail starts. The keys are the Start inputs the
 * editor adds with the trigger.
 *
 * @param {Object} mail - As `OutlookMailService.readMessage` returns it.
 * @returns {Object}
 */
export function mailInput(mail) {
  return {
    mailbox: mail.mailbox,
    mailId: mail.id,
    mailFrom: mail.from,
    mailSubject: mail.subject,
    mailReceivedAt: mail.receivedAt,
    mailText: mail.text,
    mailAttachments: (mail.attachments || []).map(file => file.name).join(', ')
  };
}
