import type { ParamValueElement } from '../core/types';
import { createLogger } from '@shared';

/**
 * Create a Trusted Type policy if available in the browser
 */

const logger = createLogger('DOMUtils');

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '\u00a9',
  reg: '\u00ae',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
};

/**
 * Decode HTML entities in a string without touching `innerHTML` (Trusted-Types-safe).
 */
export const decodeHtml = (html: string): string => {
  if (!html || !html.includes('&')) return html;
  return html.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return match;
        }
      }
      return match;
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)
      ? NAMED_HTML_ENTITIES[lower]!
      : match;
  });
};

/**
 * Format osascript commands for better readability
 */
export const formatOsascript = (cmd: string): string => {
  return cmd.replace(/\s-e\s'/g, "\n    -e '").replace(/osascript/, 'osascript\n   ');
};

/**
 * Safely set content of a DOM element
 */
export const safelySetContent = (
  element: ParamValueElement,
  content: string | null | undefined,
  isHtml = false,
): void => {
  try {
    content = content || ''; // Ensure content is not null/undefined

    // Check if the element is meant for streaming, regardless of the parameter name
    if (element.hasAttribute('data-streaming')) {
      let preElement = element.querySelector<HTMLPreElement>('pre');
      if (!preElement) {
        // Clear existing content and create the <pre> structure safely
        while (element.firstChild) {
          element.removeChild(element.firstChild);
        }
        preElement = document.createElement('pre');
        // Apply necessary styles for the <pre> element
        preElement.style.fontFamily = "'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace";
        preElement.style.fontSize = '13px';
        preElement.style.lineHeight = '1.5';
        preElement.style.whiteSpace = 'pre-wrap';
        preElement.style.backgroundColor = 'inherit';
        preElement.style.color = 'inherit';
        preElement.style.border = 'none';
        preElement.style.margin = '0';
        preElement.style.padding = '10px';
        preElement.style.overflowX = 'auto';
        preElement.style.overflowY = 'auto';
        preElement.style.flex = '1';
        preElement.style.minHeight = '30px'; // Ensure a minimum height
        element.appendChild(preElement);

        // Adjust the container element's styles
        element.style.display = 'flex';
        element.style.flexDirection = 'column';
        element.style.padding = '0'; // Remove padding from container, apply to pre
        element.style.overflow = 'hidden'; // Hide overflow on container
      }

      // Set the content inside the <pre> element using textContent (CSP-safe)
      preElement.textContent = content;
      element.setAttribute('data-rendered-length', String(content.length));

      // Force scroll to bottom for streaming effect
      const forceScrollToBottom = () => {
        if (preElement && element) {
          // Scroll the container, not the pre element directly for better control
          element.scrollTop = element.scrollHeight;
        }
      };
      // Use timeouts to ensure scrolling happens after rendering updates
      setTimeout(forceScrollToBottom, 0);
      setTimeout(forceScrollToBottom, 50);
      setTimeout(forceScrollToBottom, 100);
    } else {
      // Standard non-streaming content setting - always use textContent for CSP safety
      // Clear existing content first
      while (element.firstChild) {
        element.removeChild(element.firstChild);
      }

      // Set content using CSP-safe methods
      const textNode = document.createTextNode(content);
      element.appendChild(textNode);

      element.removeAttribute('data-rendered-length');
      // Remove potentially added styles if it was previously streaming
      element.style.display = '';
      element.style.flexDirection = '';
      element.style.padding = '';
      element.style.overflow = '';
      // Remove the <pre> element if it exists from a previous streaming state
      const existingPre = element.querySelector('pre');
      if (existingPre) {
        existingPre.remove();
      }
    }
  } catch (e) {
    logger.error('Error setting content:', e);
    // Fallback: Ensure content is displayed even if an error occurs
    while (element.firstChild) {
      element.removeChild(element.firstChild);
    }
    element.appendChild(document.createTextNode(content || ''));
    element.removeAttribute('data-rendered-length');
    // Basic scroll attempt on error during streaming
    if (element.hasAttribute('data-streaming')) {
      setTimeout(() => {
        element.scrollTop = element.scrollHeight;
      }, 0);
    }
  }
};
