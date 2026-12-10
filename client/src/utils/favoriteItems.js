// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// Generic factory function for handling favorite items using localStorage

/**
 * Storage keys whose IDs are compared in lower case. App IDs are lowercase-only
 * since 5.5.2, and the V275 config migration lowercased the ones stored before;
 * a favorite saved earlier keeps its old case in the browser.
 */
const LOWERCASE_ID_KEYS = new Set(['ihub_favorite_apps', 'office_favoriteApps']);

/**
 * Factory function that creates favorite item helpers for a given storage key
 * @param {string} storageKey - The localStorage key to use for storing favorites
 * @returns {Object} Object containing getFavorites, isFavorite, and toggleFavorite methods
 */
export const createFavoriteItemHelpers = storageKey => {
  const normalize = LOWERCASE_ID_KEYS.has(storageKey)
    ? id => (typeof id === 'string' ? id.toLowerCase() : id)
    : id => id;

  /**
   * Get the list of favorite item IDs from localStorage
   * @returns {string[]} Array of favorited item IDs
   */
  const getFavorites = () => {
    try {
      const stored = localStorage.getItem(storageKey);
      const favorites = stored ? JSON.parse(stored) : [];
      return Array.isArray(favorites) ? [...new Set(favorites.map(normalize))] : [];
    } catch (error) {
      console.error(`Error retrieving favorite items for ${storageKey}:`, error);
      return [];
    }
  };

  /**
   * Check if an item is marked as favorite
   * @param {string} itemId - The ID of the item to check
   * @returns {boolean} Whether the item is favorited
   */
  const isFavorite = itemId => {
    const favorites = getFavorites();
    return favorites.includes(normalize(itemId));
  };

  /**
   * Toggle the favorite status of an item
   * @param {string} itemId - The ID of the item to toggle
   * @returns {boolean} The new favorite status
   */
  const toggleFavorite = itemId => {
    try {
      const favorites = getFavorites();
      const id = normalize(itemId);
      const isCurrentlyFavorite = favorites.includes(id);

      let newFavorites;
      if (isCurrentlyFavorite) {
        // Remove from favorites
        newFavorites = favorites.filter(favorite => favorite !== id);
      } else {
        // Add to favorites
        newFavorites = [...favorites, id];
      }

      localStorage.setItem(storageKey, JSON.stringify(newFavorites));
      // Notify other mounted components (e.g. the sidebar and the apps list)
      // so they can refresh their favorite state without a page reload.
      try {
        window.dispatchEvent(
          new CustomEvent('ihub:favorites-changed', {
            detail: { storageKey, favorites: newFavorites }
          })
        );
      } catch {
        // Ignore environments without window/CustomEvent (e.g. SSR/tests)
      }
      return !isCurrentlyFavorite; // Return the new status
    } catch (error) {
      console.error(`Error toggling favorite item for ${storageKey}:`, error);
      return isFavorite(itemId); // Return the current status if there was an error
    }
  };

  return {
    getFavorites,
    isFavorite,
    toggleFavorite
  };
};
