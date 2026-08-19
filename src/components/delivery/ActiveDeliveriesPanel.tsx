import { useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SearchInput } from '@/components/ui/search-input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Truck, Package, X, CheckSquare, MoreHorizontal, Bookmark, RotateCcw, AlertTriangle } from 'lucide-react';
import { DeliveryBatch } from '@/types';
import { useDrivers } from '@/hooks/useDrivers';
import { useVehicles } from '@/hooks/useVehicles';
import { Skeleton } from '@/components/ui/skeleton';
import { BatchCard } from '@/components/delivery/BatchCard';
import { BatchBulkActions } from '@/components/delivery/BatchBulkActions';
import { ExceptionsSection } from '@/components/dashboard/ExceptionsSection';
import { useCommandCenterDerived } from '@/hooks/useCommandCenterDerived';
import {
  useCommandCenterStore,
  useCommandCenterPresets,
  type BatchStatusFilter,
  type BatchPriorityFilter,
  type FilterPreset,
} from '@/stores/commandCenterStore';
import { useWorkspace } from '@/contexts/WorkspaceContext';

// Stable empty reference: a zustand selector that returns a fresh `[]` on every
// call makes useSyncExternalStore see a "changed" snapshot each render, which
// loops until React throws "Maximum update depth exceeded". Share one instance.
const EMPTY_PRESETS: FilterPreset[] = [];

interface ActiveDeliveriesPanelProps {
  batches: DeliveryBatch[];
  selectedBatchId: string | null;
  statusFilter: BatchStatusFilter;
  onBatchClick?: (batchId: string) => void;
  onFilterChange?: (filter: BatchStatusFilter) => void;
}

const ActiveDeliveriesPanel = ({
  batches,
  statusFilter,
  onBatchClick,
  onFilterChange,
}: ActiveDeliveriesPanelProps) => {
  const { data: drivers = [], isLoading: driversLoading } = useDrivers();
  const { data: vehicles = [], isLoading: vehiclesLoading } = useVehicles();
  const derived = useCommandCenterDerived(batches);

  const searchQuery = useCommandCenterStore((s) => s.searchQuery);
  const setSearch = useCommandCenterStore((s) => s.setSearch);
  const priorityFilter = useCommandCenterStore((s) => s.priorityFilter);
  const setPriorityFilter = useCommandCenterStore((s) => s.setPriorityFilter);
  const setStatusFilter = useCommandCenterStore((s) => s.setStatusFilter);
  const setActivePreset = useCommandCenterStore((s) => s.setActivePreset);
  const multiSelectMode = useCommandCenterStore((s) => s.multiSelectMode);
  const enterMultiSelect = useCommandCenterStore((s) => s.enterMultiSelect);
  const setVisibleOrder = useCommandCenterStore((s) => s.setVisibleOrder);
  const exceptionsOnly = useCommandCenterStore((s) => s.exceptionsOnly);
  const toggleExceptionsOnly = useCommandCenterStore((s) => s.toggleExceptionsOnly);
  const resetFilters = useCommandCenterStore((s) => s.resetFilters);

  const { workspaceId } = useWorkspace();
  const presets = useCommandCenterPresets((s) => s.byWorkspace[workspaceId ?? ''] ?? EMPTY_PRESETS);
  const addPreset = useCommandCenterPresets((s) => s.addPreset);
  const removePreset = useCommandCenterPresets((s) => s.removePreset);

  const getDriverName = (driverId?: string) => {
    if (!driverId) return 'Unassigned';
    if (driversLoading) return 'Loading…';
    return drivers.find((d) => d.id === driverId)?.name || 'Unknown';
  };

  const getVehicleName = (batch: DeliveryBatch) => {
    const vehicleId = batch.vehicleId ?? batch.vehicleIds?.[0];
    if (!vehicleId) return 'No vehicle';
    if (vehiclesLoading) return 'Loading…';
    const vehicle = vehicles.find((v) => v.id === vehicleId);
    return vehicle ? `${vehicle.model} (${vehicle.plateNumber})` : 'No vehicle';
  };

  // Filtering: status + priority + free-text search over name/driver/vehicle/facility
  const q = searchQuery.trim().toLowerCase();
  const matchesSearch = (batch: DeliveryBatch) => {
    if (!q) return true;
    const hay = [
      batch.name,
      getDriverName(batch.driverId),
      getVehicleName(batch),
      ...(batch.facilities ?? []).map((f) => f.name),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  };
  const passesFilter = (batch: DeliveryBatch) =>
    (statusFilter === 'all' || batch.status === statusFilter) &&
    (priorityFilter === 'all' || batch.priority === priorityFilter) &&
    (!exceptionsOnly || Boolean(derived.byId.get(batch.id)?.isException)) &&
    matchesSearch(batch);

  const filteredBatches = batches.filter(passesFilter);
  const exceptionIds = new Set(derived.exceptions.map((e) => e.batch.id));
  const visibleExceptions = derived.exceptions.filter((e) => passesFilter(e.batch));
  const normalBatches = filteredBatches.filter((b) => !exceptionIds.has(b.id));

  // Publish the on-screen order (exceptions first) so keyboard nav follows it.
  const visibleOrder = [...visibleExceptions.map((e) => e.batch.id), ...normalBatches.map((b) => b.id)];
  useEffect(() => {
    setVisibleOrder(visibleOrder);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleOrder.join('|')]);

  const statusCounts = {
    all: batches.length,
    planned: batches.filter((b) => b.status === 'planned').length,
    assigned: batches.filter((b) => b.status === 'assigned').length,
    'in-progress': batches.filter((b) => b.status === 'in-progress').length,
    completed: batches.filter((b) => b.status === 'completed').length,
    delayed: derived.counts.delayed,
  };

  const handleSaveView = () => {
    if (!workspaceId) return;
    const name = window.prompt('Name this view');
    if (!name) return;
    addPreset(workspaceId, {
      id: `${Date.now()}`,
      name,
      status: statusFilter,
      priority: priorityFilter,
      warehouseId: 'all',
      search: searchQuery,
    });
  };

  const applyPreset = (preset: (typeof presets)[number]) => {
    setStatusFilter(preset.status);
    setPriorityFilter(preset.priority);
    setSearch(preset.search ?? '');
    setActivePreset(preset.id);
  };

  return (
    <Card className="flex h-full min-h-0 flex-col">
      <CardHeader className="pb-3 space-y-3">
        <CardTitle className="flex items-center gap-2">
          <Truck className="h-5 w-5" />
          Deliveries
        </CardTitle>

        <SearchInput
          value={searchQuery}
          onChange={setSearch}
          placeholder="Search batches, drivers, facilities…"
        />

        {/* Status Filter Tabs */}
        <div className="flex gap-1 flex-wrap">
          {(['all', 'planned', 'assigned', 'in-progress', 'completed'] as const).map((status) => (
            <button
              key={status}
              onClick={() => onFilterChange?.(status)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                statusFilter === status
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
              }`}
            >
              {status === 'all'
                ? 'All'
                : status === 'in-progress'
                  ? 'In Progress'
                  : status.charAt(0).toUpperCase() + status.slice(1)}
              <span className="ml-1 opacity-70 tabular-nums">({statusCounts[status]})</span>
            </button>
          ))}

          {/* Needs-attention toggle: surfaces the exception count in the pinned
              header and filters the list to flagged batches when active. */}
          {derived.counts.exceptions > 0 && (
            <button
              onClick={() => toggleExceptionsOnly()}
              aria-pressed={exceptionsOnly}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                exceptionsOnly
                  ? 'bg-warning text-warning-foreground'
                  : 'bg-warning/10 text-warning hover:bg-warning/20'
              }`}
            >
              <AlertTriangle className="h-3 w-3" aria-hidden />
              Needs Attention
              <span className="tabular-nums opacity-80">({derived.counts.exceptions})</span>
            </button>
          )}
        </div>

        {/* Priority filter + save view — wraps instead of overflowing in the
            narrow column, and the Select truncates rather than forcing width. */}
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={priorityFilter}
            onValueChange={(v) => setPriorityFilter(v as BatchPriorityFilter)}
          >
            <SelectTrigger className="h-8 text-xs flex-1 min-w-[120px]">
              <SelectValue placeholder="Priority" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All priorities</SelectItem>
              <SelectItem value="urgent">Urgent</SelectItem>
              <SelectItem value="high">High</SelectItem>
              <SelectItem value="medium">Medium</SelectItem>
              <SelectItem value="low">Low</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant={multiSelectMode ? 'default' : 'outline'}
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={() => enterMultiSelect()}
              aria-pressed={multiSelectMode}
              aria-label="Toggle multi-select"
              title="Toggle multi-select"
            >
              <CheckSquare className="h-3.5 w-3.5" />
            </Button>
            {/* Infrequent/config actions moved off the toolbar into an overflow
                menu so the filter row stays uncluttered in the narrow column. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  aria-label="More list options"
                  title="More options"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={handleSaveView} disabled={!workspaceId}>
                  <Bookmark className="h-3.5 w-3.5 mr-2" />
                  Save current view…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={resetFilters}>
                  <RotateCcw className="h-3.5 w-3.5 mr-2" />
                  Reset filters
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Saved presets */}
        {presets.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset) => (
              <span
                key={preset.id}
                className="group inline-flex items-center gap-1 rounded-full border bg-muted/50 pl-2.5 pr-1 py-0.5 text-xs"
              >
                <button onClick={() => applyPreset(preset)} className="hover:text-primary">
                  {preset.name}
                </button>
                <button
                  onClick={() => workspaceId && removePreset(workspaceId, preset.id)}
                  aria-label={`Remove ${preset.name}`}
                  className="text-muted-foreground hover:text-destructive"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col p-0">
        {multiSelectMode && (
          <div className="px-4 pb-2">
            <BatchBulkActions batches={batches} />
          </div>
        )}
        {/* Fills the panel's available height so it scrolls independently of the
            page while the header (search + filters) stays pinned above it. */}
        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-2 p-4 pt-0">
            {driversLoading || vehiclesLoading ? (
              <div className="space-y-2">
                {[1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-[104px] w-full rounded-lg" />
                ))}
              </div>
            ) : filteredBatches.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                <Package className="h-12 w-12 mb-3 opacity-50" />
                <p className="text-sm">No deliveries found</p>
              </div>
            ) : (
              <>
                <ExceptionsSection
                  exceptions={visibleExceptions}
                  derived={derived}
                  getDriverName={getDriverName}
                  getVehicleName={getVehicleName}
                  onBatchClick={onBatchClick ?? (() => {})}
                />
                {normalBatches.map((batch) => {
                  const d = derived.byId.get(batch.id);
                  if (!d) return null;
                  return (
                    <BatchCard
                      key={batch.id}
                      batch={batch}
                      derived={d}
                      driverName={getDriverName(batch.driverId)}
                      vehicleName={getVehicleName(batch)}
                      onClick={onBatchClick ?? (() => {})}
                    />
                  );
                })}
              </>
            )}
          </div>
        </ScrollArea>

        {/* Footer: dataset context so operators can gauge how much the current
            filters are hiding. */}
        <div className="shrink-0 border-t border-border px-4 py-2 text-xs text-muted-foreground tabular-nums">
          Showing {filteredBatches.length} of {batches.length} batch
          {batches.length === 1 ? '' : 'es'}
        </div>
      </CardContent>
    </Card>
  );
};

export default ActiveDeliveriesPanel;
