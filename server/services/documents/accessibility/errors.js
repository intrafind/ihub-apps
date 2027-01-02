// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Why a file is not repaired at all. `code` is one of `REFUSALS`. */
export class RepairRefusal extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'RepairRefusal';
    this.code = code;
  }
}

export const REFUSALS = ['not-a-pdf', 'damaged', 'password', 'signed', 'dynamic-form', 'too-large'];
