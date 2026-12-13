// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The documentation site (GitHub Pages) behaves like the documentation inside iHub
 * (Admin → Documentation): the contents grouped by SUMMARY section and collapsible, a breadcrumb,
 * "On this page" with the heading being read marked, a search box with a result list, code blocks
 * with a toolbar, and a light/dark switch. mdBook renders the pages (theme/index.hbs); this script
 * only works on the rendered HTML, so every page still reads without it.
 */
(function () {
  'use strict';

  const root = typeof path_to_root === 'string' ? path_to_root : '';
  const THEME_KEY = 'ihub-docs-theme';
  const OPEN_SECTIONS_KEY = 'ihub-docs-open-sections';
  /** How far below the top of the window a heading counts as the one being read. */
  const READING_LINE_PX = 96;
  const MIN_QUERY_LENGTH = 2;
  const MAX_RESULTS = 20;

  const CHEVRON =
    '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M8.22 5.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06-1.06L11.94 10 8.22 6.28a.75.75 0 0 1 0-1.06Z" clip-rule="evenodd"/></svg>';

  const escapeHtml = value =>
    String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  /** A URL without fragment, query and `.html`, with `/` meaning `/index`. */
  function pageKey(href) {
    const url = new URL(href, document.baseURI);
    let path = url.pathname;
    if (path.endsWith('/')) path += 'index.html';
    return path.replace(/\.html$/, '');
  }
  const currentKey = pageKey(window.location.href);

  // --- Contents model ---------------------------------------------------------------------------

  /** SUMMARY as sections of nodes `{ title, href, children }`, from mdBook's generated list. */
  function readToc() {
    const template = document.createElement('template');
    template.innerHTML = window.docsTocHtml || '';
    const list = template.content.querySelector('ol');
    const sections = [];
    let section = { id: 'intro', title: null, items: [] };

    const readItems = ol => {
      const nodes = [];
      for (const li of ol.children) {
        if (li.tagName !== 'LI' || li.classList.contains('spacer')) continue;
        if (li.classList.contains('part-title')) continue;
        const wrapper = li.querySelector(
          ':scope > .chapter-link-wrapper, :scope > a, :scope > div'
        );
        const link = li.querySelector(':scope > .chapter-link-wrapper > a, :scope > a');
        const sub = li.querySelector(':scope > ol');
        if (!wrapper && !link && !sub) continue;
        const label = link || wrapper;
        let title = '';
        if (label) {
          const clone = label.cloneNode(true);
          clone
            .querySelectorAll('strong[aria-hidden], .chapter-fold-toggle')
            .forEach(el => el.remove());
          title = clone.textContent.trim();
        }
        nodes.push({
          title,
          href: link ? new URL(root + link.getAttribute('href'), document.baseURI).href : null,
          children: sub ? readItems(sub) : []
        });
      }
      return nodes;
    };

    if (!list) return sections;
    for (const li of list.children) {
      if (li.tagName !== 'LI') continue;
      if (li.classList.contains('part-title')) {
        if (section.items.length > 0 || section.title) sections.push(section);
        section = {
          id: `part-${sections.length}-${li.textContent.trim()}`,
          title: li.textContent.trim(),
          items: []
        };
        continue;
      }
      const wrapperList = document.createElement('ol');
      wrapperList.appendChild(li.cloneNode(true));
      section.items.push(...readItems(wrapperList));
    }
    if (section.items.length > 0 || section.title) sections.push(section);
    return sections;
  }

  /** Every page in reading order with its section and the entries above it. */
  function flattenPages(sections) {
    const pages = [];
    const walk = (nodes, section, ancestors) => {
      for (const node of nodes) {
        if (node.href) pages.push({ ...node, section, ancestors });
        if (node.children.length) walk(node.children, section, [...ancestors, node]);
      }
    };
    sections.forEach(section => walk(section.items, section, []));
    return pages;
  }

  const sections = readToc();
  const pages = flattenPages(sections);
  const currentPage =
    pages.find(page => pageKey(page.href) === currentKey) ||
    // `/` and `index.html` alias the first page (README.md).
    (/\/index$/.test(currentKey) ? pages[0] : null);
  const isCurrent = node => Boolean(currentPage && node.href && node.href === currentPage.href);
  const containsCurrent = nodes =>
    nodes.some(node => isCurrent(node) || containsCurrent(node.children));

  // --- Contents (sidebar and drawer) -----------------------------------------------------------

  function readOpenSections() {
    try {
      const stored = JSON.parse(sessionStorage.getItem(OPEN_SECTIONS_KEY) || 'null');
      if (Array.isArray(stored)) return new Set(stored);
    } catch (e) {
      // Private mode or corrupt value: start with the current section only.
    }
    return new Set();
  }
  const openSections = readOpenSections();
  const currentSection = sections.find(section => containsCurrent(section.items));
  if (currentSection) openSections.add(currentSection.id);
  const saveOpenSections = () => {
    try {
      sessionStorage.setItem(OPEN_SECTIONS_KEY, JSON.stringify([...openSections]));
    } catch (e) {
      // Not remembered across pages; nothing else depends on it.
    }
  };

  function renderNodes(nodes, depth) {
    const ul = document.createElement('ul');
    ul.className = depth === 0 ? 'docs-nav-list' : 'docs-nav-list docs-nav-sublist';
    for (const node of nodes) {
      const li = document.createElement('li');
      if (node.href) {
        const a = document.createElement('a');
        a.href = node.href;
        a.className = 'docs-nav-link';
        a.textContent = node.title;
        if (isCurrent(node)) {
          a.setAttribute('aria-current', 'page');
          a.dataset.docsNavActive = 'true';
        }
        li.appendChild(a);
      } else {
        const span = document.createElement('span');
        span.className = 'docs-nav-heading';
        span.textContent = node.title;
        li.appendChild(span);
      }
      if (node.children.length) li.appendChild(renderNodes(node.children, depth + 1));
      ul.appendChild(li);
    }
    return ul;
  }

  const navInstances = [];

  function syncNav() {
    const allOpen = sections.every(section => !section.title || openSections.has(section.id));
    for (const container of navInstances) {
      container.querySelectorAll('[data-section-id]').forEach(group => {
        const open = openSections.has(group.dataset.sectionId);
        group.querySelector('.docs-nav-section-toggle').setAttribute('aria-expanded', String(open));
        group.querySelector('.docs-nav-section-items').hidden = !open;
      });
      const toggleAll = container.querySelector('.docs-nav-toggle-all');
      if (toggleAll) toggleAll.textContent = allOpen ? 'Collapse all' : 'Expand all';
    }
  }

  function renderNav(container) {
    const instance = container.dataset.instance || 'nav';
    const nav = document.createElement('nav');
    nav.setAttribute('aria-label', 'Documentation contents');

    const bar = document.createElement('div');
    bar.className = 'docs-nav-bar';
    const toggleAll = document.createElement('button');
    toggleAll.type = 'button';
    toggleAll.className = 'docs-nav-toggle-all';
    toggleAll.addEventListener('click', () => {
      const allOpen = sections.every(section => !section.title || openSections.has(section.id));
      openSections.clear();
      if (allOpen) {
        if (currentSection) openSections.add(currentSection.id);
      } else {
        sections.forEach(section => openSections.add(section.id));
      }
      saveOpenSections();
      syncNav();
    });
    bar.appendChild(toggleAll);
    nav.appendChild(bar);

    const groups = document.createElement('div');
    groups.className = 'docs-nav-sections';
    sections.forEach((section, index) => {
      if (!section.title) {
        groups.appendChild(renderNodes(section.items, 0));
        return;
      }
      const group = document.createElement('div');
      group.dataset.sectionId = section.id;
      const listId = `docs-nav-${instance}-${index}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'docs-nav-section-toggle';
      button.setAttribute('aria-controls', listId);
      button.innerHTML = `<span>${escapeHtml(section.title)}</span>${CHEVRON}`;
      button.addEventListener('click', () => {
        if (openSections.has(section.id)) openSections.delete(section.id);
        else openSections.add(section.id);
        saveOpenSections();
        syncNav();
      });
      const items = document.createElement('div');
      items.id = listId;
      items.className = 'docs-nav-section-items';
      items.appendChild(renderNodes(section.items, 0));
      group.append(button, items);
      groups.appendChild(group);
    });
    nav.appendChild(groups);
    container.replaceChildren(nav);
    navInstances.push(container);
    syncNav();
  }

  /** Keep the current page visible in a long contents list; only the list's own scroller moves. */
  function revealActive(scroller) {
    const active = scroller?.querySelector('[data-docs-nav-active]');
    if (!active || active.getClientRects().length === 0) return;
    const box = scroller.getBoundingClientRect();
    const link = active.getBoundingClientRect();
    if (link.top < box.top || link.bottom > box.bottom) {
      scroller.scrollTop += link.top - box.top - box.height / 3;
    }
  }

  // --- Breadcrumb ---------------------------------------------------------------------------------

  function renderBreadcrumb() {
    const list = document.getElementById('docs-breadcrumb');
    if (!list || !currentPage || currentPage.href === pages[0].href) return;
    const crumbs = [
      ...(currentPage.section?.title ? [{ title: currentPage.section.title, href: null }] : []),
      ...currentPage.ancestors.filter(node => node.href !== pages[0].href),
      { title: currentPage.title, href: null, current: true }
    ];
    for (const crumb of crumbs) {
      const li = document.createElement('li');
      li.innerHTML = CHEVRON;
      const item = document.createElement(crumb.href ? 'a' : 'span');
      if (crumb.href) item.href = crumb.href;
      if (crumb.current) item.setAttribute('aria-current', 'page');
      item.textContent = crumb.title;
      li.appendChild(item);
      list.appendChild(li);
    }
  }

  // --- Article ------------------------------------------------------------------------------------

  const article = document.getElementById('docs-article');

  /** Heading text stays text; a "#" anchor appears on hover, as in the admin viewer. */
  function addHeadingAnchors() {
    article.querySelectorAll('h2[id], h3[id], h4[id]').forEach(heading => {
      const link = heading.querySelector(':scope > a.header');
      if (link) link.replaceWith(...link.childNodes);
      const anchor = document.createElement('a');
      anchor.className = 'docs-heading-anchor';
      anchor.href = `#${encodeURIComponent(heading.id)}`;
      anchor.setAttribute('aria-label', 'Link to this section');
      anchor.textContent = '#';
      heading.appendChild(anchor);
    });
    article.querySelectorAll('h1 > a.header').forEach(link => link.replaceWith(...link.childNodes));
  }

  function frameTables() {
    article.querySelectorAll('.table-wrapper').forEach(wrapper => {
      wrapper.classList.add('docs-table');
      wrapper.setAttribute('role', 'region');
      wrapper.setAttribute('aria-label', 'Table');
      wrapper.tabIndex = 0;
    });
  }

  const LANGUAGE_LABELS = { js: 'javascript', sh: 'bash', shell: 'bash', yml: 'yaml' };

  /** Highlighted code with a toolbar on top: the language and a copy button. */
  function enhanceCodeBlocks() {
    const hljs = window.hljs;
    article.querySelectorAll('pre > code').forEach(code => {
      const pre = code.parentElement;
      if (pre.classList.contains('mermaid')) return;
      const languageClass = [...code.classList].find(name => name.startsWith('language-'));
      const language = languageClass ? languageClass.slice('language-'.length) : '';
      if (hljs && language && hljs.getLanguage && hljs.getLanguage(language)) {
        try {
          if (hljs.highlightElement) hljs.highlightElement(code);
          else hljs.highlightBlock(code);
        } catch (e) {
          // Unhighlighted code is still code.
        }
      }
      code.classList.add('hljs');
      pre.tabIndex = 0;

      const container = document.createElement('div');
      container.className = 'code-block-container';
      const toolbar = document.createElement('div');
      toolbar.className = 'code-block-toolbar';
      const label = document.createElement('span');
      label.textContent = LANGUAGE_LABELS[language] || language || 'text';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'code-copy-btn';
      copy.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 0 1-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 0 1 1.5.124m7.5 10.376h3.375c.621 0 1.125-.504 1.125-1.125V11.25c0-4.46-3.243-8.161-7.5-9.376-.83-.234-1.69-.374-2.625-.374H9.375c-.621 0-1.125.504-1.125 1.125v3.5m7.5 10.375H9.375a1.125 1.125 0 0 1-1.125-1.125v-9.25m12 6.625v-1.875a3.375 3.375 0 0 0-3.375-3.375h-1.5a1.125 1.125 0 0 1-1.125-1.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H9.75"/></svg><span>Copy</span>';
      copy.addEventListener('click', () => {
        const done = ok => {
          copy.querySelector('span').textContent = ok ? 'Copied' : 'Copy failed';
          setTimeout(() => {
            copy.querySelector('span').textContent = 'Copy';
          }, 2000);
        };
        if (navigator.clipboard) {
          navigator.clipboard.writeText(code.innerText).then(
            () => done(true),
            () => done(false)
          );
        } else {
          done(false);
        }
      });
      toolbar.append(label, copy);
      pre.replaceWith(container);
      container.append(toolbar, pre);
    });
  }

  // --- On this page -------------------------------------------------------------------------------

  function renderOutline() {
    const outline = document.getElementById('docs-outline');
    if (!outline || !article) return;
    const headings = [...article.querySelectorAll('h2[id], h3[id]')].filter(
      heading => !heading.closest('.docs-page-header, blockquote, .docs-callout, table')
    );
    if (headings.length < 2) return;
    const list = outline.querySelector('ul');
    const links = new Map();
    for (const heading of headings) {
      const clone = heading.cloneNode(true);
      clone.querySelectorAll('.docs-heading-anchor').forEach(anchor => anchor.remove());
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = `#${encodeURIComponent(heading.id)}`;
      a.textContent = clone.textContent.trim();
      if (heading.tagName === 'H3') a.className = 'docs-outline-sub';
      li.appendChild(a);
      list.appendChild(li);
      links.set(heading.id, a);
    }
    outline.hidden = false;

    let frame = 0;
    let activeId = '';
    const update = () => {
      frame = 0;
      let current = headings[0].id;
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top <= READING_LINE_PX) current = heading.id;
        else break;
      }
      if (current === activeId) return;
      links.get(activeId)?.removeAttribute('aria-current');
      links.get(current)?.setAttribute('aria-current', 'location');
      activeId = current;
    };
    update();
    window.addEventListener(
      'scroll',
      () => {
        if (!frame) frame = requestAnimationFrame(update);
      },
      { passive: true }
    );
  }

  // --- Start page: one card per section -----------------------------------------------------------

  function renderSectionCards() {
    const browse = document.getElementById('docs-browse');
    if (!browse) return;
    const grid = browse.querySelector('ul');
    for (const section of sections) {
      if (!section.title) continue;
      const sectionPages = flattenPages([section]);
      if (sectionPages.length === 0) continue;
      const shown = sectionPages.slice(0, 4);
      const li = document.createElement('li');
      li.className = 'docs-browse-card';
      li.innerHTML =
        `<h3><a href="${escapeHtml(sectionPages[0].href)}">${escapeHtml(section.title)}</a></h3>` +
        `<ul>${shown
          .map(page => `<li><a href="${escapeHtml(page.href)}">${escapeHtml(page.title)}</a></li>`)
          .join('')}</ul>` +
        (sectionPages.length > shown.length
          ? `<p>+${sectionPages.length - shown.length} more</p>`
          : '');
      grid.appendChild(li);
    }
    browse.hidden = grid.children.length === 0;
  }

  // --- Search -------------------------------------------------------------------------------------

  function setupSearch() {
    const box = document.getElementById('docs-search');
    if (!box) return;
    const input = document.getElementById('docs-search-input');
    const panel = document.getElementById('docs-search-panel');
    const list = document.getElementById('docs-search-results');
    const message = document.getElementById('docs-search-message');
    const status = document.getElementById('docs-search-status');
    let index = null;
    let loading = null;
    let results = [];
    let activeIndex = -1;
    let timer = 0;

    function loadIndex() {
      if (loading) return loading;
      loading = new Promise((resolve, reject) => {
        window.search = window.search || {};
        const script = document.createElement('script');
        script.src = window.path_to_searchindex_js;
        script.onload = () => {
          try {
            index = window.elasticlunr.Index.load(window.search.index);
            resolve(index);
          } catch (e) {
            reject(e);
          }
        };
        script.onerror = reject;
        document.head.appendChild(script);
      });
      return loading;
    }

    function snippet(body, terms) {
      const text = String(body || '')
        .replace(/\s+/g, ' ')
        .trim();
      const lower = text.toLowerCase();
      let at = -1;
      for (const term of terms) {
        at = lower.indexOf(term);
        if (at !== -1) break;
      }
      let start = Math.max(0, at - 60);
      // Start and end on a word boundary.
      if (start > 0) start = text.indexOf(' ', start) + 1 || start;
      let end = Math.min(text.length, start + 220);
      if (end < text.length)
        end = text.lastIndexOf(' ', end) > start ? text.lastIndexOf(' ', end) : end;
      return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
    }

    function runSearch(query) {
      const options = window.search.search_options || {};
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      // Every word first; any word when that finds nothing.
      let hits = index.search(query, { ...options, bool: 'AND', expand: true });
      if (hits.length === 0) hits = index.search(query, { ...options, expand: true });
      return hits.slice(0, MAX_RESULTS).map(hit => {
        const doc = index.documentStore.getDoc(hit.ref);
        const crumbs = String(doc.breadcrumbs || '').split(' » ');
        return {
          href: root + window.search.doc_urls[hit.ref],
          heading: doc.title,
          page: crumbs[0] || doc.title,
          snippet: snippet(doc.body, terms)
        };
      });
    }

    function setActive(next) {
      activeIndex = next;
      [...list.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === next)));
      if (next >= 0) {
        input.setAttribute('aria-activedescendant', `docs-search-option-${next}`);
        list.children[next]?.scrollIntoView({ block: 'nearest' });
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    function show(open) {
      panel.hidden = !open;
      input.setAttribute('aria-expanded', String(open));
      if (!open) setActive(-1);
    }

    function render(query) {
      list.replaceChildren();
      activeIndex = -1;
      input.removeAttribute('aria-activedescendant');
      results.forEach((result, i) => {
        const li = document.createElement('li');
        li.id = `docs-search-option-${i}`;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        const sameTitle = result.heading === result.page;
        li.innerHTML =
          `<div class="docs-search-hit-title">${escapeHtml(result.heading)}</div>` +
          (sameTitle ? '' : `<div class="docs-search-hit-page">${escapeHtml(result.page)}</div>`) +
          (result.snippet
            ? `<p class="docs-search-hit-snippet">${escapeHtml(result.snippet)}</p>`
            : '');
        li.addEventListener('mousedown', event => event.preventDefault());
        li.addEventListener('mousemove', () => {
          if (activeIndex !== i) setActive(i);
        });
        li.addEventListener('click', () => {
          window.location.href = result.href;
        });
        list.appendChild(li);
      });
      const text =
        results.length === 0 ? `Nothing found for "${query}".` : `${results.length} results`;
      list.hidden = results.length === 0;
      message.hidden = results.length !== 0;
      message.textContent = results.length === 0 ? text : '';
      status.textContent = text;
    }

    function update() {
      const query = input.value.trim();
      if (query.length < MIN_QUERY_LENGTH) {
        show(false);
        return;
      }
      show(true);
      if (!index) {
        list.hidden = true;
        message.hidden = false;
        message.textContent = 'Searching...';
      }
      loadIndex().then(
        () => {
          if (input.value.trim() !== query) return;
          results = runSearch(query);
          render(query);
        },
        () => {
          list.hidden = true;
          message.hidden = false;
          message.textContent = 'Search failed';
        }
      );
    }

    input.addEventListener('focus', () => {
      loadIndex().catch(() => {});
      if (input.value.trim().length >= MIN_QUERY_LENGTH) show(true);
    });
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(update, 120);
    });
    input.addEventListener('keydown', event => {
      const open = !panel.hidden && results.length > 0;
      if (event.key === 'ArrowDown' && open) {
        event.preventDefault();
        setActive(activeIndex < results.length - 1 ? activeIndex + 1 : 0);
      } else if (event.key === 'ArrowUp' && open) {
        event.preventDefault();
        setActive(activeIndex > 0 ? activeIndex - 1 : results.length - 1);
      } else if (event.key === 'Enter' && open) {
        event.preventDefault();
        window.location.href = results[Math.max(activeIndex, 0)].href;
      } else if (event.key === 'Escape') {
        if (!panel.hidden) show(false);
        else input.blur();
      }
    });
    box.addEventListener('focusout', event => {
      if (!box.contains(event.relatedTarget)) show(false);
    });

    document.addEventListener('keydown', event => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target.closest && target.closest('input, textarea, select, [contenteditable="true"]'))
        return;
      event.preventDefault();
      input.focus();
    });
  }

  // --- Light / dark -------------------------------------------------------------------------------

  function setupThemeToggle() {
    const button = document.getElementById('docs-theme-toggle');
    if (!button) return;
    const label = () => {
      const dark = document.documentElement.getAttribute('data-theme') === 'dark';
      button.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    };
    label();
    button.addEventListener('click', () => {
      const next =
        document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch (e) {
        // Applies to this page only.
      }
      label();
    });
    // Follow the OS while no choice is stored.
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', event => {
      let stored = null;
      try {
        stored = localStorage.getItem(THEME_KEY);
      } catch (e) {
        // No stored choice.
      }
      if (stored) return;
      document.documentElement.setAttribute('data-theme', event.matches ? 'dark' : 'light');
      label();
    });
  }

  // --- Drawer (small screens) ---------------------------------------------------------------------

  function setupDrawer() {
    const drawer = document.getElementById('docs-drawer');
    const opener = document.querySelector('[data-docs-drawer-open]');
    if (!drawer || !opener) return;
    const panel = drawer.querySelector('.docs-drawer-panel');
    const closeButton = drawer.querySelector('.docs-drawer-header [data-docs-drawer-close]');
    const onKeyDown = event => {
      if (event.key === 'Escape') close();
      if (event.key !== 'Tab') return;
      const focusable = [...panel.querySelectorAll('a[href], button:not([hidden])')].filter(
        el => el.getClientRects().length > 0
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    function open() {
      drawer.hidden = false;
      opener.setAttribute('aria-expanded', 'true');
      document.body.classList.add('docs-drawer-open');
      document.addEventListener('keydown', onKeyDown);
      closeButton.focus();
      revealActive(drawer.querySelector('.docs-drawer-body'));
    }
    function close() {
      drawer.hidden = true;
      opener.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('docs-drawer-open');
      document.removeEventListener('keydown', onKeyDown);
      opener.focus();
    }
    opener.addEventListener('click', open);
    drawer
      .querySelectorAll('[data-docs-drawer-close]')
      .forEach(el => el.addEventListener('click', close));
  }

  // --- Previous / next with the arrow keys --------------------------------------------------------

  function setupPagerKeys() {
    document.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const target = event.target;
      if (
        target.closest &&
        target.closest('input, textarea, select, pre, .docs-table, [contenteditable="true"]')
      ) {
        return;
      }
      if (!document.getElementById('docs-drawer')?.hidden) return;
      const link = document.querySelector(
        event.key === 'ArrowLeft' ? '.docs-pager a[rel="prev"]' : '.docs-pager a[rel~="next"]'
      );
      if (link) window.location.href = link.href;
    });
  }

  // --- Start ---------------------------------------------------------------------------------------

  window.docsSite = { renderNav };

  if (!document.body.classList.contains('docs-print')) {
    document.querySelectorAll('docs-nav').forEach(renderNav);
    revealActive(document.querySelector('.docs-sidebar-scroll'));
    renderBreadcrumb();
    setupSearch();
    setupThemeToggle();
    setupDrawer();
    setupPagerKeys();
  }
  if (article) {
    addHeadingAnchors();
    frameTables();
    enhanceCodeBlocks();
    renderOutline();
    renderSectionCards();
  }
})();
