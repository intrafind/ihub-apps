// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import {
  defineIhubAppElement,
  ELEMENT_NAME,
  showElementError
} from '../../../client/src/IhubAppElement';

/**
 * `<ihub-app>` asks `prepare`, loads the app through `load`, mounts it into
 * itself, keeps it when moved and unmounts it when removed; index.html renders
 * the app through it, in the form the auth gate plugin looks for.
 */

const mounted = new Set();
const prepare = jest.fn(() => true);
const mount = element => {
  element.textContent = 'iHub app';
  mounted.add(element);
  return () => {
    element.textContent = '';
    mounted.delete(element);
  };
};
let loadResult = () => Promise.resolve(mount);
const load = jest.fn(() => loadResult());

/** Lets the load promise and the deferred unmount (a microtask) settle. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

beforeAll(() => {
  defineIhubAppElement({ load, prepare });
});

afterEach(async () => {
  document.body.innerHTML = '';
  await settle();
  expect(mounted.size).toBe(0);
  loadResult = () => Promise.resolve(mount);
  prepare.mockImplementation(() => true);
  jest.clearAllMocks();
});

test('defining the element again is harmless and keeps the first definition', async () => {
  const other = jest.fn();
  expect(() => defineIhubAppElement({ load: other })).not.toThrow();
  document.body.append(document.createElement(ELEMENT_NAME));
  await settle();
  expect(other).not.toHaveBeenCalled();
});

test('loads the app and mounts it into the element in the light DOM', async () => {
  const element = document.createElement(ELEMENT_NAME);
  document.body.append(element);
  await settle();

  expect(prepare).toHaveBeenCalledWith(element);
  expect(element.shadowRoot).toBeNull();
  expect(element.textContent).toBe('iHub app');
  expect(mounted.has(element)).toBe(true);
});

test('does not load the app when prepare refuses', async () => {
  prepare.mockImplementation(() => false);
  const element = document.createElement(ELEMENT_NAME);
  document.body.append(element);
  await settle();

  expect(load).not.toHaveBeenCalled();
  expect(mounted.size).toBe(0);
});

test('keeps the app when the element is moved', async () => {
  const first = document.createElement('div');
  const second = document.createElement('div');
  document.body.append(first, second);
  const element = document.createElement(ELEMENT_NAME);
  first.append(element);
  await settle();

  second.append(element);
  await settle();

  expect(load).toHaveBeenCalledTimes(1);
  expect(mounted.has(element)).toBe(true);
});

test('unmounts the app when the element is removed', async () => {
  const element = document.createElement(ELEMENT_NAME);
  document.body.append(element);
  await settle();

  element.remove();
  await settle();

  expect(element.textContent).toBe('');
  expect(mounted.size).toBe(0);
});

test('does not mount an element that was removed while the app was loading', async () => {
  let finishLoad;
  loadResult = () =>
    new Promise(resolve => {
      finishLoad = () => resolve(mount);
    });
  const element = document.createElement(ELEMENT_NAME);
  document.body.append(element);
  element.remove();
  await settle();

  finishLoad();
  await settle();

  expect(mounted.size).toBe(0);
});

test('loads again when the load finished between removing and adding the element', async () => {
  const element = document.createElement(ELEMENT_NAME);
  document.body.append(element);
  // Added again before the deferred unmount check, but after the load settled.
  queueMicrotask(() => document.body.append(element));
  element.remove();
  await settle();

  expect(mounted.has(element)).toBe(true);
});

test('shows an error in the element when the app cannot be loaded', async () => {
  loadResult = () => Promise.reject(new Error('chunk failed'));
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  const element = document.createElement(ELEMENT_NAME);
  document.body.append(element);
  await settle();

  expect(element.querySelector('.ihub-app-error')?.textContent).toMatch(/could not be loaded/);
  expect(consoleError).toHaveBeenCalled();
  consoleError.mockRestore();
});

test('starts when the host sets api-base after adding the element', async () => {
  prepare.mockImplementation(element => {
    if (element.hasAttribute('api-base')) return true;
    showElementError(element, 'no address');
    return false;
  });
  const element = document.createElement(ELEMENT_NAME);
  document.body.append(element);
  expect(element.textContent).toBe('no address');

  element.setAttribute('api-base', 'https://ihub.example.com');
  expect(element.querySelector('.ihub-app-error')).toBeNull();
  await settle();
  expect(mounted.has(element)).toBe(true);

  element.setAttribute('api-base', 'https://other.example.com');
  await settle();
  expect(load).toHaveBeenCalledTimes(1);
});

test('index.html renders the app through <ihub-app id="root">, as the auth gate plugin expects', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../../../client/index.html'), 'utf8');
  const plugin = fs.readFileSync(
    path.resolve(__dirname, '../../../client/vite-plugins/vite-plugin-auth-gate.js'),
    'utf8'
  );
  const tag = plugin.match(/const APP_ROOT_TAG = '([^']+)'/)[1];

  expect(tag).toBe('<ihub-app id="root"></ihub-app>');
  expect(html).toContain(tag);
  expect(html).not.toContain('<div id="root">');
});
