// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Microsoft Copilot (copilot.cloud.microsoft) conversation identity for first-turn route assignment.
 *
 * Copilot lands new conversations on `/` or `/home` and transitions via React Router to
 * `/chat/conversation/<uuid>` once the first message is submitted. That route transition can occur
 * while a tool call is executing or before delayed auto-insert/auto-submit fires. Accepting that
 * first-turn assignment keeps pending tool results bound to the live conversation exactly once,
 * while explicit navigation (history click, back/forward, new chat, or switching conversations)
 * invalidates the turn so results never leak across conversations.
 */

import { registerSpaRouteListener, resetSpaNavigationForTests, wasExplicitNavRouteChange } from './spaNavigation';

export const DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR = [
  '#m365-chat-input-shared-container [data-lexical-editor="true"][contenteditable="true"]',
  '#m365-chat-input-shared-container span.fai-EditorInput__input[contenteditable="true"]',
  '[data-test-id="chat-input-wrapper"] [data-lexical-editor="true"][contenteditable="true"]',
  '[data-chat-input-root] [data-lexical-editor="true"][contenteditable="true"]',
  '#m365-chat-input-shared-container [role="textbox"][contenteditable="true"]',
  '[data-chat-input-root] [role="textbox"][contenteditable="true"]',
].join(', ');

const EXTENSION_UI_SELECTOR =
  '.function-block, #mcp-input-chips-host, #mcp-input-chips-overlay, #mcp-popover-container, .mcp-sidebar';

const READONLY_CODE_BLOCK_SELECTOR =
  '[aria-readonly="true"], .scriptor-component-code-block, [id^="code-block-host-"]';

const isBrowser = (): boolean =>
  typeof window !== 'undefined' && typeof document !== 'undefined' && typeof location !== 'undefined';

/** True for `copilot.cloud.microsoft` (excludes GitHub Copilot and Microsoft auth hosts). */
export const isMsCopilotHostname = (hostname: string): boolean => {
  const host = hostname.trim().toLowerCase();
  return host === 'copilot.cloud.microsoft' || host.endsWith('.copilot.cloud.microsoft');
};

export const isMsCopilotHost = (): boolean => isBrowser() && isMsCopilotHostname(location.hostname);

/** Pathname identity: query/hash and trailing slashes never change conversation identity. */
export const normalizeMsCopilotPath = (path: string): string => {
  const clean = (path.split(/[?#]/)[0] || '/').replace(/\/+$/, '');
  return clean || '/';
};

export const isSameMsCopilotConversationPath = (fromPath: string, toPath: string): boolean =>
  normalizeMsCopilotPath(fromPath) === normalizeMsCopilotPath(toPath);

/** New-chat landing routes (`/` or `/home`). */
export const isMsCopilotNewChatPath = (path: string): boolean => {
  const normalized = normalizeMsCopilotPath(path).toLowerCase();
  return normalized === '/' || normalized === '/home';
};

/** Concrete conversation route (`/chat/conversation/<uuid>`). */
export const isMsCopilotConcreteChatPath = (path: string): boolean => {
  const normalized = normalizeMsCopilotPath(path);
  return /^\/chat\/conversation\/[^/]+$/i.test(normalized);
};

/**
 * Shared Copilot landing URLs (`/` or `/home`) are reused across unrelated conversations;
 * never persist URL-keyed execution history under them.
 */
export const isMsCopilotNewChatUrl = (url?: string): boolean => {
  try {
    const base = isBrowser() ? location.origin : 'https://copilot.cloud.microsoft';
    const parsed = url ? new URL(url, base) : isBrowser() ? new URL(location.href) : null;
    if (!parsed || !isMsCopilotHostname(parsed.hostname)) return false;
    return isMsCopilotNewChatPath(parsed.pathname);
  } catch {
    return false;
  }
};

export function isMsCopilotElementVisible(element: HTMLElement): boolean {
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

function isUsableComposerInput(node: HTMLElement): boolean {
  if (node.closest(EXTENSION_UI_SELECTOR)) return false;
  if (node.matches(READONLY_CODE_BLOCK_SELECTOR) || node.closest(READONLY_CODE_BLOCK_SELECTOR)) {
    return false;
  }
  if (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement) {
    return !node.disabled && !node.readOnly;
  }
  const ce = node.getAttribute('contenteditable');
  return node.isContentEditable || ce === 'true' || ce === '';
}

/**
 * Find Microsoft Copilot's active Lexical composer element while excluding extension UI
 * and read-only `<div role="textbox" aria-readonly="true">` code blocks inside replies.
 */
export function findMsCopilotChatInputElement(
  chatInputSelector: string = DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR,
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const selectors = chatInputSelector
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  let fallback: HTMLElement | null = null;
  for (const selector of selectors) {
    let matches: NodeListOf<Element>;
    try {
      matches = document.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const node of Array.from(matches)) {
      if (!(node instanceof HTMLElement)) continue;
      if (!isUsableComposerInput(node)) continue;
      if (isMsCopilotElementVisible(node)) return node;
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
  currentPath = normalizeMsCopilotPath(location.pathname);
  currentRawPath = getLivePathWithSearch();
};

const isContinuityIntact = (origin: { composer: Element }): boolean =>
  origin.composer.isConnected && findMsCopilotChatInputElement() === origin.composer;

const invalidateTurn = (): void => {
  landingOrigin = null;
  acceptedAssignment = null;
  sessionGeneration++;
};

const verifyAcceptedAssignment = (): void => {
  const accepted = acceptedAssignment;
  if (!accepted) return;
  if (normalizeMsCopilotPath(location.pathname) !== accepted.toPath) {
    invalidateTurn();
    return;
  }
  if (wasExplicitNavRouteChange(accepted.fromRawPath, accepted.toRawPath)) {
    invalidateTurn();
    return;
  }
  // Once settled on `/chat/conversation/<id>`, React may remount the composer within the same chat.
  // Drop the completed landing record without bumping `sessionGeneration`.
  if (!isContinuityIntact(accepted)) {
    acceptedAssignment = null;
  }
};

const armLandingOrigin = (): void => {
  if (!isMsCopilotNewChatPath(currentPath)) {
    landingOrigin = null;
    return;
  }
  if (landingOrigin && landingOrigin.path === currentPath && landingOrigin.composer.isConnected) return;
  const composer = findMsCopilotChatInputElement();
  if (composer) landingOrigin = { path: currentPath, composer };
};

const syncMsCopilotUrl = (): void => {
  if (!isBrowser() || !isMsCopilotHost()) return;
  if (!currentPath) syncCurrentRoute();
  verifyAcceptedAssignment();
  const nextPath = normalizeMsCopilotPath(location.pathname);
  const nextRawPath = getLivePathWithSearch();
  if (nextPath === currentPath) {
    currentRawPath = nextRawPath;
    if (isMsCopilotNewChatPath(currentPath) && (!landingOrigin || !landingOrigin.composer.isConnected)) {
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
    isMsCopilotNewChatPath(fromPath) &&
    isMsCopilotConcreteChatPath(nextPath) &&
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

const ensureMsCopilotTracking = (): void => {
  if (!isBrowser() || unsubSpaRoute) return;
  unsubSpaRoute = registerSpaRouteListener(() => syncMsCopilotUrl());
};

/**
 * Stable per-conversation generation captured when a tool run starts.
 * Only advances when the turn is invalidated (explicit navigation or switching conversations),
 * never on Copilot's own first-turn `/home` -> `/chat/conversation/<id>` assignment.
 */
export const getMsCopilotTurnSessionId = (): number => {
  if (!isMsCopilotHost()) return 0;
  ensureMsCopilotTracking();
  syncMsCopilotUrl();
  armLandingOrigin();
  return sessionGeneration;
};

/** True only for the accepted new-chat -> `/chat/conversation/<id>` assignment of the live chat. */
export const isMsCopilotFirstTurnIdAssignmentAllowed = (fromPath: string, toPath: string): boolean => {
  if (!isMsCopilotHost()) return false;
  ensureMsCopilotTracking();
  syncMsCopilotUrl();
  const accepted = acceptedAssignment;
  if (!accepted) return false;
  return accepted.fromPath === normalizeMsCopilotPath(fromPath) && accepted.toPath === normalizeMsCopilotPath(toPath);
};

export const initializeMsCopilotTurnGate = (): void => {
  if (!isMsCopilotHost()) return;
  if (!currentPath) syncCurrentRoute();
  ensureMsCopilotTracking();
  syncMsCopilotUrl();
  armLandingOrigin();
};

export const resetMsCopilotTurnGateForTests = (): void => {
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
