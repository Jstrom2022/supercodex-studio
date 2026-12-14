// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Muse (muse.ai) conversation identity for first-turn thread ID allocation.
 *
 * Muse serves a brand-new chat at `/` or `/thread/new` and rewrites the URL to `/thread/<id>`
 * once the first turn is created. That rewrite can occur while a manual tool run is in flight or
 * before delayed auto-insert/auto-submit fires. Accepting that first-turn transition keeps the
 * pending result attached to the same conversation exactly once, while any explicit navigation
 * (history link, back/forward, or switching between concrete threads) invalidates the turn so
 * results never leak into another thread.
 */

import { registerSpaRouteListener, resetSpaNavigationForTests, wasExplicitNavRouteChange } from './spaNavigation';

export const DEFAULT_MUSE_CHAT_INPUT_SELECTOR = [
  'textarea[data-hatch-composer-prehydration-input="true"]',
  '[data-hatch-composer-root="true"] textarea',
  '[data-hatch-composer-chrome="true"] textarea',
  'textarea[aria-label="消息"]',
  'textarea[aria-label="Message"]',
].join(', ');

const EXTENSION_UI_SELECTOR =
  '.function-block, #mcp-input-chips-host, #mcp-input-chips-overlay, #mcp-popover-container, .mcp-sidebar';

const isBrowser = (): boolean =>
  typeof window !== 'undefined' && typeof document !== 'undefined' && typeof location !== 'undefined';

/** True for `muse.ai` and `www.muse.ai` (excludes dedicated auth hosts such as `auth.muse.ai`). */
export const isMuseHostname = (hostname: string): boolean => {
  const host = hostname.toLowerCase();
  return host === 'muse.ai' || host === 'www.muse.ai';
};

export const isMuseHost = (): boolean => isBrowser() && isMuseHostname(location.hostname);

/** Pathname identity: query/hash and trailing slashes never change the thread identity. */
export const normalizeMusePath = (path: string): string => {
  const clean = (path.split(/[?#]/)[0] || '/').replace(/\/+$/, '');
  return clean || '/';
};

export const isSameMuseConversationPath = (fromPath: string, toPath: string): boolean =>
  normalizeMusePath(fromPath) === normalizeMusePath(toPath);

/** New-thread landing routes (`/` or `/thread/new`). */
export const isMuseNewChatPath = (path: string): boolean => {
  const normalized = normalizeMusePath(path);
  return normalized === '/' || normalized === '/thread/new';
};

/** Concrete thread route (`/thread/<id>`, excluding `/thread/new`). */
export const isMuseConcreteThreadPath = (path: string): boolean => {
  const normalized = normalizeMusePath(path);
  return normalized !== '/thread/new' && /^\/thread\/[^/]+$/.test(normalized);
};

export function isMuseElementVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.hidden) return false;
  if (element.closest('[hidden]')) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }
  }
  return true;
}

/** Find Muse's active composer textarea while excluding extension-owned UI nodes. */
export function findMuseChatInputElement(
  chatInputSelector: string = DEFAULT_MUSE_CHAT_INPUT_SELECTOR,
): HTMLTextAreaElement | null {
  if (typeof document === 'undefined') return null;
  const selectors = chatInputSelector
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  let fallback: HTMLTextAreaElement | null = null;
  for (const selector of selectors) {
    let matches: NodeListOf<Element>;
    try {
      matches = document.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const node of Array.from(matches)) {
      if (!(node instanceof HTMLTextAreaElement)) continue;
      if (node.closest(EXTENSION_UI_SELECTOR)) continue;
      if (isMuseElementVisible(node)) return node;
      if (!fallback && node.isConnected) fallback = node;
    }
  }
  return fallback;
}

interface LandingOrigin {
  path: string;
  composer: Element;
}

interface AcceptedAssignment {
  fromPath: string;
  toPath: string;
  fromRawPath: string;
  toRawPath: string;
  composer: Element;
}

let currentPath = '';
let currentRawPath = '';
let sessionGeneration = 0;
let landingOrigin: LandingOrigin | null = null;
let acceptedAssignment: AcceptedAssignment | null = null;
let unsubSpaRoute: (() => void) | null = null;

const getLivePathWithSearch = (): string => `${location.pathname}${location.search}`;

const syncCurrentRoute = (): void => {
  currentPath = normalizeMusePath(location.pathname);
  currentRawPath = getLivePathWithSearch();
};

const isContinuityIntact = (origin: { composer: Element }): boolean =>
  origin.composer.isConnected && findMuseChatInputElement() === origin.composer;

const invalidateTurn = (): void => {
  landingOrigin = null;
  acceptedAssignment = null;
  sessionGeneration++;
};

const verifyAcceptedAssignment = (): void => {
  const accepted = acceptedAssignment;
  if (!accepted) return;
  if (normalizeMusePath(location.pathname) !== accepted.toPath) {
    invalidateTurn();
    return;
  }
  if (wasExplicitNavRouteChange(accepted.fromRawPath, accepted.toRawPath)) {
    invalidateTurn();
    return;
  }
  // Once settled on `/thread/<id>`, React may remount the composer within the same thread.
  // Drop the completed landing record without bumping `sessionGeneration`.
  if (!isContinuityIntact(accepted)) {
    acceptedAssignment = null;
  }
};

const armLandingOrigin = (): void => {
  if (!isMuseNewChatPath(currentPath)) {
    landingOrigin = null;
    return;
  }
  if (landingOrigin && landingOrigin.path === currentPath) return;
  const composer = findMuseChatInputElement();
  if (composer) landingOrigin = { path: currentPath, composer };
};

const syncMuseUrl = (): void => {
  if (!isBrowser() || !isMuseHost()) return;
  if (!currentPath) syncCurrentRoute();
  verifyAcceptedAssignment();
  const nextPath = normalizeMusePath(location.pathname);
  const nextRawPath = getLivePathWithSearch();
  if (nextPath === currentPath) {
    currentRawPath = nextRawPath;
    if (isMuseNewChatPath(currentPath) && (!landingOrigin || !landingOrigin.composer.isConnected)) {
      armLandingOrigin();
    }
    return;
  }

  const fromPath = currentPath;
  const fromRawPath = currentRawPath;
  const landing = landingOrigin;
  const canAccept =
    !acceptedAssignment &&
    landing !== null &&
    landing.path === fromPath &&
    isMuseNewChatPath(fromPath) &&
    isMuseConcreteThreadPath(nextPath) &&
    isContinuityIntact(landing) &&
    !wasExplicitNavRouteChange(fromRawPath, nextRawPath);

  if (canAccept && landing) {
    acceptedAssignment = {
      fromPath,
      toPath: nextPath,
      fromRawPath,
      toRawPath: nextRawPath,
      composer: landing.composer,
    };
    landingOrigin = null;
    currentPath = nextPath;
    currentRawPath = nextRawPath;
    return;
  }

  invalidateTurn();
  currentPath = nextPath;
  currentRawPath = nextRawPath;
};

const ensureMuseTracking = (): void => {
  if (!isBrowser() || unsubSpaRoute) return;
  unsubSpaRoute = registerSpaRouteListener(() => syncMuseUrl());
};

/**
 * Stable per-conversation generation captured when a tool run starts.
 * Only advances when the turn is invalidated (explicit navigation or switching threads),
 * never on Muse's own first-turn `/thread/new` -> `/thread/<id>` ID assignment.
 */
export const getMuseTurnSessionId = (): number => {
  if (!isMuseHost()) return 0;
  ensureMuseTracking();
  syncMuseUrl();
  armLandingOrigin();
  return sessionGeneration;
};

/** True only for the accepted new-thread -> `/thread/<id>` assignment of the live conversation. */
export const isMuseFirstTurnIdAssignmentAllowed = (fromPath: string, toPath: string): boolean => {
  if (!isMuseHost()) return false;
  ensureMuseTracking();
  syncMuseUrl();
  const accepted = acceptedAssignment;
  if (!accepted) return false;
  return accepted.fromPath === normalizeMusePath(fromPath) && accepted.toPath === normalizeMusePath(toPath);
};

export const initializeMuseTurnGate = (): void => {
  if (!isMuseHost()) return;
  if (!currentPath) syncCurrentRoute();
  ensureMuseTracking();
  syncMuseUrl();
  armLandingOrigin();
};

export const resetMuseTurnGateForTests = (): void => {
  if (isBrowser()) {
    syncCurrentRoute();
  } else {
    currentPath = '';
    currentRawPath = '';
  }
  sessionGeneration++;
  landingOrigin = null;
  acceptedAssignment = null;
  resetSpaNavigationForTests();
};
