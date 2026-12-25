// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React from 'react';

export type SwitchTone = 'accent' | 'emerald' | 'amber' | 'neutral';

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  tone?: SwitchTone;
  size?: 'sm' | 'md';
  disabled?: boolean;
  ariaLabel?: string;
}

const TONE_TRACK: Record<SwitchTone, string> = {
  accent: 'bg-[var(--accent)]',
  emerald: 'bg-[var(--emerald-solid)]',
  amber: 'bg-[var(--amber-solid)]',
  neutral: 'bg-[var(--switch-neutral-on)]',
};

export const Switch: React.FC<SwitchProps> = ({
  checked,
  onChange,
  tone = 'accent',
  size = 'sm',
  disabled = false,
  ariaLabel,
}) => {
  const isSm = size === 'sm';
  const trackSize = isSm ? 'w-[28px] h-[16px]' : 'w-[32px] h-[18px]';
  const knobSize = isSm ? 'w-[12px] h-[12px]' : 'w-[14px] h-[14px]';
  const knobShift = checked
    ? isSm
      ? 'translate-x-[14px]'
      : 'translate-x-[16px]'
    : 'translate-x-[2px]';

  const knobBg =
    checked && tone === 'neutral'
      ? 'bg-sc-app dark:bg-[#0f1115]'
      : 'bg-white';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={e => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex items-center shrink-0 rounded-full transition-colors duration-200 ease-out focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${trackSize} ${
        checked ? TONE_TRACK[tone] : 'bg-[var(--switch-off)]'
      } ${disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <span
        className={`pointer-events-none inline-block rounded-full shadow-[0_1px_2px_rgba(0,0,0,0.35)] transform transition-transform duration-200 ease-out ${knobSize} ${knobShift} ${knobBg}`}
      />
    </button>
  );
};

interface SwitchRowProps {
  label: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  tone?: SwitchTone;
  size?: 'sm' | 'md';
  disabled?: boolean;
  className?: string;
}

export const SwitchRow: React.FC<SwitchRowProps> = ({
  label,
  description,
  icon,
  checked,
  onChange,
  tone = 'accent',
  size = 'sm',
  disabled = false,
  className = '',
}) => {
  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      onClick={() => !disabled && onChange(!checked)}
      onKeyDown={e => {
        if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onChange(!checked);
        }
      }}
      className={`flex items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-sc-card-hover ${
        disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
      } ${className}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        {icon && <div className="mt-[2px] shrink-0">{icon}</div>}
        <div className="min-w-0 space-y-0.5">
          <div className="text-[12px] font-medium text-sc-text leading-[1.35]">{label}</div>
          {description && (
            <div className="text-[11px] text-sc-secondary/80 leading-[1.45]">{description}</div>
          )}
        </div>
      </div>
      <Switch checked={checked} onChange={onChange} tone={tone} size={size} disabled={disabled} />
    </div>
  );
};
