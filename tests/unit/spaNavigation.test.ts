// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import { beforeEach, test } from 'vitest';

type Listener = (event?: any) => void;

class MockNode {
  parentElement: MockElement | null = null;
}

class MockElement extends MockNode {
  readonly children: MockElement[] = [];
  readonly tagName: string;
  textContent: string;

  constructor(
    private readonly tag: string,
    private readonly attrs: Record<string, string> = {},
    parent: MockElement | null = null,
    textContent = '',
  ) {
    super();
    this.tagName = tag.toUpperCase();
    this.textContent = textContent;
    this.parentElement = parent;
    if (parent) {
      parent.children.push(this);
    }
  }

  hasAttribute(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }

  getAttribute(name: string): string | null {
    return this.hasAttribute(name) ? this.attrs[name] : null;
  }

  contains(other: MockNode | null): boolean {
    let cur: MockNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  private matchesSingleSelector(token: string): boolean {
    const t = token.trim().toLowerCase();
    if (!t) return false;
    const tagAttrMatch = /^([a-z0-9-]+)\[([a-z0-9-]+)\]$/.exec(t);
    if (tagAttrMatch) {
      const [, tagName, attr] = tagAttrMatch;
      return this.tag.toLowerCase() === tagName && this.hasAttribute(attr);
    }
    if (t === this.tag.toLowerCase()) return true;
    const eqMatch = /^\[([a-z0-9-]+)=([^\]]+)\]$/.exec(t);
    if (eqMatch) {
      const [, attr, val] = eqMatch;
      return (this.attrs[attr] || '').toLowerCase() === val.replace(/^["']|["']$/g, '');
    }
    const containsMatch = /^\[([a-z0-9-]+)\*=([^\]]+)\]$/.exec(t);
    if (containsMatch) {
      const [, attr, val] = containsMatch;
      return (this.attrs[attr] || '').toLowerCase().includes(val.replace(/^["']|["']$/g, ''));
    }
    const presenceMatch = /^\[([a-z0-9-]+)\]$/.exec(t);
    if (presenceMatch) {
      return this.hasAttribute(presenceMatch[1]);
    }
    return false;
  }

  querySelectorAll(selector: string): MockElement[] {
    const tokens = selector.split(',').map(s => s.trim());
    const found: MockElement[] = [];
    const walk = (node: MockElement) => {
      for (const child of node.children) {
        if (tokens.some(token => child.matchesSingleSelector(token))) {
          found.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  closest(selector: string): MockElement | null {
    const tokens = selector.split(',').map(s => s.trim());
    let cur: MockElement | null = this;
    while (cur) {
      if (tokens.some(token => cur!.matchesSingleSelector(token))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }
}

const captureListeners = new Map<string, Listener[]>();
const bubbleListeners = new Map<string, Listener[]>();
const navListeners = new Map<string, Listener[]>();

const mockLocation = {
  origin: 'https://gemini.google.com',
  pathname: '/app',
  search: '',
};

const mockHistory = {
  pushState(_data: unknown, _unused: string, url?: string | URL | null) {
    if (url != null) {
      const parsed = new URL(String(url), mockLocation.origin);
      mockLocation.pathname = parsed.pathname;
      mockLocation.search = parsed.search;
    }
  },
  replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
    if (url != null) {
      const parsed = new URL(String(url), mockLocation.origin);
      mockLocation.pathname = parsed.pathname;
      mockLocation.search = parsed.search;
    }
  },
};

const mockWindow = {
  history: mockHistory,
  navigation: {
    addEventListener(type: string, fn: Listener) {
      const list = navListeners.get(type) ?? [];
      list.push(fn);
      navListeners.set(type, list);
    },
  },
  addEventListener(type: string, fn: Listener, capture?: boolean | AddEventListenerOptions) {
    const isCapture = typeof capture === 'boolean' ? capture : Boolean(capture?.capture);
    const bucket = isCapture ? captureListeners : bubbleListeners;
    const list = bucket.get(type) ?? [];
    list.push(fn);
    bucket.set(type, list);
  },
  setInterval() {
    return 0;
  },
};

Object.assign(globalThis, {
  Node: MockNode,
  Element: MockElement,
  location: mockLocation,
  document: { documentElement: null, body: null },
  window: mockWindow,
});

const spaNavModulePromise = import('@chat-engine/render_prescript/src/provenance/spaNavigation');

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

const waitMacrotask = (ms = 20): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const fireWindowClickCapture = (target: MockElement): void => {
  for (const fn of captureListeners.get('click') ?? []) {
    fn({ target, isTrusted: true, eventPhase: 1 });
  }
};

const fireWindowClickBubble = (target: MockElement): void => {
  for (const fn of bubbleListeners.get('click') ?? []) {
    fn({ target, isTrusted: true, eventPhase: 3 });
  }
};

const fireCurrentEntryChange = (): void => {
  for (const fn of navListeners.get('currententrychange') ?? []) {
    fn({});
  }
};

beforeEach(async () => {
  const { ensureSpaNavigationTracking, resetSpaNavigationForTests } = await spaNavModulePromise;
  ensureSpaNavigationTracking();
  mockLocation.pathname = '/app';
  mockLocation.search = '';
  resetSpaNavigationForTests();
});

test('trusted click microtask checkpoint before target handler preserves click state for Main World pushState', async () => {
  const { registerSpaRouteListener, wasUserInitiatedRouteChange } = await spaNavModulePromise;
  const button = new MockElement('button');
  const events: string[] = [];
  const unsubscribe = registerSpaRouteListener(kind => events.push(kind));

  try {
    fireWindowClickCapture(button);
    await flushMicrotasks();
    mockLocation.pathname = '/app/existing-trusted-1';
    fireCurrentEntryChange();

    assert.equal(wasUserInitiatedRouteChange('/app', '/app/existing-trusted-1'), true);
    fireWindowClickBubble(button);
    assert.equal(wasUserInitiatedRouteChange('/app', '/app/existing-trusted-1'), true);
    assert.ok(events.includes('check'));
  } finally {
    unsubscribe();
  }
});

test('noteSubmissionGesture cancels pending macrotask click state', async () => {
  const { noteSubmissionGesture, wasUserInitiatedRouteChange } = await spaNavModulePromise;
  const button = new MockElement('button');

  fireWindowClickCapture(button);
  noteSubmissionGesture();
  mockLocation.pathname = '/app/formal-assigned-4';
  await waitMacrotask();

  assert.equal(wasUserInitiatedRouteChange('/app', '/app/formal-assigned-4'), false);
});

test('sidebar toggle button inside nav/aside does not taint platform migration', async () => {
  const { wasUserInitiatedRouteChange } = await spaNavModulePromise;
  const nav = new MockElement('nav');
  const toggleBtn = new MockElement('button', { 'aria-expanded': 'false', 'aria-label': 'Main menu' }, nav);

  fireWindowClickCapture(toggleBtn);
  fireWindowClickBubble(toggleBtn);
  await waitMacrotask();

  assert.equal(wasUserInitiatedRouteChange('/app', '/app'), false);
  mockLocation.pathname = '/app/formal-after-sidebar-toggle';
  assert.equal(wasUserInitiatedRouteChange('/app', '/app/formal-after-sidebar-toggle'), false);
});

test('same-row sibling primary button vs menu button distinguishes role accurately', async () => {
  const { resetSpaNavigationForTests, wasUserInitiatedRouteChange } = await spaNavModulePromise;
  const aside = new MockElement('aside');
  const row = new MockElement('div', { role: 'listitem', 'data-test-id': 'conversation-row-shared' }, aside);
  const primary = new MockElement('button', { 'aria-label': 'More options' }, row, 'More options');
  const menu = new MockElement('button', { 'aria-label': 'Options', 'data-testid': 'conversation-options' }, row, '⋮');

  mockLocation.pathname = '/app';
  resetSpaNavigationForTests();
  fireWindowClickCapture(primary);
  mockHistory.pushState({}, '', '/app/existing-primary');
  fireWindowClickBubble(primary);
  assert.equal(wasUserInitiatedRouteChange('/app', '/app/existing-primary'), true);

  mockLocation.pathname = '/app';
  resetSpaNavigationForTests();
  fireWindowClickCapture(menu);
  await Promise.resolve();
  mockHistory.pushState({}, '', '/app/formal-menu');
  assert.equal(wasUserInitiatedRouteChange('/app', '/app/formal-menu'), false);
});
