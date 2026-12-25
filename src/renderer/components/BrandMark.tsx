// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useId } from 'react';

interface BrandMarkProps {
  className?: string;
}

/**
 * SuperCodex Studio brand icon: luminous pearl-ceramic tile with 3-tier isometric liquid-glass stack
 * (Sky Cyan × Frosted White × Mist Indigo), representing Web AI × WebCodex × RTK unified workbench.
 * Uses React useId() to guarantee unique SVG gradient IDs when multiple instances mount simultaneously.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ className = 'w-6 h-6' }) => {
  const uid = useId().replace(/:/g, '');
  const id = (name: string) => `sc-${name}-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1024 1024"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={id('bg')} x1="16%" y1="6%" x2="84%" y2="96%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="55%" stopColor="#F4F7FC" />
          <stop offset="100%" stopColor="#E4ECF8" />
        </linearGradient>
        <linearGradient id={id('rim')} x1="10%" y1="4%" x2="90%" y2="96%">
          <stop offset="0%" stopColor="#E2E8F0" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#94A3B8" stopOpacity="0.45" />
        </linearGradient>
        <linearGradient id={id('botSide')} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#3B66F5" />
          <stop offset="50%" stopColor="#2243D4" />
          <stop offset="100%" stopColor="#4A74FF" />
        </linearGradient>
        <linearGradient id={id('botTop')} x1="14%" y1="8%" x2="86%" y2="92%">
          <stop offset="0%" stopColor="#608CFF" />
          <stop offset="100%" stopColor="#2A50E6" />
        </linearGradient>
        <linearGradient id={id('midSide')} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#DCE8FB" />
          <stop offset="50%" stopColor="#BDCEF0" />
          <stop offset="100%" stopColor="#E2ECFB" />
        </linearGradient>
        <linearGradient id={id('midTop')} x1="16%" y1="8%" x2="86%" y2="92%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#E4EEFD" />
        </linearGradient>
        <linearGradient id={id('topSide')} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="50%" stopColor="#1982F2" />
          <stop offset="100%" stopColor="#5FD7FF" />
        </linearGradient>
        <linearGradient id={id('topFace')} x1="18%" y1="6%" x2="84%" y2="92%">
          <stop offset="0%" stopColor="#8BE6FF" />
          <stop offset="46%" stopColor="#45C8FF" />
          <stop offset="100%" stopColor="#2787FC" />
        </linearGradient>
      </defs>

      <rect x="20" y="20" width="984" height="984" rx="224" fill={`url(#${id('bg')})`} />

      <g transform="translate(512 512) scale(1.06) translate(-512 -512)">
        <path
          d="M 556,506 L 734,612 Q 778,638 734,664 L 556,770 Q 512,796 468,770 L 290,664 Q 246,638 290,612 L 468,506 Q 512,480 556,506 Z"
          transform="translate(0, 68)"
          fill="#3B82F6"
          opacity="0.16"
        />

        {/* Tier 3 (Bottom): Mist Indigo */}
        <path
          d="M 268,610 L 268,666 Q 268,680 290,693 L 468,799 Q 512,825 556,799 L 734,693 Q 756,680 756,666 L 756,610 Z"
          fill={`url(#${id('botSide')})`}
        />
        <path
          d="M 556,478 L 734,584 Q 778,610 734,636 L 556,742 Q 512,768 468,742 L 290,636 Q 246,610 290,584 L 468,478 Q 512,452 556,478 Z"
          fill={`url(#${id('botTop')})`}
        />

        {/* Tier 2 (Middle): Frosted White */}
        <path
          d="M 268,484 L 268,540 Q 268,554 290,567 L 468,673 Q 512,699 556,673 L 734,567 Q 756,554 756,540 L 756,484 Z"
          fill={`url(#${id('midSide')})`}
        />
        <path
          d="M 556,352 L 734,458 Q 778,484 734,510 L 556,616 Q 512,642 468,616 L 290,510 Q 246,484 290,458 L 468,352 Q 512,326 556,352 Z"
          fill={`url(#${id('midTop')})`}
          stroke="#D4E2F8"
          strokeWidth="5"
        />

        {/* Tier 1 (Top): Sky-Cyan Glass */}
        <path
          d="M 268,358 L 268,414 Q 268,428 290,441 L 468,547 Q 512,573 556,547 L 734,441 Q 756,428 756,414 L 756,358 Z"
          fill={`url(#${id('topSide')})`}
        />
        <path
          d="M 556,226 L 734,332 Q 778,358 734,384 L 556,490 Q 512,516 468,490 L 290,384 Q 246,358 290,332 L 468,226 Q 512,200 556,226 Z"
          fill={`url(#${id('topFace')})`}
        />
        <path
          d="M 294,386 L 468,490 Q 512,516 556,490 L 730,386"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="8"
          strokeLinecap="round"
          opacity="0.65"
        />
      </g>

      <rect
        x="24"
        y="24"
        width="976"
        height="976"
        rx="220"
        fill="none"
        stroke={`url(#${id('rim')})`}
        strokeWidth="11"
      />
    </svg>
  );
};
