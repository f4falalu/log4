/**
 * Per-type vehicle marker icons for MapLibre symbol layers.
 *
 * MapLibre can only render an `icon-image` that has been registered on the map
 * instance with `addImage`. Our basemap styles ship no vehicle sprites, and the
 * silhouette assets under /assets/vehicles/silhouettes are 3D product renders on
 * an opaque white background — fine for the onboarding carousel, unusable as a
 * 24px map marker. So the glyphs are drawn programmatically onto a canvas here.
 *
 * Design notes:
 *
 * - Glyphs are drawn in WHITE with dark detailing, because they sit on top of a
 *   colour-filled circle layer (violet when active, gray when idle). The state
 *   colour comes from the disc, not the glyph — an earlier blue-on-violet glyph
 *   was effectively invisible.
 * - One image per vehicle class, not per class × state. Active/idle is conveyed
 *   by the disc colour and `icon-opacity`, which halves the images to register.
 * - Every glyph faces right and is drawn into a 48×48 box registered at
 *   pixelRatio 2, i.e. 24 CSS px, with content spanning roughly y=10..39.
 *
 * If an unknown `iconKey` reaches the style, MapLibre fires `styleimagemissing`
 * and LiveMapKernel substitutes a 1×1 transparent pixel — a silently invisible
 * marker. `vehicleIconImageExpression()` therefore resolves through an explicit
 * `match` over the known keys so an unknown value degrades to a real icon.
 */

import type maplibregl from 'maplibre-gl';
import type { ExpressionSpecification } from 'maplibre-gl';

/** Vehicle classes we draw a distinct glyph for. */
export const VEHICLE_ICON_KEYS = [
  'motorcycle',
  'tricycle',
  'car',
  'minivan',
  'bus',
  'van',
  'pickup',
  'box-truck',
  'semi',
  'tanker',
  'tipper',
  'reefer',
] as const;

export type VehicleIconKey = (typeof VEHICLE_ICON_KEYS)[number];

/** Used when a vehicle's type is missing or unrecognised. */
export const DEFAULT_VEHICLE_ICON_KEY: VehicleIconKey = 'van';

/** Namespaced so we never collide with a basemap sprite name. */
const IMAGE_PREFIX = 'rs-vehicle-';

export function vehicleIconImageName(key: VehicleIconKey): string {
  return `${IMAGE_PREFIX}${key}`;
}

// ---------------------------------------------------------------------------
// Type -> icon classification
// ---------------------------------------------------------------------------

/**
 * Vehicle `type` on the record is free-form: it may hold a taxonomy subtype code
 * (BOX_TRUCK), a category code (HEAVY_TRUCK), an EU class (N2), or whatever a
 * user typed by hand. Keys here are lowercased and matched exact-first, then by
 * substring, mirroring the resolution order in `getVehicleSilhouette`.
 */
const TYPE_TO_ICON: Record<string, VehicleIconKey> = {
  // EU category codes
  l1: 'motorcycle',
  l2: 'tricycle',
  m1: 'car',
  m2: 'minivan',
  n1: 'pickup',
  n2: 'box-truck',
  n3: 'semi',

  // Taxonomy category codes
  light_mobility: 'motorcycle',
  passenger: 'car',
  lcv: 'van',
  heavy_truck: 'semi',
  specialized: 'reefer',

  // Taxonomy subtype codes
  motorcycle: 'motorcycle',
  scooter: 'motorcycle',
  moped: 'motorcycle',
  three_wheeler: 'tricycle',
  cargo_tricycle: 'tricycle',
  sedan: 'car',
  suv: 'car',
  hatchback: 'car',
  wagon: 'car',
  minivan_mpv: 'minivan',
  panel_van: 'van',
  minibus: 'bus',
  pickup_truck: 'pickup',
  light_box_truck: 'box-truck',
  refrigerated_van: 'reefer',
  box_truck: 'box-truck',
  flatbed_truck: 'pickup',
  semi_trailer: 'semi',
  tipper_truck: 'tipper',
  tanker_truck: 'tanker',
  refrigerated_truck: 'reefer',
  ambulance: 'van',
  mobile_clinic: 'bus',
  cold_chain: 'reefer',
  utility_vehicle: 'pickup',
  armored_vehicle: 'van',

  // Legacy / hand-entered type names
  bike: 'motorcycle',
  motorbike: 'motorcycle',
  biko_moped: 'motorcycle',
  tricycle: 'tricycle',
  keke: 'tricycle',
  rickshaw: 'tricycle',
  biko_keke: 'tricycle',
  car: 'car',
  van: 'van',
  minivan: 'minivan',
  biko_minivan: 'minivan',
  bus: 'bus',
  coach: 'bus',
  pickup: 'pickup',
  light_truck: 'pickup',
  small_truck: 'pickup',
  truck: 'box-truck',
  medium_truck: 'box-truck',
  delivery_truck: 'box-truck',
  large_truck: 'semi',
  lorry: 'semi',
  trailer: 'semi',
  articulated: 'semi',
  tanker: 'tanker',
  tipper: 'tipper',
  dumper: 'tipper',
  refrigerated: 'reefer',
  reefer: 'reefer',
  biko_coldchain: 'reefer',
};

/** Model/make names that are strong enough signals on their own. */
const MODEL_TO_ICON: Record<string, VehicleIconKey> = {
  hilux: 'pickup',
  ranger: 'pickup',
  l200: 'pickup',
  navara: 'pickup',
  hiace: 'van',
  quantum: 'van',
  sprinter: 'van',
  transit: 'van',
  canter: 'box-truck',
  dyna: 'box-truck',
  corolla: 'car',
  camry: 'car',
  crv: 'car',
  'cr-v': 'car',
  patrol: 'car',
};

function lookup(table: Record<string, VehicleIconKey>, value: string): VehicleIconKey | undefined {
  if (!value) return undefined;
  if (table[value]) return table[value];
  // Substring both ways, longest key first so `box_truck` wins over `truck`.
  const keys = Object.keys(table).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (value.includes(key) || key.includes(value)) return table[key];
  }
  return undefined;
}

/**
 * Resolve the icon a vehicle should render with. Never throws and always returns
 * a key that has a registered image.
 */
export function resolveVehicleIconKey(
  vehicleType?: string | null,
  make?: string | null,
  model?: string | null
): VehicleIconKey {
  const type = vehicleType?.trim().toLowerCase().replace(/[\s-]+/g, '_') ?? '';
  const modelLower = model?.trim().toLowerCase() ?? '';
  const makeLower = make?.trim().toLowerCase() ?? '';

  return (
    lookup(TYPE_TO_ICON, type) ??
    // Legacy rows often put a model name in `type` ("Hilux", "Hiace"), so the
    // model table has to be tried against the type string too.
    lookup(MODEL_TO_ICON, type) ??
    lookup(MODEL_TO_ICON, modelLower) ??
    lookup(TYPE_TO_ICON, modelLower) ??
    lookup(MODEL_TO_ICON, makeLower) ??
    DEFAULT_VEHICLE_ICON_KEY
  );
}

// ---------------------------------------------------------------------------
// Glyph drawing
// ---------------------------------------------------------------------------

const SIZE = 48;
const TAU = Math.PI * 2;

const BODY = '#ffffff';
/** Secondary body panel — reads as a separate volume against BODY. */
const PANEL = '#bfdbfe';
const GLASS = '#475569';
const TYRE = '#0f172a';
const HUB = '#cbd5e1';

type Ctx = CanvasRenderingContext2D;

function wheel(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.fillStyle = TYRE;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.fillStyle = HUB;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1.2, r * 0.4), 0, TAU);
  ctx.fill();
}

function box(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function poly(ctx: Ctx, points: [number, number][], fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
  ctx.closePath();
  ctx.fill();
}

const DRAWERS: Record<VehicleIconKey, (ctx: Ctx) => void> = {
  motorcycle(ctx) {
    ctx.strokeStyle = BODY;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(12, 33);
    ctx.lineTo(21, 24);
    ctx.lineTo(31, 24);
    ctx.lineTo(36, 33);
    ctx.stroke();
    // Handlebar
    ctx.beginPath();
    ctx.moveTo(32, 22);
    ctx.lineTo(38, 18);
    ctx.stroke();
    box(ctx, 15, 19, 13, 5, 2.5, BODY); // seat + tank
    wheel(ctx, 12, 33, 6);
    wheel(ctx, 36, 33, 6);
  },

  tricycle(ctx) {
    // Keke silhouette: canopy roof floating over an open-sided body on pillars.
    // The gap between roof and body is what stops this reading as a small van.
    box(ctx, 7, 12, 25, 5, 2.5, BODY); // canopy roof
    box(ctx, 8, 16, 3, 7, 1, BODY); // rear pillar
    box(ctx, 28, 16, 3, 7, 1, BODY); // centre pillar
    box(ctx, 8, 22, 23, 10, 3, BODY); // body tub
    box(ctx, 12, 24, 14, 5, 1.5, GLASS); // seat well
    ctx.strokeStyle = PANEL;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(32, 23); // front fork down to the single front wheel
    ctx.lineTo(38, 32);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(33, 21); // handlebar
    ctx.lineTo(39, 18);
    ctx.stroke();
    wheel(ctx, 15, 33, 6);
    wheel(ctx, 38, 33, 4);
  },

  car(ctx) {
    poly(ctx, [[14, 24], [19, 13], [31, 13], [38, 24]], BODY); // cabin
    poly(ctx, [[18, 23], [22, 16], [30, 16], [34, 23]], GLASS); // windows
    box(ctx, 4, 22, 40, 10, 4, BODY); // lower body
    wheel(ctx, 14, 32, 5.5);
    wheel(ctx, 34, 32, 5.5);
  },

  minivan(ctx) {
    box(ctx, 5, 14, 32, 18, 5, BODY); // main volume
    poly(ctx, [[37, 20], [44, 26], [44, 32], [37, 32]], PANEL); // sloped nose
    box(ctx, 9, 17, 10, 8, 2, GLASS);
    box(ctx, 21, 17, 10, 8, 2, GLASS);
    wheel(ctx, 14, 33, 5.5);
    wheel(ctx, 35, 33, 5.5);
  },

  bus(ctx) {
    box(ctx, 3, 12, 42, 20, 4, BODY);
    for (let i = 0; i < 4; i++) box(ctx, 6 + i * 9.5, 15, 7.5, 8, 1.5, GLASS);
    wheel(ctx, 12, 33, 5.5);
    wheel(ctx, 36, 33, 5.5);
  },

  van(ctx) {
    box(ctx, 3, 13, 30, 19, 3, BODY); // cargo box
    poly(ctx, [[33, 18], [44, 25], [44, 32], [33, 32]], PANEL); // sloped cab
    poly(ctx, [[34, 20], [41, 25], [34, 25]], GLASS); // windscreen
    wheel(ctx, 12, 33, 5.5);
    wheel(ctx, 36, 33, 5.5);
  },

  pickup(ctx) {
    box(ctx, 4, 21, 22, 11, 2, BODY); // open bed
    box(ctx, 26, 14, 17, 18, 3, BODY); // cab
    box(ctx, 29, 17, 12, 8, 2, GLASS);
    wheel(ctx, 12, 33, 5.5);
    wheel(ctx, 35, 33, 5.5);
  },

  'box-truck'(ctx) {
    box(ctx, 3, 11, 26, 21, 3, BODY); // cargo box
    box(ctx, 29, 17, 15, 15, 3, PANEL); // cab
    box(ctx, 31, 19, 11, 7, 2, GLASS);
    wheel(ctx, 11, 33, 5.5);
    wheel(ctx, 35, 33, 5.5);
  },

  semi(ctx) {
    box(ctx, 2, 11, 27, 18, 2, BODY); // trailer
    box(ctx, 29, 15, 15, 14, 3, PANEL); // tractor
    box(ctx, 31, 17, 11, 6, 2, GLASS);
    box(ctx, 4, 29, 40, 2, 1, PANEL); // chassis rail
    wheel(ctx, 8, 34, 4.5);
    wheel(ctx, 17, 34, 4.5);
    wheel(ctx, 36, 34, 4.5);
  },

  tanker(ctx) {
    box(ctx, 2, 14, 28, 16, 8, BODY); // cylindrical tank
    box(ctx, 14, 11, 5, 4, 1.5, PANEL); // dome hatch
    box(ctx, 30, 16, 14, 14, 3, PANEL); // cab
    box(ctx, 32, 18, 10, 6, 2, GLASS);
    wheel(ctx, 9, 33, 5);
    wheel(ctx, 19, 33, 5);
    wheel(ctx, 37, 33, 5);
  },

  tipper(ctx) {
    poly(ctx, [[3, 22], [26, 11], [29, 11], [29, 28], [3, 28]], BODY); // raked skip
    box(ctx, 29, 17, 15, 12, 3, PANEL); // cab
    box(ctx, 31, 19, 11, 6, 2, GLASS);
    wheel(ctx, 10, 33, 5);
    wheel(ctx, 20, 33, 5);
    wheel(ctx, 37, 33, 5);
  },

  reefer(ctx) {
    box(ctx, 3, 13, 26, 19, 3, BODY); // insulated box
    box(ctx, 7, 8, 15, 6, 2, PANEL); // roof-mounted chiller unit
    // Chiller vents
    ctx.fillStyle = GLASS;
    for (let i = 0; i < 3; i++) ctx.fillRect(9.5 + i * 4.5, 9.5, 2, 3);
    box(ctx, 29, 17, 15, 15, 3, PANEL); // cab
    box(ctx, 31, 19, 11, 7, 2, GLASS);
    wheel(ctx, 11, 33, 5.5);
    wheel(ctx, 35, 33, 5.5);
  },
};

function renderIcon(key: VehicleIconKey): ImageData | null {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  DRAWERS[key](ctx);
  return ctx.getImageData(0, 0, SIZE, SIZE);
}

/**
 * Register one image per vehicle class on the map. Idempotent, and safe to call
 * again after a style change (which clears the image registry).
 */
export function registerVehicleIcons(map: maplibregl.Map): void {
  for (const key of VEHICLE_ICON_KEYS) {
    const name = vehicleIconImageName(key);
    if (map.hasImage(name)) continue;
    const image = renderIcon(key);
    if (image) map.addImage(name, image, { pixelRatio: 2 });
  }
}

/**
 * `icon-image` expression resolving a feature's `iconKey` to a registered image,
 * falling back to the default class for any unknown or missing value.
 */
export function vehicleIconImageExpression(): ExpressionSpecification {
  const cases = VEHICLE_ICON_KEYS.flatMap((key) => [key, vehicleIconImageName(key)]);
  return [
    'match',
    ['to-string', ['get', 'iconKey']],
    ...cases,
    vehicleIconImageName(DEFAULT_VEHICLE_ICON_KEY),
  ] as unknown as ExpressionSpecification;
}
