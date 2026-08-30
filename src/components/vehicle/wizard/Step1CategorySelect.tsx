import { useVehicleWizard } from '@/hooks/useVehicleWizard';
import { useVehicleCategories } from '@/hooks/useVehicleCategories';
import { CategoryCard } from '../CategoryCard';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { VehicleCategory } from '@/types/vlms-onboarding';

export function Step1CategorySelect() {
  const { draft, updateDraft, setStep, canProceed } = useVehicleWizard();
  const { data: categories, isLoading } = useVehicleCategories();

  const handleCategorySelect = (category: VehicleCategory) => {
    // The category row exposes `default_tier_config` with entries shaped
    // { tier_name, tier_order, weight_pct, volume_pct }, whereas the wizard draft
    // stores { name, ratio, capacity_kg } — hence the mapping below. There is no
    // capacity column on the category, so capacity stays 0 here and step 2
    // collects it; the ratios are what carry over.
    const tierConfig = category.default_tier_config ?? [];
    const capacity = 0;

    updateDraft({
      category_id: category.id,
      capacity,
      max_weight: capacity,
      tiers: tierConfig.map((t) => ({
        name: t.tier_name,
        ratio: t.weight_pct ?? 0,
        capacity_kg: (capacity * (t.weight_pct ?? 0)) / 100,
      })),
    });
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className="h-40" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <Label className="text-base">Select Vehicle Category</Label>
        <p className="text-sm text-muted-foreground mb-4">
          Choose the type of vehicle you're adding to the fleet
        </p>
        <div className="grid grid-cols-3 gap-4">
          {categories?.map((cat) => (
            <CategoryCard
              key={cat.id}
              category={cat}
              selected={draft.category_id === cat.id}
              onClick={() => handleCategorySelect(cat)}
            />
          ))}
        </div>
      </div>
      
      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label>Subcategory / Body Type</Label>
          <Select 
            value={draft.subcategory} 
            onValueChange={(v) => updateDraft({ subcategory: v })}
          >
            <SelectTrigger>
              <SelectValue placeholder="Select body type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Flatbed">Flatbed</SelectItem>
              <SelectItem value="Box">Box / Enclosed</SelectItem>
              <SelectItem value="Refrigerated">Refrigerated</SelectItem>
              <SelectItem value="Tanker">Tanker</SelectItem>
              <SelectItem value="Standard">Standard</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Fuel Type</Label>
          <Select 
            value={draft.fuel_type} 
            onValueChange={(v: any) => updateDraft({ fuel_type: v })}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="diesel">Diesel</SelectItem>
              <SelectItem value="petrol">Petrol</SelectItem>
              <SelectItem value="electric">Electric</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label htmlFor="model">Model</Label>
          <Input id="model" 
            value={draft.model} 
            onChange={(e) => updateDraft({ model: e.target.value })}
            placeholder="e.g., Toyota HUAC, Isuzu NPR"
          />
        </div>
        <div>
          <Label htmlFor="plate-number">Plate Number</Label>
          <Input id="plate-number" 
            value={draft.plate_number} 
            onChange={(e) => updateDraft({ plate_number: e.target.value })}
            placeholder="e.g., ABC-1234"
          />
        </div>
      </div>

      <div className="flex justify-end">
        <Button 
          onClick={() => setStep(2)} 
          disabled={!canProceed(1)}
        >
          Next: Configure Capacity
        </Button>
      </div>
    </div>
  );
}
