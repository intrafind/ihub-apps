// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Wait until the chat input outside the app (`AppChatStarter`) has the user's
 * default for the app in, the way a user waits for the `+` menu to show it.
 *
 * Until then the input drops a Send (the toggles are not yet what the chat
 * would start with) and the default, once it lands, overwrites toggles picked
 * before it. The request starts in a passive effect after the app's config has
 * rendered, which React may run in a later slice than the one that shows the
 * text box; on a loaded runner a test that only waited for the text box sent
 * too early and nothing was started (CI job 144658665408).
 *
 * The mock must be cleared before each test (its calls are the signal that
 * THIS mount asked) and must answer: a pending answer is never waited out.
 *
 * @param {jest.Mock} fetchIntegrationPreferences - The API module's mock
 * @param {string} appId - The app whose default this mount loads
 */
async function waitForIntegrationDefaults(fetchIntegrationPreferences, appId) {
  const { act, waitFor } = require('@testing-library/react');
  // This mount asked for the app's default...
  await waitFor(() => expect(fetchIntegrationPreferences).toHaveBeenCalledWith(appId));
  const calls = fetchIntegrationPreferences.mock.calls;
  const index = calls.map(([id]) => id).lastIndexOf(appId);
  // ...and the answer is in: the request settled, then one macrotask lets the
  // hook's promise chain (import of what the browser kept included) set its
  // state, which `act` renders before it returns.
  await act(async () => {
    await Promise.allSettled([fetchIntegrationPreferences.mock.results[index].value]);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

module.exports = { waitForIntegrationDefaults };
