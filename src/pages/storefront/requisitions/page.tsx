import { useState, useMemo, useEffect } from 'react';
import { DateRange } from 'react-day-picker';
import { useRequisitions } from '@/hooks/useRequisitions';
import { useWarehouses } from '@/hooks/useWarehouses';
import {
  useBulkGenerateInvoicesFromRequisitions,
  INVOICEABLE_STATUSES,
  type BulkGenerateRow,
} from '@/hooks/useGenerateInvoiceFromRequisition';
import { useAbilityContext } from '@/rbac';
import type { Requisition } from '@/types/requisitions';
import { RequisitionsLayout } from './components/RequisitionsLayout';
import { RequisitionsHeader } from './components/RequisitionsHeader';
import { RequisitionsListView } from './components/RequisitionsListView';
import { RequisitionSummaryStrip } from './components/RequisitionSummaryStrip';
import { RequisitionDetailPanel } from './components/RequisitionDetailPanel';
import { RequisitionsBulkActionBar } from './components/RequisitionsBulkActionBar';
import { RequisitionsBulkResultDialog } from './components/RequisitionsBulkResultDialog';
import { NewRequisitionWizard } from './components/NewRequisitionWizard';

export default function RequisitionsPage() {
  // Filter state
  const [searchTerm, setSearchTerm] = useState('');
  const [warehouseFilter, setWarehouseFilter] = useState('all');
  const [dateRange, setDateRange] = useState<DateRange | undefined>();

  // Selection state
  const [selectedRequisitionId, setSelectedRequisitionId] = useState<string | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);

  // Accordion state
  const [openAccordions, setOpenAccordions] = useState<string[]>(['pending', 'approved']);

  // Dialog state
  const [isWizardOpen, setIsWizardOpen] = useState(false);

  // Bulk selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | undefined>();
  const [bulkResults, setBulkResults] = useState<BulkGenerateRow[] | null>(null);

  const { can } = useAbilityContext();
  const canProcessInvoices = can('invoice.process');
  const bulkGenerate = useBulkGenerateInvoicesFromRequisitions();

  // Data fetching
  const { data: requisitions = [], isLoading } = useRequisitions();
  const { data: warehousesData } = useWarehouses();

  const warehouses = warehousesData?.warehouses || [];

  // Filter requisitions
  const filteredRequisitions = useMemo(() => {
    return requisitions.filter((req) => {
      // Search filter
      if (searchTerm) {
        const search = searchTerm.toLowerCase();
        const matchesSearch =
          req.requisition_number?.toLowerCase().includes(search) ||
          req.sriv_number?.toLowerCase().includes(search) ||
          req.facility?.name?.toLowerCase().includes(search) ||
          req.program?.toLowerCase().includes(search);
        if (!matchesSearch) return false;
      }

      // Warehouse filter
      if (warehouseFilter !== 'all' && req.warehouse_id !== warehouseFilter) {
        return false;
      }

      // Date range filter
      if (dateRange?.from) {
        const reqDate = new Date(req.requested_delivery_date);
        if (reqDate < dateRange.from) return false;
        if (dateRange.to && reqDate > dateRange.to) return false;
      }

      return true;
    });
  }, [requisitions, searchTerm, warehouseFilter, dateRange]);

  // Calculate active filters count
  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (searchTerm) count++;
    if (warehouseFilter !== 'all') count++;
    if (dateRange?.from) count++;
    return count;
  }, [searchTerm, warehouseFilter, dateRange]);

  // Clearing on filter change is important: otherwise a bulk run can invoice
  // requisitions the user can no longer see and did not mean to include.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [searchTerm, warehouseFilter, dateRange]);

  const handleToggleSelect = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleToggleSelectGroup = (ids: string[], checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const handleBulkGenerate = async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setBulkProgress({ done: 0, total: ids.length });
    try {
      const results = await bulkGenerate.mutateAsync({
        requisitionIds: ids,
        onProgress: (done, total) => setBulkProgress({ done, total }),
      });
      setBulkResults(results);
      // Keep failures selected so the user can retry them directly.
      const failedIds = results.filter((r) => !r.ok).map((r) => r.requisitionId);
      setSelectedIds(new Set(failedIds));
    } finally {
      setBulkProgress(undefined);
    }
  };

  // Handlers
  const handleRequisitionClick = (requisition: Requisition) => {
    setSelectedRequisitionId(requisition.id);
    setIsDetailOpen(true);
  };

  const handleCloseDetail = () => {
    setIsDetailOpen(false);
    setSelectedRequisitionId(null);
  };

  const handleClearFilters = () => {
    setSearchTerm('');
    setWarehouseFilter('all');
    setDateRange(undefined);
  };

  return (
    <>
      <RequisitionsLayout
        header={
          <RequisitionsHeader
            searchTerm={searchTerm}
            onSearchChange={setSearchTerm}
            warehouseFilter={warehouseFilter}
            onWarehouseChange={setWarehouseFilter}
            warehouses={warehouses.map(w => ({ id: w.id, name: w.name }))}
            dateRange={dateRange}
            onDateRangeChange={setDateRange}
            onNewRequisition={() => setIsWizardOpen(true)}
            activeFiltersCount={activeFiltersCount}
            onClearFilters={handleClearFilters}
          />
        }
        content={
          <RequisitionsListView
            requisitions={filteredRequisitions}
            isLoading={isLoading}
            onRequisitionClick={handleRequisitionClick}
            selectedRequisitionId={selectedRequisitionId}
            openAccordions={openAccordions}
            onAccordionsChange={setOpenAccordions}
            selectedIds={canProcessInvoices ? selectedIds : undefined}
            onToggleSelect={canProcessInvoices ? handleToggleSelect : undefined}
            onToggleSelectGroup={canProcessInvoices ? handleToggleSelectGroup : undefined}
            selectableStatuses={canProcessInvoices ? INVOICEABLE_STATUSES : undefined}
          />
        }
        bulkBar={
          canProcessInvoices ? (
            <RequisitionsBulkActionBar
              selectedCount={selectedIds.size}
              onGenerate={handleBulkGenerate}
              onClear={() => setSelectedIds(new Set())}
              isGenerating={bulkGenerate.isPending}
              progress={bulkProgress}
            />
          ) : undefined
        }
        summary={
          <RequisitionSummaryStrip requisitions={filteredRequisitions} />
        }
      >
        {/* Detail Panel */}
        {isDetailOpen && selectedRequisitionId && (
          <RequisitionDetailPanel
            requisitionId={selectedRequisitionId}
            onClose={handleCloseDetail}
          />
        )}
      </RequisitionsLayout>

      {/* New Requisition Wizard */}
      <NewRequisitionWizard
        open={isWizardOpen}
        onOpenChange={setIsWizardOpen}
      />

      <RequisitionsBulkResultDialog
        open={bulkResults !== null}
        onOpenChange={(open) => !open && setBulkResults(null)}
        results={bulkResults ?? []}
      />
    </>
  );
}
