// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Trusted-Types-safe DOM & SVG helpers.
 *
 * Host pages such as `gemini.google.com` and `aistudio.google.com` enforce
 * `Content-Security-Policy: require-trusted-types-for 'script'`, which blocks
 * every raw `innerHTML` assignment (even `el.innerHTML = ''`) inside Electron's
 * isolated preload world. Building elements and SVG icons via standard DOM APIs
 * (`createElementNS`, `replaceChildren`) avoids all HTML-string sinks.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface SvgNodeSpec {
  tag: string;
  attrs?: Record<string, string>;
  children?: SvgNodeSpec[];
}

export interface SvgIconSpec {
  viewBox: string;
  width?: string;
  height?: string;
  className?: string;
  attrs?: Record<string, string>;
  children: SvgNodeSpec[];
}

function buildSvgNode(spec: SvgNodeSpec): SVGElement {
  const el = document.createElementNS(SVG_NS, spec.tag);
  if (spec.attrs) {
    for (const [key, value] of Object.entries(spec.attrs)) {
      el.setAttribute(key, value);
    }
  }
  if (spec.children) {
    for (const child of spec.children) {
      el.appendChild(buildSvgNode(child));
    }
  }
  return el;
}

/**
 * Construct an `<svg>` element using `document.createElementNS` (zero `innerHTML`).
 */
export function createSvgElement(spec: SvgIconSpec): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  if (spec.className) svg.setAttribute('class', spec.className);
  if (spec.width) svg.setAttribute('width', spec.width);
  if (spec.height) svg.setAttribute('height', spec.height);
  svg.setAttribute('viewBox', spec.viewBox);
  if (spec.attrs) {
    for (const [key, value] of Object.entries(spec.attrs)) {
      svg.setAttribute(key, value);
    }
  }
  for (const child of spec.children) {
    svg.appendChild(buildSvgNode(child));
  }
  return svg;
}

/**
 * Remove all child nodes without assigning `innerHTML = ''` (TrustedHTML-safe).
 */
export function clearElement(element: Element): void {
  if (typeof element.replaceChildren === 'function') {
    element.replaceChildren();
    return;
  }
  while (element.firstChild) {
    element.removeChild(element.firstChild);
  }
}

/**
 * Shared 14x14 downward chevron icon used by expandable cards and result headers.
 */
export function createChevronSvg(className?: string): SVGSVGElement {
  return createSvgElement({
    className,
    width: '14',
    height: '14',
    viewBox: '0 0 24 24',
    attrs: { fill: 'none' },
    children: [
      {
        tag: 'path',
        attrs: {
          d: 'M8 10l4 4 4-4',
          stroke: 'currentColor',
          'stroke-width': '2',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
      },
    ],
  });
}

/**
 * Replace a button's children with an SVG icon followed by an empty `<span>` label element.
 */
export function setButtonIconAndLabel(button: HTMLElement, icon: SVGSVGElement): HTMLSpanElement {
  const label = document.createElement('span');
  if (typeof button.replaceChildren === 'function') {
    button.replaceChildren(icon, label);
  } else {
    clearElement(button);
    button.appendChild(icon);
    button.appendChild(label);
  }
  return label;
}
