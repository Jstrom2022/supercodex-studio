// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useState } from 'react';
import { Check, CheckCircle2, FolderPlus, Rocket } from 'lucide-react';
import { BUILTIN_AI_SITES, useI18n, type ShellStateSnapshot } from '@shared';
import { getShellApi } from '../shell-api';
import { BrandMark } from './BrandMark';
import { ModalShell } from './ui';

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
    <ModalShell
      closeOnBackdrop={false}
      closeOnEscape={false}
      maxWidthClass="max-w-[520px]"
      className="p-6 space-y-6"
      testId="onboarding-modal"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <BrandMark className="w-10 h-10 shrink-0 rounded-[10px]" />
          <div>
            <h2 className="text-[15px] font-semibold text-sc-text tracking-[-0.015em]">
              {t('studio.onboarding.title')}
            </h2>
            <p className="text-[11.5px] text-sc-muted mt-0.5">
              {t('studio.onboarding.subtitle', { step })}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleSkip()}
          className="px-2.5 py-1 rounded-[7px] sc-btn-ghost text-[11.5px]"
        >
          {t('studio.onboarding.skip')}
        </button>
      </div>

      {/* Sleek 3-segment progress rail */}
      <div className="grid grid-cols-3 gap-1.5">
        {[1, 2, 3].map(idx => (
          <div
            key={idx}
            className={`h-[3px] rounded-full transition-colors duration-200 ${
              idx <= step ? 'bg-sc-text' : 'bg-sc-active'
            }`}
          />
        ))}
      </div>

      {/* Step 1: Project directory */}
      {step === 1 && (
        <div className="space-y-5">
          <div className="space-y-1.5">
            <h3 className="text-[13.5px] font-semibold text-sc-text">{t('studio.onboarding.step1')}</h3>
            <p className="text-[12px] text-sc-secondary leading-relaxed">
              {t('studio.onboarding.step1Desc')}
            </p>
          </div>
          {error && (
            <div className="px-3 py-2 rounded-[8px] bg-sc-rose-soft border border-sc-rose-border text-sc-rose text-[12px]">
              {error}
            </div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handlePickFirstProject()}
              className="h-[34px] flex items-center gap-2 px-4 rounded-[9px] sc-btn-primary text-[12px] font-semibold"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>{t('studio.workspace.addProject')}</span>
            </button>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="h-[34px] px-3.5 rounded-[9px] sc-btn-secondary text-[12px] text-sc-secondary hover:text-sc-text"
            >
              {t('studio.onboarding.continueWithoutFolder')}
            </button>
          </div>
        </div>
      )}

      {/* Step 2: Pick AI platform */}
      {step === 2 && (
        <div className="space-y-5">
          <div className="space-y-1">
            <h3 className="text-[13.5px] font-semibold text-sc-text">{t('studio.onboarding.step2')}</h3>
            <p className="text-[12px] text-sc-secondary">{t('studio.onboarding.step2Desc')}</p>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {BUILTIN_AI_SITES.filter(site => site.category === 'primary').map(site => {
              const selected = selectedSiteId === site.id;
              return (
                <button
                  key={site.id}
                  type="button"
                  onClick={() => setSelectedSiteId(site.id)}
                  className={`flex items-center justify-between gap-2 p-2.5 rounded-[9px] border text-left text-[12px] transition-all ${
                    selected
                      ? 'bg-sc-active border-[var(--accent)] text-sc-text font-medium'
                      : 'sc-card text-sc-secondary hover:bg-sc-card-hover hover:text-sc-text'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: site.badgeColor }}
                    />
                    <span className="truncate">{site.name}</span>
                  </div>
                  {selected && <Check className="w-3.5 h-3.5 text-sc-accent-text shrink-0" />}
                </button>
              );
            })}
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="h-[32px] px-3.5 rounded-[8px] sc-btn-secondary text-[12px]"
            >
              {t('common.back')}
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="h-[32px] px-4 rounded-[8px] sc-btn-primary text-[12px] font-semibold"
            >
              {t('studio.onboarding.next')}
            </button>
          </div>
        </div>
      )}

      {/* Step 3: Ready */}
      {step === 3 && (
        <div className="space-y-5">
          <div className="flex items-center gap-2 text-sc-emerald">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <h3 className="text-[13.5px] font-semibold">{t('studio.onboarding.step3')}</h3>
          </div>

          <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)] text-[12px]">
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-sc-secondary">{t('studio.onboarding.summaryRuntime')}</span>
              <span className="font-mono text-sc-text">{state.runtime.state}</span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-sc-secondary">{t('studio.onboarding.summaryRtk')}</span>
              <span className="font-mono text-sc-emerald">
                {state.runtime.rtkAvailable ? state.runtime.rtkVersion || 'Ready' : 'Pending'}
              </span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-sc-secondary">{t('studio.onboarding.summaryProjects')}</span>
              <span className="font-mono text-sc-text tabular-nums">
                {state.config.projects.length}
              </span>
            </div>
          </div>

          <p className="text-[11.5px] text-sc-muted leading-relaxed">
            {t('studio.onboarding.step3Hint', { action: t('studio.workspace.insertCompact') })}
          </p>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleFinish()}
              className="h-[34px] flex items-center gap-1.5 px-4 rounded-[9px] sc-btn-primary text-[12px] font-semibold"
            >
              <Rocket className="w-3.5 h-3.5" />
              <span>{t('studio.onboarding.finish')}</span>
            </button>
          </div>
        </div>
      )}
    </ModalShell>
  );
};
