/**
 * VLMS Vehicle Onboarding — Step 1: Category Selection
 * RouteServe design system: shadcn Card components, semantic color tokens, rounded-lg.
 * Clicking a card immediately advances to the sub-type step.
 */

import { ChevronRight, Sparkles } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { VEHICLE_CATEGORIES } from '@/lib/vlms/vehicleTaxonomy';
import { useVehicleOnboardState } from '@/hooks/useVehicleOnboardState';
import { useAiSettings } from '@/hooks/settings/useAiSettings';
import type { VehicleCategory } from '@/types/vlms-onboarding';

const SPECIALIZED_ID = 'cat-specialized';
const mainCategories = VEHICLE_CATEGORIES.filter((c) => c.id !== SPECIALIZED_ID);
const specializedCategories = VEHICLE_CATEGORIES.filter((c) => c.id === SPECIALIZED_ID);

// ─── Category Card ────────────────────────────────────────────────────────────

interface CategoryCardProps {
  category: VehicleCategory;
  onClick: () => void;
}

function CategoryCard({ category, onClick }: CategoryCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-lg"
    >
      <Card
        className={cn(
          'relative overflow-hidden transition-all duration-150',
          'hover:shadow-md hover:border-border/80',
          'cursor-pointer',
        )}
      >
        <CardContent className="flex items-center justify-between gap-4 p-5 min-h-[100px]">
          {/* Text */}
          <div className="flex flex-col gap-1 z-10">
            <span className="text-base font-semibold text-foreground leading-snug">
              {category.name}
            </span>
            <span className="flex items-center gap-0.5 text-sm text-muted-foreground group-hover:text-foreground transition-colors">
              Choose type
              <ChevronRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
            </span>
          </div>

          {/* Silhouette */}
          {category.icon_name && (
            <div className="shrink-0 h-[72px] w-[120px] relative">
              <img
                src={category.icon_name}
                alt={category.name}
                className="absolute bottom-0 right-0 h-full w-full object-contain object-right-bottom opacity-80 group-hover:opacity-100 transition-opacity drop-shadow-sm"
                draggable={false}
              />
            </div>
          )}
        </CardContent>
      </Card>
    </button>
  );
}

// ─── Co-Pilot Card ────────────────────────────────────────────────────────────

/**
 * Deliberately not a member of VEHICLE_CATEGORIES — that array backs the taxonomy
 * lookups, and a synthetic entry would leak into classification. This is an action,
 * so it also reads differently: accent border, no silhouette.
 */
function CopilotCard({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-lg"
    >
      <Card
        className={cn(
          'relative overflow-hidden transition-all duration-150 cursor-pointer',
          'border-primary/40 bg-primary/[0.03]',
          'hover:shadow-md hover:border-primary/70 hover:bg-primary/[0.06]'
        )}
      >
        <CardContent className="flex items-center justify-between gap-4 p-5 min-h-[100px]">
          <div className="flex flex-col gap-1 z-10">
            <span className="text-base font-semibold text-foreground leading-snug flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              Co-Pilot
            </span>
            <span className="text-sm text-muted-foreground max-w-md">
              Snap or upload photos and let AI fill in the capacity, specs, interior
              and slot layout. You review and confirm before anything is saved.
            </span>
            <span className="flex items-center gap-0.5 text-sm font-medium text-primary group-hover:text-primary transition-colors mt-0.5">
              Start with photos
              <ChevronRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
            </span>
          </div>

          <div className="shrink-0 h-[72px] w-[72px] rounded-full bg-primary/10 flex items-center justify-center">
            <Sparkles className="h-7 w-7 text-primary" />
          </div>
        </CardContent>
      </Card>
    </button>
  );
}

// ─── Step ────────────────────────────────────────────────────────────────────

export function VehicleCategoryStep() {
  const setSelectedCategory = useVehicleOnboardState((s) => s.setSelectedCategory);
  const goToNextStep = useVehicleOnboardState((s) => s.goToNextStep);
  const startCopilot = useVehicleOnboardState((s) => s.startCopilot);
  const { isCopilotEnabled } = useAiSettings();

  const handleSelect = (category: VehicleCategory) => {
    setSelectedCategory(category);
    goToNextStep();
  };

  return (
    <div className="space-y-5">
      <div className="space-y-0.5">
        <p className="text-sm font-medium text-foreground">Select a vehicle category</p>
        <p className="text-sm text-muted-foreground">
          You'll choose the specific type on the next step.
        </p>
      </div>

      {/* Main categories — 2-column grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {mainCategories.map((cat) => (
          <CategoryCard key={cat.id} category={cat} onClick={() => handleSelect(cat)} />
        ))}
      </div>

      {/* Specialized section */}
      {specializedCategories.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider px-0.5">
            Specialized Vehicles
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {specializedCategories.map((cat) => (
              <CategoryCard key={cat.id} category={cat} onClick={() => handleSelect(cat)} />
            ))}
          </div>
        </div>
      )}

      {/* Co-Pilot — skip the taxonomy entirely and let AI classify from photos */}
      {isCopilotEnabled && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider px-0.5">
            Or let AI do it
          </p>
          <CopilotCard onClick={startCopilot} />
        </div>
      )}
    </div>
  );
}
