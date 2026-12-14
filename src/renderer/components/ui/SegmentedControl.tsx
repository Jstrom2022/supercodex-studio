// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  title?: string;
}

interface SegmentedControlProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  size?: 'xs' | 'sm';
  fullWidth?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = 'sm',
  fullWidth = true,
  className = '',
}: SegmentedControlProps<T>): React.ReactElement {
  const pad = size === 'xs' ? 'px-2 py-1 text-[10.5px]' : 'px-2.5 py-1.5 text-[11.5px]';

  return (
    <div
      className={`inline-flex items-center gap-0.5 p-[3px] rounded-[10px] bg-sc-inset border border-sc-border ${
        fullWidth ? 'w-full' : ''
      } ${className}`}
    >
      {options.map(option => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            title={option.title}
            onClick={() => onChange(option.value)}
            className={`${
              fullWidth ? 'flex-1' : ''
            } flex items-center justify-center gap-1 rounded-[7px] font-medium transition-all duration-150 ${pad} ${
              active
                ? 'bg-sc-elevated text-sc-text shadow-sc-pill border border-sc-border'
                : 'text-sc-secondary hover:text-sc-text border border-transparent'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
