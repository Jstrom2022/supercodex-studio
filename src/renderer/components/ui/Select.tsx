// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  hint?: string;
}

interface SelectProps<T extends string = string> {
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  size?: 'xs' | 'sm';
  className?: string;
  menuClassName?: string;
  testId?: string;
  disabled?: boolean;
}

/**
 * Minimalist custom dropdown selector replacing jarring native <select> elements.
 */
export function Select<T extends string = string>({
  value,
  options,
  onChange,
  placeholder,
  size = 'sm',
  className = '',
  menuClassName = '',
  testId,
  disabled = false,
}: SelectProps<T>): React.ReactElement {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selected = options.find(opt => opt.value === value) ?? null;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const sizeClasses =
    size === 'xs'
      ? 'h-[26px] px-2 text-[11px] rounded-[7px]'
      : 'h-[32px] px-2.5 text-[12px] rounded-[8px]';

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => !disabled && setOpen(v => !v)}
        className={`w-full flex items-center justify-between gap-2 sc-input text-left ${sizeClasses} ${
          open ? 'border-[var(--accent)] ring-2 ring-[var(--accent-ring)]' : ''
        } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
      >
        <span className="truncate flex items-center gap-1.5 min-w-0">
          <span className={selected ? 'text-sc-text font-medium truncate' : 'text-sc-muted truncate'}>
            {selected?.label ?? placeholder ?? ''}
          </span>
          {selected?.hint && (
            <span className="text-[10px] font-mono text-sc-muted truncate shrink-0">
              {selected.hint}
            </span>
          )}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-sc-muted shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-sc-text' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className={`absolute left-0 right-0 mt-1 z-50 sc-popover border border-sc-border-default p-1 max-h-60 overflow-y-auto animate-sc-popover-in ${menuClassName}`}
        >
          {options.map(option => {
            const isSelected = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[7px] text-left text-[12px] transition-colors ${
                  isSelected
                    ? 'bg-sc-active text-sc-text font-medium'
                    : 'text-sc-secondary hover:bg-sc-card-hover hover:text-sc-text'
                }`}
              >
                <div className="min-w-0 flex items-center gap-1.5">
                  <span className="truncate">{option.label}</span>
                  {option.hint && (
                    <span className="text-[10px] font-mono text-sc-muted truncate">
                      {option.hint}
                    </span>
                  )}
                </div>
                {isSelected && <Check className="w-3.5 h-3.5 text-sc-accent-text shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
