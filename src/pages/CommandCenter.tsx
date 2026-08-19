import { useState, useMemo, useEffect, lazy, Suspense } from 'react';
import { Facility, Warehouse, DeliveryBatch } from '@/types';
import { useCommandCenterStore } from '@/stores/commandCenterStore';
import { useCommandCenterHotkeys } from '@/hooks/useCommandCenterHotkeys';
import ActiveDeliveriesPanel from '@/components/delivery/ActiveDeliveriesPanel';
import OperationalRibbon from '@/components/dashboard/OperationalRibbon';

const DashboardMapLibre = lazy(() =>
  import('@/components/map/DashboardMapLibre').then(m => ({ default: m.DashboardMapLibre }))
);
import ActivityTimeline from '@/components/dashboard/ActivityTimeline';
import BatchDetailsPanel from '@/components/delivery/BatchDetailsPanel';
import TodaysOverview from '@/components/dashboard/TodaysOverview';
import CommandCenterSearch from '@/components/dashboard/CommandCenterSearch';
import { RefreshCw, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { useRealtimeBatches } from '@/hooks/useRealtimeBatches';
import { useRealtimeDrivers } from '@/hooks/useRealtimeDrivers';
import { useRealtimeRouteProgress } from '@/hooks/useRealtimeRouteProgress';
import { UnifiedWorkflowDialog } from '@/components/unified-workflow';
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from '@/components/ui/resizable';
import { useMediaQuery } from '@/hooks/useMediaQuery';

interface CommandCenterProps {
  facilities: Facility[];
  warehouses: Warehouse[];
  batches: DeliveryBatch[];
}

const CommandCenter = ({ facilities, warehouses, batches }: CommandCenterProps) => {
  const [lastRefresh, setLastRefresh] = useState(new Date());
  const [dateRange, setDateRange] = useState<{ start: string | null; end: string | null }>({
    start: null,
    end: null
  });
  const [workflowDialogOpen, setWorkflowDialogOpen] = useState(false);

  // Desktop gets a draggable list|map split (persisted via autoSaveId); narrow
  // viewports stack instead so the split never mounts the lazy map twice.
  const isDesktop = useMediaQuery('(min-width: 1024px)');

  // Command Center UI state (selection + filters) lives in the shared store so
  // the list, map and inspector can coordinate (hover sync, focus mode) without
  // prop-drilling every interaction through this component.
  const selectedBatchId = useCommandCenterStore((s) => s.selectedBatchId);
  const select = useCommandCenterStore((s) => s.select);
  const statusFilter = useCommandCenterStore((s) => s.statusFilter);
  const setStatusFilter = useCommandCenterStore((s) => s.setStatusFilter);
  const pruneMissing = useCommandCenterStore((s) => s.pruneMissing);

  // Enable real-time updates
  useRealtimeBatches();
  useRealtimeDrivers();
  useRealtimeRouteProgress();

  // Keyboard navigation (↑↓ / Enter / A / D / Space / Esc)
  useCommandCenterHotkeys(batches);

  const selectedBatch = useMemo(() =>
    batches.find(b => b.id === selectedBatchId),
    [batches, selectedBatchId]
  );

  // Drop selection/hover for batches that disappear after a realtime refresh.
  useEffect(() => {
    pruneMissing(new Set(batches.map((b) => b.id)));
  }, [batches, pruneMissing]);

  const handleRefresh = () => {
    setLastRefresh(new Date());
    toast.success('Data refreshed', {
      description: `Updated at ${new Date().toLocaleTimeString()}`
    });
  };

  const handleBatchClick = (batchId: string) => {
    const willSelect = selectedBatchId !== batchId;
    select(batchId);
    if (willSelect) {
      const batch = batches.find(b => b.id === batchId);
      if (batch) {
        toast.info(`Viewing ${batch.name}`, {
          description: `${batch.facilities.length} stops • ${batch.totalDistance}km`
        });
      }
    }
  };

  return (
    <div className="h-full overflow-auto bg-background">
      <div className="max-w-[2000px] mx-auto p-6 space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold">Command Center</h1>
            <p className="text-muted-foreground text-sm mt-1">
              Real-time operations dashboard • Last updated: {lastRefresh.toLocaleTimeString()}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button onClick={() => setWorkflowDialogOpen(true)} variant="default" size="sm">
              <Plus className="h-4 w-4 mr-2" />
              New Batch
            </Button>
            <Button onClick={handleRefresh} variant="outline" size="sm">
              <RefreshCw className="h-4 w-4 mr-2" />
              Refresh
            </Button>
          </div>
        </div>

        {/* Operational context ribbon */}
        <OperationalRibbon batches={batches} startDate={dateRange.start} endDate={dateRange.end} />

        {/* Main Content: resizable list | map split (desktop) */}
        {(() => {
          const deliveriesPanel = (
            <ActiveDeliveriesPanel
              batches={batches}
              selectedBatchId={selectedBatchId}
              statusFilter={statusFilter}
              onBatchClick={handleBatchClick}
              onFilterChange={setStatusFilter}
            />
          );

          const mapColumn = (
            <>
              <Suspense fallback={<div className="rounded-lg border border-border h-[clamp(360px,52dvh,720px)] bg-muted animate-pulse" />}>
                <DashboardMapLibre
                  facilities={facilities}
                  warehouses={warehouses}
                  batches={batches}
                  selectedBatchId={selectedBatchId}
                  onBatchClick={handleBatchClick}
                  className="rounded-lg overflow-hidden shadow-sm border border-border h-[clamp(360px,52dvh,720px)]"
                />
              </Suspense>

              {/* Batch Details Panel */}
              {selectedBatch && (
                <BatchDetailsPanel
                  batch={selectedBatch}
                  onClose={() => select(null)}
                />
              )}

              {!selectedBatch && <TodaysOverview batches={batches} />}
            </>
          );

          if (!isDesktop) {
            return (
              <div className="space-y-4">
                <div className="h-[70dvh]">{deliveriesPanel}</div>
                <div className="space-y-4">{mapColumn}</div>
              </div>
            );
          }

          return (
            <div className="h-[clamp(520px,72dvh,900px)]">
              <ResizablePanelGroup
                direction="horizontal"
                autoSaveId="command-center-split"
              >
                <ResizablePanel defaultSize={34} minSize={24} maxSize={46} className="min-w-0 pr-3">
                  {deliveriesPanel}
                </ResizablePanel>
                <ResizableHandle withHandle />
                <ResizablePanel defaultSize={66} minSize={45} className="min-w-0 pl-3">
                  <div className="h-full space-y-4 overflow-y-auto pr-1">{mapColumn}</div>
                </ResizablePanel>
              </ResizablePanelGroup>
            </div>
          );
        })()}

        {/* Bottom: Activity Timeline */}
        <ActivityTimeline batches={batches} />
      </div>

      {/* Global command palette (⌘K / /) */}
      <CommandCenterSearch batches={batches} />

      {/* Unified Workflow Dialog */}
      <UnifiedWorkflowDialog
        open={workflowDialogOpen}
        onOpenChange={setWorkflowDialogOpen}
        startStep={1}
      />
    </div>
  );
};

export default CommandCenter;
