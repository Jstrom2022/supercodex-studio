// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect } from 'react';

interface ModalShellProps {
  children: React.ReactNode;
  onClose?: () => void;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  maxWidthClass?: string;
  className?: string;
  testId?: string;
}

/**
 * Consistent precision modal backdrop + elevated frame with subtle entrance animation.
 */
export const ModalShell: React.FC<ModalShellProps> = ({
  children,
  onClose,
  closeOnBackdrop = true,
  closeOnEscape = true,
  maxWidthClass = 'max-w-2xl',
  className = '',
  testId,
}) => {
  useEffect(() => {
    if (!closeOnEscape || !onClose) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeOnEscape, onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] backdrop-blur-md p-4 animate-sc-fade-in"
      onClick={() => {
        if (closeOnBackdrop && onClose) onClose();
      }}
    >
      <div
        data-testid={testId}
        onClick={e => e.stopPropagation()}
        className={`w-full ${maxWidthClass} sc-modal overflow-hidden animate-sc-modal-in ${className}`}
      >
        {children}
      </div>
    </div>
  );
};
