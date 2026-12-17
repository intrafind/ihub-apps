// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

export const ELEMENT_NAME = 'ihub-app';

/**
 * Shows a message in the element instead of the app, e.g. a missing
 * `api-base`. Plain text and English: nothing of the app (i18n) is loaded.
 *
 * @param {HTMLElement} element
 * @param {string} message
 */
export function showElementError(element, message) {
  // No live region of its own (tests/unit/client/live-region-ratchet.test.jsx):
  // the text replaces the app, so it is all the element shows.
  const text = document.createElement('p');
  text.className = 'ihub-app-error';
  text.textContent = message;
  text.style.cssText = 'margin:0;padding:16px;font-family:sans-serif;color:#b91c1c;';
  element.replaceChildren(text);
}

/**
 * Registers `<ihub-app>`, the iHub app as a custom element, like the iFinder
 * admin UI's `<ifs-admin-ui>`. Does nothing if it is registered already.
 *
 * The element knows nothing of React or the app: `load` brings the app
 * (statically in index.html, by a dynamic import in the npm package, so that
 * nothing of the app runs before `prepare` has set the API address) and
 * returns a `mount(container)` function that renders it and returns its
 * unmount.
 *
 * - It renders into the light DOM (no Shadow DOM): the page's and the app's
 *   styles apply to it (`display: block`, App.css).
 * - Removing the element unmounts the app. Moving it (disconnect and connect
 *   in the same task) keeps the app and its state.
 *
 * @param {Object} options
 * @param {() => Promise<(container: HTMLElement) => () => void>} options.load
 * @param {(element: HTMLElement) => boolean} [options.prepare] - Called when an
 *   element is connected, before the app loads; `false` stops it (the element
 *   then shows why, see showElementError).
 */
export function defineIhubAppElement({ load, prepare = () => true }) {
  if (customElements.get(ELEMENT_NAME)) {
    return;
  }

  class IhubAppElement extends HTMLElement {
    /** 'idle' | 'loading' | 'mounted' */
    #state = 'idle';

    #unmount;

    static observedAttributes = ['api-base'];

    // A host may set `api-base` only after it added the element (Angular does).
    attributeChangedCallback() {
      if (this.isConnected) this.connectedCallback();
    }

    connectedCallback() {
      if (this.#state !== 'idle') {
        // Moved, not added: the app is still mounted or on its way (see
        // disconnectedCallback).
        return;
      }
      if (!prepare(this)) {
        return;
      }
      this.querySelector(':scope > .ihub-app-error')?.remove();
      this.#state = 'loading';
      load().then(
        mount => {
          // Removed while the app was loading, and maybe added again, which
          // started a load of its own that mounts instead.
          if (this.#state !== 'loading') return;
          if (!this.isConnected) {
            // Adding the element again must load again: nothing is on its way.
            this.#state = 'idle';
            return;
          }
          this.#unmount = mount(this);
          this.#state = 'mounted';
        },
        error => {
          this.#state = 'idle';
          console.error('<ihub-app>: the app could not be loaded.', error);
          showElementError(this, 'iHub could not be loaded. Reload the page to try again.');
        }
      );
    }

    disconnectedCallback() {
      // A move disconnects and connects the element again synchronously, so
      // unmount only if it is still removed afterwards. Deferring also keeps the
      // unmount out of the render of a host page that is itself a React app.
      queueMicrotask(() => {
        if (this.isConnected) return;
        if (this.#state === 'mounted') {
          this.#unmount?.();
          this.#unmount = undefined;
        }
        this.#state = 'idle';
      });
    }
  }

  customElements.define(ELEMENT_NAME, IhubAppElement);
}
