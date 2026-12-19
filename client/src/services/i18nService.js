// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// Must stay the first import. It decides embed mode and seeds the embed's language from the URL,
// and the service below reads both when it is created: a dependency always runs before its
// importer, whatever order the bundler gives the entry point's other imports (embedBootstrap.js).
import '../utils/embedBootstrap';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { fetchTranslations, fetchUIConfig } from '../api';
import { isEmbedMode } from '../utils/embedMode';

// The built-in translations are only a fallback for when the translations API
// is unreachable: the API serves them merged with the admin's overrides. They
// are ~300 KB per language, so they live in lazy chunks instead of the startup
// bundle.
const BUNDLED_TRANSLATIONS = {
  en: () => import('../../../shared/i18n/en.json'),
  de: () => import('../../../shared/i18n/de.json')
};

// Resolves with `promise`'s value, or with `timeoutValue` after `ms`.
function raceTimeout(promise, ms, timeoutValue) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(timeoutValue), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Built-in translations without the admin's overrides, for when the API is
// unreachable. Not cached, so the next language load retries the API.
async function loadBundledTranslations(language) {
  const load = BUNDLED_TRANSLATIONS[language];
  if (!load) return null;
  try {
    const mod = await load();
    return mod.default || mod;
  } catch (error) {
    console.error(`Failed to load bundled translations for ${language}:`, error);
    return null;
  }
}

class I18nService {
  constructor() {
    this.defaultLanguage = 'en';
    this.isInitialized = false;
    this.translationCache = new Map();
    this.pendingTranslations = new Map();
    this.platformConfig = null;
    this.languageChangeInProgress = false;
    this.broadcastChannel = null;
    this.suppressBroadcast = false;
    // Resolves once the first language's translations are loaded (or failed to
    // load), so the app can hold its first render until there is text to show.
    this.ready = new Promise(resolve => {
      this.resolveReady = resolve;
    });

    // Initialize synchronously with minimal setup
    this.initializeSync();
  }

  initializeSync() {
    if (this.isInitialized) return;

    try {
      // Initialize i18next with minimal setup first (synchronous)

      i18n
        .use(LanguageDetector)
        .use(initReactI18next)
        .init({
          resources: {
            en: {
              translation: {}
            },
            de: {
              translation: {}
            }
          },
          fallbackLng: this.defaultLanguage,
          interpolation: {
            escapeValue: false
          },
          // An embed keeps its language in the tab's sessionStorage and never reads or writes
          // localStorage, which it may share with direct visits. The embed flag is set by the
          // bootstrap imported at the top of this file.
          detection: isEmbedMode()
            ? { order: ['sessionStorage', 'navigator'], caches: ['sessionStorage'] }
            : { order: ['localStorage', 'navigator'], caches: ['localStorage'] },
          react: {
            useSuspense: false, // Disable suspense to avoid blocking
            // Translations arrive after a language switch (and the admin's overrides
            // after the bundled fallback): re-render on them, or text that rendered
            // before they arrived stays in the default strings until a reload.
            bindI18nStore: 'added'
          }
        });

      // Open the cross-product broadcast channel before wiring the
      // languageChanged handler so publishes from that handler land here.
      this.setupBroadcastChannel();

      // Set up language change listener with race condition protection
      i18n.on('languageChanged', newLanguage => {
        if (!this.languageChangeInProgress) {
          void this.loadFullTranslations(newLanguage);
        }
        this.broadcastLanguageChange(newLanguage);
      });

      this.isInitialized = true;

      // Load full setup asynchronously
      void this.initializeAsync();
    } catch (error) {
      console.error('Failed to initialize i18n service synchronously:', error);
      this.isInitialized = true;
      this.resolveReady();
    }
  }

  // Cross-product (iHub, iFinder, iAssistant, …) language sync uses a
  // same-origin BroadcastChannel named "intrafind". The channel is shared by
  // all IntraFind products; events are discriminated by their `type` field.
  setupBroadcastChannel() {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
      return;
    }

    try {
      this.broadcastChannel = new BroadcastChannel('intrafind');
      this.broadcastChannel.addEventListener('message', event =>
        this.handleBroadcastMessage(event)
      );
    } catch (err) {
      console.warn('[i18n] BroadcastChannel unavailable, cross-product sync disabled:', err);
      this.broadcastChannel = null;
    }
  }

  handleBroadcastMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== 'object') return;
    if (data.type !== 'language-changed') return;

    const requested = data.language;
    if (typeof requested !== 'string') return;

    const language = requested.trim();
    if (!/^[A-Za-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language)) {
      console.warn(
        `[i18n] intrafind channel language-changed ignored: invalid language code ${JSON.stringify(language.slice(0, 32))}`
      );
      return;
    }

    if (i18n.language === language) return;

    // Avoid bouncing the same change back onto the channel.
    this.suppressBroadcast = true;
    this.changeLanguage(language)
      .catch(error => {
        console.warn(
          '[i18n] Could not apply the language change from the intrafind channel:',
          error
        );
      })
      .finally(() => {
        this.suppressBroadcast = false;
      });
  }

  broadcastLanguageChange(language) {
    if (this.suppressBroadcast) return;
    if (!this.broadcastChannel) return;
    // The language of an embed is the host's business: publishing it would switch (and persist)
    // the language of every direct-visit tab on the same origin.
    if (isEmbedMode()) return;
    if (typeof language !== 'string' || !language) return;

    try {
      this.broadcastChannel.postMessage({ type: 'language-changed', language });
    } catch (err) {
      console.warn('[i18n] Failed to publish language change on intrafind channel:', err);
    }
  }

  async initializeAsync() {
    try {
      const currentLanguage = i18n.language || this.defaultLanguage;
      document.documentElement.lang = currentLanguage;

      // The translations don't depend on the UI configuration, so fetch both
      // in parallel instead of one after the other.
      await Promise.all([this.loadPlatformConfig(), this.loadFullTranslations(currentLanguage)]);
    } catch (error) {
      console.error('Failed to initialize i18n service asynchronously:', error);
    } finally {
      this.resolveReady();
    }

    this.scheduleFallbackTranslations();
  }

  // Keys missing from the current language fall back to the fallback language,
  // so load it too — once the browser is idle, as it is rarely needed and
  // shouldn't compete with the requests of the first render.
  scheduleFallbackTranslations() {
    const fallbackLanguage = i18n.options?.fallbackLng?.[0] || 'en';
    if (this.normalizeLanguageCode(i18n.language) === fallbackLanguage) return;

    // loadFullTranslations handles its own errors, so the promise never rejects.
    const loadFallback = () => {
      this.loadFullTranslations(fallbackLanguage);
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(loadFallback, { timeout: 10000 });
    } else {
      setTimeout(loadFallback, 2000);
    }
  }

  /**
   * Wait until the first language's translations are available, but at most
   * `timeoutMs`, so a slow translations API can't hold the app back for long.
   * When the API is that slow, the built-in translations are installed before
   * resolving (bounded the same way), so the first render shows text rather
   * than raw keys. A later API response still replaces them with the merged
   * translations, admin overrides included.
   * @param {number} [timeoutMs]
   * @returns {Promise<void>}
   */
  async whenReady(timeoutMs = 3000) {
    const timedOut = await raceTimeout(
      this.ready.then(() => false),
      timeoutMs,
      true
    );
    if (timedOut) {
      await raceTimeout(this.applyBundledTranslations(), timeoutMs);
    }
  }

  async applyBundledTranslations() {
    const language = this.normalizeLanguageCode(i18n.language);
    // Unbundled languages fall back to English keys through fallbackLng.
    const bundledLanguage = BUNDLED_TRANSLATIONS[language] ? language : 'en';
    const translations = await loadBundledTranslations(bundledLanguage);
    // The API may have answered in the meantime; its translations win.
    if (translations && !this.translationCache.has(bundledLanguage)) {
      this.addTranslationsToI18n(bundledLanguage, translations);
    }
  }

  async loadPlatformConfig() {
    try {
      // The UI config carries defaultLanguage. fetchUIConfig shares its cache
      // with UIConfigContext, so the app doesn't request it a second time.
      this.platformConfig = await fetchUIConfig();
      if (this.platformConfig?.defaultLanguage) {
        this.defaultLanguage = this.platformConfig.defaultLanguage;
      }
    } catch (error) {
      console.warn('Failed to load UI configuration, using default language en:', error);
    }
  }

  normalizeLanguageCode(languageCode) {
    return languageCode?.split('-')[0].toLowerCase() || this.defaultLanguage;
  }

  async loadFullTranslations(language) {
    try {
      const normalizedLanguage = this.normalizeLanguageCode(language);

      // Check if translations are already cached
      if (this.translationCache.has(normalizedLanguage)) {
        const cachedTranslations = this.translationCache.get(normalizedLanguage);
        this.addTranslationsToI18n(normalizedLanguage, cachedTranslations);
        return;
      }

      // Check if translations are already being loaded
      if (this.pendingTranslations.has(normalizedLanguage)) {
        await this.pendingTranslations.get(normalizedLanguage);
        return;
      }

      // Load translations from API with retry logic
      const translationPromise = this.fetchAndCacheTranslationsWithRetry(normalizedLanguage);
      this.pendingTranslations.set(normalizedLanguage, translationPromise);

      const translations = await translationPromise;
      this.pendingTranslations.delete(normalizedLanguage);

      if (translations) {
        this.addTranslationsToI18n(normalizedLanguage, translations);

        // Handle different language variants
        if (language !== normalizedLanguage) {
          this.addTranslationsToI18n(language, translations);
        }

        // Emit loaded event
        if (typeof i18n.emit === 'function') {
          i18n.emit('loaded', true);
        }
      }
    } catch (error) {
      console.error(`Failed to load translations for language: ${language}`, error);
      this.pendingTranslations.delete(this.normalizeLanguageCode(language));

      if (typeof i18n.emit === 'function') {
        i18n.emit('loaded', false);
      }
    }
  }

  async fetchAndCacheTranslations(language) {
    try {
      const translations = await fetchTranslations(language);
      if (translations) {
        this.translationCache.set(language, translations);
        return translations;
      }
    } catch (error) {
      console.error(`Failed to fetch translations for ${language}:`, error);
    }
    return null;
  }

  async fetchAndCacheTranslationsWithRetry(language, maxRetries = 3) {
    let lastError;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const translations = await fetchTranslations(language);
        if (translations) {
          this.translationCache.set(language, translations);
          return translations;
        }
      } catch (error) {
        lastError = error;
        console.warn(
          `Failed to fetch translations for ${language} (attempt ${attempt}/${maxRetries}):`,
          error
        );

        if (attempt < maxRetries) {
          // Exponential backoff: wait 100ms, 200ms, 400ms
          const delay = 100 * Math.pow(2, attempt - 1);
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }

    console.error(
      `Failed to fetch translations for ${language} after ${maxRetries} attempts:`,
      lastError
    );
    return loadBundledTranslations(language);
  }

  addTranslationsToI18n(language, translations) {
    i18n.addResourceBundle(language, 'translation', translations, true, true);
  }

  async changeLanguage(language) {
    console.log(`Changing language to: ${language}`);

    // Prevent concurrent language changes
    if (this.languageChangeInProgress) {
      console.warn('Language change already in progress, skipping');
      return this.getCurrentLanguage();
    }

    try {
      this.languageChangeInProgress = true;

      // Load the translations first, then switch: components re-render on the
      // switch, and with the texts already there they render in the new language
      // instead of falling back to the default strings.
      await this.loadFullTranslations(language);
      await i18n.changeLanguage(language);
      document.documentElement.lang = language;

      return language;
    } finally {
      this.languageChangeInProgress = false;
    }
  }

  getCurrentLanguage() {
    return i18n.language || this.defaultLanguage;
  }

  getDefaultLanguage() {
    return this.defaultLanguage;
  }

  isReady() {
    return this.isInitialized;
  }

  clearCache() {
    this.translationCache.clear();
    this.pendingTranslations.clear();
  }
}

// Create singleton instance
const i18nService = new I18nService();

export default i18nService;
export { i18n };
