// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useState } from 'react';
import { HelpCircle } from 'lucide-react';

interface SectionHeaderProps {
  title: React.ReactNode;
  icon?: React.ReactNode;
  count?: number;
  tip?: string;
  tipTitle?: string;
  action?: React.ReactNode;
}

export const SectionHeader: React.FC<SectionHeaderProps> = ({
  title,
  icon,
  count,
  tip,
  tipTitle,
  action,
}) => {
  const [showTip, setShowTip] = useState(false);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5 min-w-0">
          {icon && <span className="text-sc-muted shrink-0">{icon}</span>}
          <h3 className="text-[11px] font-semibold tracking-[0.02em] text-sc-secondary truncate">
            {title}
          </h3>
          {count !== undefined && (
            <span className="px-1.5 py-[1px] rounded-full bg-sc-active text-sc-muted text-[10px] font-medium tabular-nums">
              {count}
            </span>
          )}
          {tip && (
            <button
              type="button"
              onClick={() => setShowTip(v => !v)}
              title={tipTitle || tip}
              aria-label={tipTitle || 'Help'}
              aria-expanded={showTip}
              className={`p-0.5 rounded-full transition-colors ${
                showTip
                  ? 'text-sc-accent-text bg-sc-accent-soft'
                  : 'text-sc-muted hover:text-sc-text hover:bg-sc-active'
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>

      {tip && showTip && (
        <div className="px-3 py-2 rounded-[10px] bg-sc-accent-soft border border-sc-accent-border text-[11px] text-sc-secondary leading-relaxed">
          {tip}
        </div>
      )}
    </div>
  );
};
