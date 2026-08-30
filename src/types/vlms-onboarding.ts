/**
 * VLMS Vehicle Onboarding - Type Definitions
 * Types for vehicle taxonomy, onboarding wizard, and capacity configuration
 */

// =====================================================
// DATABASE TYPES (from Supabase schema)
// =====================================================

export type CategorySource = 'eu' | 'biko';

export interface VehicleCategory {
  id: string;
  code: string;
  name: string;
  display_name: string;
  source: CategorySource;
  default_tier_config: TierConfig[];
  description?: string;
  icon_name?: string;
  created_at: string;
  updated_at: string;
}

export interface VehicleType {
  id: string;
  category_id: string | null;
  code: string | null;
  name: string;
  description?: string;
  default_capacity_kg?: number;
  default_capacity_m3?: number;
  default_tier_config: TierConfig[];
  icon_name?: string;
  created_by?: string;
  created_at: string;
  updated_at: string;
}

export interface VehicleTypeWithCategory extends VehicleType {
  category?: VehicleCategory;
}

export interface VehicleTier {
  id: string;
  vehicle_id: string;
  tier_name: string;
  tier_order: number;
  max_weight_kg?: number;
  max_volume_m3?: number;
  description?: string;
  created_at: string;
  updated_at: string;
}

// =====================================================
// TIER CONFIGURATION TYPES
// =====================================================

export interface TierConfig {
  tier_name: string;
  tier_order: number;
  max_weight_kg?: number;
  max_volume_m3?: number;
  weight_pct?: number; // Percentage of total capacity (for defaults)
  volume_pct?: number; // Percentage of total volume (for defaults)
  slot_count?: number; // Number of cargo slots (1-12)
}

export interface TierValidationResult {
  is_valid: boolean;
  total_weight_kg: number;
  validation_message: string;
}

// =====================================================
// CAPACITY CONFIGURATION TYPES
// =====================================================

export interface DimensionalConfig {
  length_cm: number;
  width_cm: number;
  height_cm: number;
  calculated_volume_m3: number;
}

export interface CapacityConfig {
  capacity_kg?: number;
  capacity_m3?: number;
  /** Overall vehicle body dimensions */
  vehicle_dimensions?: DimensionalConfig;
  /** Cargo hold / usable cargo area dimensions */
  dimensions?: DimensionalConfig;
  /** Interior cabin dimensions (persisted to vehicles.interior_*_cm) */
  interior_dimensions?: DimensionalConfig;
  tiered_config: TierConfig[];
  use_dimensions: boolean; // Toggle between manual capacity vs. calculated from dimensions
}

// =====================================================
// ONBOARDING WIZARD TYPES
// =====================================================

export type OnboardingStep =
  | 'category'
  | 'copilot'
  | 'type'
  | 'capacity'
  | 'registration'
  | 'review';

/** Which path through the wizard the user took. */
export type OnboardingFlow = 'manual' | 'copilot';

export interface OnboardingStepConfig {
  id: OnboardingStep;
  title: string;
  description: string;
  icon: string; // Lucide icon name
}

// =====================================================
// CO-PILOT (AI-assisted onboarding) TYPES
// =====================================================

export type CopilotStatus = 'idle' | 'analyzing' | 'ready' | 'error';

/** Per-field self-reported model confidence, 0–1. Keys are top-level field names. */
export type CopilotFieldConfidence = Record<string, number>;

/**
 * Shape returned by the `vehicle-copilot-analyze` edge function.
 * Mirrored by the JSON schema the model is constrained to — keep the two in sync.
 */
export interface CopilotAnalysis {
  /** Must match a VEHICLE_CATEGORIES[].code */
  category_code: string;
  /** Must match a SUBTYPES[].code, or null when the model could not narrow it down */
  type_code: string | null;
  capacity: Partial<CapacityConfig>;
  registration: Partial<VehicleRegistrationData>;
  confidence: CopilotFieldConfidence;
  /** What the model could not determine, in plain language, for the user to fill in */
  notes: string;
}

export interface OnboardingState {
  // Which path the user is on
  flow: OnboardingFlow;

  // Current step
  currentStep: OnboardingStep;

  // Step 1: Category selection
  selectedCategory: VehicleCategory | null;

  // Step 2: Type selection
  selectedType: VehicleType | null;
  customTypeName: string;

  // Step 3: Capacity configuration
  capacityConfig: CapacityConfig;

  // Step 4: Registration details
  registrationData: VehicleRegistrationData;

  // Co-Pilot
  copilotStatus: CopilotStatus;
  copilotAnalysis: CopilotAnalysis | null;
  copilotError: string | null;

  // Metadata
  isLoading: boolean;
  errors: Record<string, string>;
}

export interface VehicleRegistrationData {
  // Basic identification
  make: string;
  model: string;
  year: number;
  license_plate: string;
  vin?: string;
  color?: string;

  // Fleet assignment
  fleet_id?: string;
  vendor_id?: string;
  current_location_id?: string;

  // Acquisition
  acquisition_date: string;
  acquisition_type: 'purchase' | 'lease' | 'donation' | 'transfer';
  purchase_price?: number;
  vendor_name?: string;

  // Insurance & Registration
  insurance_provider?: string;
  insurance_policy_number?: string;
  insurance_expiry?: string;
  registration_expiry?: string;

  // Specs
  fuel_type?: 'gasoline' | 'diesel' | 'electric' | 'hybrid' | 'cng' | 'lpg';
  transmission?: 'automatic' | 'manual' | 'cvt' | 'dct';
  engine_capacity?: number;
  seating_capacity?: number;

  // Status
  status: 'available' | 'in_use' | 'maintenance' | 'out_of_service';
  current_mileage?: number;

  // Telemetry / Tracker Configuration
  telematics_provider?: string;
  telematics_id?: string;
  tracker_sim_number?: string;
  tracker_protocol?: 'gprs' | '3g' | '4g' | 'satellite' | 'bluetooth';
  tracker_capabilities?: ('gps' | 'fuel_level' | 'speed' | 'temperature' | 'door_sensor' | 'engine_status')[];

  // Metadata
  notes?: string;
  tags?: string[];
}

// =====================================================
// ONBOARDING FORM DATA (complete vehicle payload)
// =====================================================

export interface VehicleOnboardingFormData extends VehicleRegistrationData {
  // Taxonomy
  category_id: string;
  vehicle_type_id?: string; // Optional if custom type

  // Capacity
  capacity_kg?: number;
  capacity_m3?: number;
  // Overall vehicle body dimensions
  vehicle_length_cm?: number;
  vehicle_width_cm?: number;
  vehicle_height_cm?: number;
  // Cargo hold dimensions
  length_cm?: number;
  width_cm?: number;
  height_cm?: number;
  // Interior cabin dimensions
  interior_length_cm?: number;
  interior_width_cm?: number;
  interior_height_cm?: number;
  /**
   * Wrapped as `{ tiers: [...] }` — the shape `compute_total_slots()` and the
   * `vehicles_tiered_config_valid` CHECK expect, and the shape `slot-mapper.ts`
   * reads. A bare array passes the CHECK but yields total_slots = 0.
   */
  tiered_config: { tiers: TierConfig[] };
}

// =====================================================
// API PAYLOADS
// =====================================================

export interface CreateVehicleTypePayload {
  category_id: string;
  name: string;
  description?: string;
  default_capacity_kg?: number;
  default_capacity_m3?: number;
  default_tier_config?: TierConfig[];
}

export interface CreateVehiclePayload {
  // Taxonomy
  category_id: string;
  vehicle_type_id?: string;

  // Basic info
  make: string;
  model: string;
  year: number;
  license_plate: string;
  vin?: string;

  // Classification
  vehicle_type?: string; // Old field for backward compatibility
  fuel_type?: string;
  transmission?: string;

  // Capacity
  capacity_kg?: number;
  capacity_m3?: number;
  cargo_capacity?: number; // Old field for backward compatibility
  length_cm?: number;
  width_cm?: number;
  height_cm?: number;
  tiered_config?: TierConfig[];

  // Fleet assignment
  fleet_id?: string;
  vendor_id?: string;
  current_location_id?: string;

  // Acquisition
  acquisition_date: string;
  acquisition_type: string;
  purchase_price?: number;
  vendor_name?: string;

  // Insurance
  insurance_provider?: string;
  insurance_policy_number?: string;
  insurance_expiry?: string;
  registration_expiry?: string;

  // Specs
  engine_capacity?: number;
  color?: string;
  seating_capacity?: number;

  // Telemetry
  telematics_provider?: string;
  telematics_id?: string;
  tracker_sim_number?: string;
  tracker_protocol?: string;
  tracker_capabilities?: string[];

  // Status
  status: string;
  current_mileage?: number;

  // Metadata
  notes?: string;
  tags?: string[];
}

// =====================================================
// UI COMPONENT PROPS
// =====================================================

export interface CategorySelectorProps {
  selectedCategory: VehicleCategory | null;
  onSelectCategory: (category: VehicleCategory) => void;
  onNext: () => void;
}

export interface TypeSelectorProps {
  category: VehicleCategory;
  selectedType: VehicleType | null;
  customTypeName: string;
  onSelectType: (type: VehicleType) => void;
  onCustomTypeChange: (name: string) => void;
  onBack: () => void;
  onNext: () => void;
}

export interface CapacityConfiguratorProps {
  capacityConfig: CapacityConfig;
  vehicleType: VehicleType | null;
  onConfigChange: (config: CapacityConfig) => void;
  onBack: () => void;
  onNext: () => void;
}

export interface RegistrationFormProps {
  data: VehicleRegistrationData;
  onChange: (data: VehicleRegistrationData) => void;
  onBack: () => void;
  onNext: () => void;
}

export interface OnboardingSummaryProps {
  category: VehicleCategory;
  vehicleType: VehicleType | null;
  customTypeName: string;
  capacityConfig: CapacityConfig;
  registrationData: VehicleRegistrationData;
  onBack: () => void;
  onSubmit: () => void;
  isSubmitting: boolean;
}

// =====================================================
// HELPER TYPE GUARDS
// =====================================================

export function isEUCategory(category: VehicleCategory): boolean {
  return category.source === 'eu';
}

export function isRouteServeCategory(category: VehicleCategory): boolean {
  return category.source === 'biko';
}

export function hasTiers(config: TierConfig[]): boolean {
  return Array.isArray(config) && config.length > 0;
}

export function hasMultipleTiers(config: TierConfig[]): boolean {
  return Array.isArray(config) && config.length > 1;
}

// =====================================================
// CONSTANTS
// =====================================================

export const ONBOARDING_STEPS: OnboardingStepConfig[] = [
  {
    id: 'category',
    title: 'Select Vehicle Category',
    description: 'Choose the vehicle classification (EU or RouteServe)',
    icon: 'LayoutGrid',
  },
  {
    id: 'type',
    title: 'Select Vehicle Type',
    description: 'Choose a specific vehicle model or create custom',
    icon: 'Truck',
  },
  {
    id: 'capacity',
    title: 'Configure Capacity',
    description: 'Set cargo dimensions and tier configuration',
    icon: 'Package',
  },
  {
    id: 'registration',
    title: 'Registration Details',
    description: 'Enter vehicle identification and insurance info',
    icon: 'FileText',
  },
  {
    id: 'review',
    title: 'Review & Submit',
    description: 'Review all details before creating the vehicle',
    icon: 'CheckCircle',
  },
];

/**
 * The Co-Pilot path collapses category + type + config into "snap, then review",
 * so it gets its own progress strip rather than reusing the manual 5.
 */
export const COPILOT_STEPS: OnboardingStepConfig[] = [
  {
    id: 'copilot',
    title: 'Snap Vehicle',
    description: 'Take or upload photos and let AI build the configuration',
    icon: 'Camera',
  },
  {
    id: 'type',
    title: 'Review AI Draft',
    description: 'Check and edit what the AI filled in',
    icon: 'Sparkles',
  },
  {
    id: 'review',
    title: 'Review & Submit',
    description: 'Review all details before creating the vehicle',
    icon: 'CheckCircle',
  },
];

export function stepsForFlow(flow: OnboardingFlow): OnboardingStepConfig[] {
  return flow === 'copilot' ? COPILOT_STEPS : ONBOARDING_STEPS;
}

export const DEFAULT_TIER_CONFIG: TierConfig[] = [
  { tier_name: 'Lower', tier_order: 1, weight_pct: 30, volume_pct: 30 },
  { tier_name: 'Middle', tier_order: 2, weight_pct: 40, volume_pct: 40 },
  { tier_name: 'Upper', tier_order: 3, weight_pct: 30, volume_pct: 30 },
];
