// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useId } from 'react';

interface BrandMarkProps {
  className?: string;
}

/**
 * SuperCodex Studio brand icon: interlocking code-loop ribbons (<S>) with an AI four-point spark.
 * Uses React useId() to guarantee unique SVG gradient/mask IDs when multiple instances mount simultaneously.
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
        <linearGradient id={id('bg')} x1="14%" y1="6%" x2="86%" y2="94%">
          <stop offset="0%" stopColor="#18274B" />
          <stop offset="48%" stopColor="#0C1429" />
          <stop offset="100%" stopColor="#060A15" />
        </linearGradient>
        <linearGradient id={id('rim')} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#BAE6FD" stopOpacity="0.52" />
          <stop offset="45%" stopColor="#38BDF8" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#818CF8" stopOpacity="0.34" />
        </linearGradient>
        <linearGradient id={id('uLow')} x1="28%" y1="42%" x2="62%" y2="66%" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0284C7" />
          <stop offset="100%" stopColor="#2563EB" />
        </linearGradient>
        <linearGradient id={id('uTop')} x1="240" y1="450" x2="610" y2="250" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#22D3EE" />
          <stop offset="52%" stopColor="#2DD4BF" />
          <stop offset="100%" stopColor="#5EEAD4" />
        </linearGradient>
        <linearGradient id={id('uFold')} x1="337.7" y1="452" x2="355.9" y2="485.3" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#02182B" stopOpacity="0.62" />
          <stop offset="100%" stopColor="#082F49" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={id('lUp')} x1="72%" y1="58%" x2="38%" y2="34%" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4338CA" />
          <stop offset="100%" stopColor="#3B82F6" />
        </linearGradient>
        <linearGradient id={id('lBot')} x1="784" y1="574" x2="414" y2="774" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#A78BFA" />
          <stop offset="52%" stopColor="#818CF8" />
          <stop offset="100%" stopColor="#60A5FA" />
        </linearGradient>
        <linearGradient id={id('lFold')} x1="686.4" y1="572" x2="668.1" y2="538.7" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E1B4B" stopOpacity="0.66" />
          <stop offset="100%" stopColor="#312E81" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={id('spark')} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="55%" stopColor="#E0F2FE" />
          <stop offset="100%" stopColor="#7DD3FC" />
        </linearGradient>
        <mask id={id('mU')}>
          <rect width="1024" height="1024" fill="black" />
          <path
            d="M 578 274 L 318 416 Q 268 442 318 468 L 502 574"
            fill="none"
            stroke="white"
            strokeWidth="88"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </mask>
        <mask id={id('mL')}>
          <rect width="1024" height="1024" fill="black" />
          <path
            d="M 446 750 L 706 608 Q 756 582 706 556 L 522 450"
            fill="none"
            stroke="white"
            strokeWidth="88"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </mask>
      </defs>

      <rect x="20" y="20" width="984" height="984" rx="224" fill={`url(#${id('bg')})`} />

      <g transform="translate(512 512) scale(1.18) translate(-512 -512)">
        <g mask={`url(#${id('mU')})`}>
          <rect x="180" y="180" width="500" height="500" fill={`url(#${id('uLow')})`} />
          <polygon points="179.7,538.3 653.6,279.4 673.7,316.3 199.8,575.2" fill={`url(#${id('uFold')})`} />
          <polygon points="179.7,538.3 653.6,279.4 570,120 120,380" fill={`url(#${id('uTop')})`} />
        </g>

        <g mask={`url(#${id('mL')})`}>
          <rect x="344" y="344" width="500" height="500" fill={`url(#${id('lUp')})`} />
          <polygon points="844.3,485.7 370.4,744.6 350.3,707.7 824.2,448.8" fill={`url(#${id('lFold')})`} />
          <polygon points="844.3,485.7 370.4,744.6 454,904 904,644" fill={`url(#${id('lBot')})`} />
        </g>

        <g transform="translate(716, 326)">
          <path
            d="M 0 -86 C 6 -24 24 -6 86 0 C 24 6 6 24 0 86 C -6 24 -24 6 -86 0 C -24 -6 -6 -24 0 -86 Z"
            fill={`url(#${id('spark')})`}
          />
          <path
            d="M 0 -46 C 3 -13 13 -3 46 0 C 13 3 3 13 0 46 C -3 13 -13 3 -46 0 C -13 -3 -3 -13 0 -46 Z"
            fill="#FFFFFF"
          />
        </g>
      </g>

      <rect
        x="24"
        y="24"
        width="976"
        height="976"
        rx="220"
        fill="none"
        stroke={`url(#${id('rim')})`}
        strokeWidth="12"
      />
    </svg>
  );
};
