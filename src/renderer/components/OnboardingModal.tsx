// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useState } from 'react';
import { CheckCircle2, FolderPlus, Rocket } from 'lucide-react';
import { BUILTIN_AI_SITES, useI18n, type ShellStateSnapshot } from '@shared';
import { getShellApi } from '../shell-api';
import { BrandMark } from './BrandMark';

interface OnboardingModalProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
  onComplete: () => void;
}

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  state,
  onStateChange,
  onComplete,
}) => {
  const { t } = useI18n();
  const api = getShellApi();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedSiteId, setSelectedSiteId] = useState<string>('chatgpt');
  const [error, setError] = useState<string | null>(null);

  const handlePickFirstProject = async () => {
    setError(null);
    const res = await api.pickAndAddProject();
    onStateChange(res.state);
    if (!res.ok && res.error && res.error !== 'Canceled') {
      setError(res.error);
    } else if (res.ok) {
      setStep(2);
    }
  };

  const handleFinish = async () => {
    const site = BUILTIN_AI_SITES.find(s => s.id === selectedSiteId);
    if (site && !state.tabs.some(tab => tab.siteId === site.id)) {
      await api.createTab({ siteId: site.id, url: site.url, title: site.name });
    }
    const updated = await api.updatePreferences({ onboardingCompleted: true });
    onStateChange(updated);
    onComplete();
  };

  const handleSkip = async () => {
    const updated = await api.updatePreferences({ onboardingCompleted: true });
    onStateChange(updated);
    onComplete();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] backdrop-blur-md p-4">
      <div
        className="w-full max-w-lg sc-modal p-6 space-y-5"
        data-testid="onboarding-modal"
      >
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <BrandMark className="w-9 h-9 shrink-0 rounded-xl shadow-md" />
            <div>
              <h2 className="text-[15px] font-semibold text-sc-text tracking-tight">
                {t('studio.onboarding.title')}
              </h2>
              <p className="text-[11.5px] text-sc-muted">Step {step} of 3 · Zero-Terminal Setup</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleSkip()}
            className="px-2.5 py-1 rounded-lg sc-btn-ghost text-xs"
          >
            {t('studio.onboarding.skip')}
          </button>
        </div>

        {/* 3-step sleek progress track */}
        <div className="grid grid-cols-3 gap-1.5">
          {[1, 2, 3].map(idx => (
            <div
              key={idx}
              className={`h-1 rounded-full transition-colors duration-200 ${
                idx <= step ? 'bg-[var(--accent)]' : 'bg-sc-active'
              }`}
            />
          ))}
        </div>

        {/* Step 1: Project directory */}
        {step === 1 && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <h3 className="text-[13.5px] font-semibold text-sc-text">{t('studio.onboarding.step1')}</h3>
              <p className="text-xs text-sc-secondary leading-relaxed">
                Grant your embedded local WebCodex Runner explicit access to one project folder. Root
                and sensitive credential folders are automatically blocked for your safety.
              </p>
            </div>
            {error && (
              <div className="p-2.5 rounded-[10px] bg-sc-rose-soft border border-sc-rose-border text-sc-rose text-xs">
                {error}
              </div>
            )}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handlePickFirstProject()}
                className="flex items-center gap-2 px-4 py-2 rounded-[10px] sc-btn-primary text-xs font-semibold"
              >
                <FolderPlus className="w-4 h-4" />
                <span>{t('studio.workspace.addProject')}</span>
              </button>
              <button
                type="button"
                onClick={() => setStep(2)}
                className="px-3.5 py-2 rounded-[10px] sc-btn-secondary text-xs text-sc-secondary hover:text-sc-text"
              >
                Continue Without Folder
              </button>
            </div>
          </div>
        )}

        {/* Step 2: Pick AI platform */}
        {step === 2 && (
          <div className="space-y-4">
            <h3 className="text-[13.5px] font-semibold text-sc-text">{t('studio.onboarding.step2')}</h3>
            <div className="grid grid-cols-3 gap-2">
              {BUILTIN_AI_SITES.filter(site => site.category === 'primary').map(site => {
                const selected = selectedSiteId === site.id;
                return (
                  <button
                    key={site.id}
                    type="button"
                    onClick={() => setSelectedSiteId(site.id)}
                    className={`p-2.5 rounded-[10px] border text-left text-xs transition-all ${
                      selected
                        ? 'bg-sc-accent-soft border-sc-accent-border text-sc-text shadow-sc-pill'
                        : 'sc-card text-sc-secondary hover:bg-sc-card-hover hover:text-sc-text'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-medium">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-white/15"
                        style={{ backgroundColor: site.badgeColor }}
                      />
                      <span className="truncate">{site.name}</span>
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="px-3.5 py-1.5 rounded-[9px] sc-btn-secondary text-xs"
              >
                {t('common.back')}
              </button>
              <button
                type="button"
                onClick={() => setStep(3)}
                className="px-4 py-1.5 rounded-[9px] sc-btn-primary text-xs font-semibold"
              >
                Next
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Ready */}
        {step === 3 && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sc-emerald">
              <CheckCircle2 className="w-5 h-5" />
              <h3 className="text-[13.5px] font-semibold">{t('studio.onboarding.step3')}</h3>
            </div>
            <div className="sc-card p-3.5 space-y-2 text-xs text-sc-secondary">
              <div className="flex items-center justify-between">
                <span>WebCodex Server &amp; Runner</span>
                <span className="font-mono text-sc-text">{state.runtime.state}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>Bundled RTK Compression</span>
                <span className="font-mono text-sc-emerald">
                  {state.runtime.rtkAvailable ? state.runtime.rtkVersion || 'Ready' : 'Pending'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Authorized Projects</span>
                <span className="font-mono text-sc-text">{state.config.projects.length}</span>
              </div>
            </div>
            <p className="text-[11.5px] text-sc-muted leading-relaxed">
              Click &ldquo;{t('studio.workspace.insertCompact')}&rdquo; in the right sidebar inside any AI chat to activate local tools.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void handleFinish()}
                className="flex items-center gap-1.5 px-4 py-2 rounded-[10px] sc-btn-primary text-xs font-semibold"
              >
                <Rocket className="w-4 h-4" />
                <span>{t('studio.onboarding.finish')}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
