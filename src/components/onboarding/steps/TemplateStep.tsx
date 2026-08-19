import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Combine,
  Store,
  Network,
  Handshake,
  Recycle,
  Loader2,
  ArrowRight,
  Check,
  type LucideIcon,
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import {
  OPERATING_TEMPLATES,
  type OperatingTemplateId,
} from '@/domain/templates/registry';
import type { useOnboardingWizard } from '@/hooks/onboarding/useOnboardingWizard';

interface TemplateStepProps {
  wizard: ReturnType<typeof useOnboardingWizard>;
}

/** Registry stores icon names so the domain layer stays framework-free. */
const ICONS: Record<string, LucideIcon> = {
  Combine,
  Store,
  Network,
  Handshake,
  Recycle,
};

export default function TemplateStep({ wizard }: TemplateStepProps) {
  const { state, updateField, saveStepProgress, goNext } = wizard;
  const [isSubmitting, setIsSubmitting] = useState(false);

  const selected = state.operatingTemplate;

  const handleSelect = (id: OperatingTemplateId, implemented: boolean) => {
    if (!implemented) return;
    updateField('operatingTemplate', id);
  };

  const handleContinue = async () => {
    if (!selected || !state.workspaceId) return;
    setIsSubmitting(true);
    try {
      const { error } = await supabase
        .from('workspaces')
        .update({ operating_template: selected })
        .eq('id', state.workspaceId);

      if (error) throw error;

      await saveStepProgress('team');
      goNext();
    } catch (error) {
      toast.error('Failed to save operating model', {
        description: error instanceof Error ? error.message : 'An error occurred',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-violet-400 to-purple-500 flex items-center justify-center mb-4">
          <Combine className="w-6 h-6 text-white" />
        </div>
        <h1 className="text-3xl font-semibold text-white">Choose Your Operating Model</h1>
        <p className="text-zinc-400">
          This sets the operational foundation of your workspace &mdash; how demand is
          planned, how deliveries are grouped, and which metrics lead your dashboard.
          You can change it later, but it shapes how RouteServe works day to day.
        </p>
      </div>

      <div className="grid gap-4">
        {OPERATING_TEMPLATES.map((template) => {
          const Icon = ICONS[template.iconName] ?? Combine;
          const isSelected = selected === template.id;
          const isAvailable = template.implemented;

          return (
            <button
              key={template.id}
              type="button"
              onClick={() => handleSelect(template.id, isAvailable)}
              disabled={!isAvailable}
              aria-pressed={isSelected}
              className={cn(
                'w-full text-left rounded-xl border p-5 transition-all',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500',
                isSelected
                  ? 'border-violet-500 bg-violet-500/10'
                  : 'border-zinc-800 bg-zinc-900/50',
                isAvailable
                  ? 'hover:border-zinc-700 cursor-pointer'
                  : 'opacity-50 cursor-not-allowed',
              )}
            >
              <div className="flex items-start gap-4">
                <div
                  className={cn(
                    'w-10 h-10 rounded-lg flex items-center justify-center shrink-0',
                    isSelected ? 'bg-violet-500' : 'bg-zinc-800',
                  )}
                >
                  <Icon className="w-5 h-5 text-white" />
                </div>

                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-medium text-white">{template.label}</h3>
                    {isSelected && <Check className="w-4 h-4 text-violet-400" />}
                    {!isAvailable && (
                      <Badge variant="outline" className="text-xs border-zinc-700 text-zinc-400">
                        Coming soon
                      </Badge>
                    )}
                  </div>

                  <p className="text-sm text-zinc-400">{template.tagline}</p>

                  {isSelected && (
                    <div className="pt-2 space-y-3">
                      <p className="text-sm text-zinc-300">{template.description}</p>

                      <ul className="space-y-1">
                        {template.characteristics.map((point) => (
                          <li key={point} className="text-sm text-zinc-400 flex gap-2">
                            <span className="text-violet-400 shrink-0">&bull;</span>
                            <span>{point}</span>
                          </li>
                        ))}
                      </ul>

                      <div className="pt-1">
                        <p className="text-xs uppercase tracking-wide text-zinc-500 mb-1.5">
                          Headline metrics
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {template.headlineKpis.map((kpi) => (
                            <Badge
                              key={kpi.key}
                              variant="outline"
                              className="border-violet-500/40 text-violet-300"
                              title={kpi.rationale}
                            >
                              {kpi.label}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex justify-end">
        <Button
          onClick={handleContinue}
          disabled={!selected || isSubmitting}
          className="bg-violet-600 hover:bg-violet-700"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              Saving...
            </>
          ) : (
            <>
              Continue
              <ArrowRight className="w-4 h-4 ml-2" />
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
