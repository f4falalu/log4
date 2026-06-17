-- ============================================================================
-- Enforce RBAC on write operations (INSERT/UPDATE/DELETE)
--
-- Previously, all write policies only checked is_workspace_member_v2(),
-- allowing ANY workspace member (including viewers) to mutate data.
-- This migration tightens write policies to require appropriate roles.
--
-- Read (SELECT) policies remain workspace-member-only (unchanged).
-- Write roles: owner, admin, ops_manager (matches the RBAC v2 permission matrix)
-- ============================================================================

-- Helper array used throughout
-- (owner maps to admin in v2, but we include it for legacy compatibility)
DO $$ BEGIN RAISE NOTICE 'Enforcing RBAC write policies...'; END $$;

-- ============================================================================
-- 1. ITEMS
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation_insert" ON public.items;
DROP POLICY IF EXISTS "workspace_isolation_update" ON public.items;
DROP POLICY IF EXISTS "workspace_isolation_delete" ON public.items;
DROP POLICY IF EXISTS "rbac_items_insert" ON public.items;
DROP POLICY IF EXISTS "rbac_items_update" ON public.items;
DROP POLICY IF EXISTS "rbac_items_delete" ON public.items;

CREATE POLICY "rbac_items_insert" ON public.items FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_items_update" ON public.items FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_items_delete" ON public.items FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 2. INVOICES
-- ============================================================================
DROP POLICY IF EXISTS "invoices_insert_workspace" ON public.invoices;
DROP POLICY IF EXISTS "invoices_update_workspace" ON public.invoices;
DROP POLICY IF EXISTS "invoices_delete_workspace" ON public.invoices;
DROP POLICY IF EXISTS "rbac_invoices_insert" ON public.invoices;
DROP POLICY IF EXISTS "rbac_invoices_update" ON public.invoices;
DROP POLICY IF EXISTS "rbac_invoices_delete" ON public.invoices;

CREATE POLICY "rbac_invoices_insert" ON public.invoices FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_invoices_update" ON public.invoices FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_invoices_delete" ON public.invoices FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 3. INVOICE_LINE_ITEMS (via parent invoices)
-- ============================================================================
DROP POLICY IF EXISTS "invoice_line_items_insert_workspace" ON public.invoice_line_items;
DROP POLICY IF EXISTS "invoice_line_items_update_workspace" ON public.invoice_line_items;
DROP POLICY IF EXISTS "invoice_line_items_delete_workspace" ON public.invoice_line_items;
DROP POLICY IF EXISTS "rbac_invoice_line_items_insert" ON public.invoice_line_items;
DROP POLICY IF EXISTS "rbac_invoice_line_items_update" ON public.invoice_line_items;
DROP POLICY IF EXISTS "rbac_invoice_line_items_delete" ON public.invoice_line_items;

CREATE POLICY "rbac_invoice_line_items_insert" ON public.invoice_line_items FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.invoices i
    WHERE i.id = invoice_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_invoice_line_items_update" ON public.invoice_line_items FOR UPDATE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.invoices i
    WHERE i.id = invoice_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.invoices i
    WHERE i.id = invoice_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_invoice_line_items_delete" ON public.invoice_line_items FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.invoices i
    WHERE i.id = invoice_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

-- ============================================================================
-- 4. INVOICE_PACKAGING (via parent invoices)
-- ============================================================================
DROP POLICY IF EXISTS "invoice_packaging_insert_workspace" ON public.invoice_packaging;
DROP POLICY IF EXISTS "invoice_packaging_update_workspace" ON public.invoice_packaging;
DROP POLICY IF EXISTS "invoice_packaging_delete_workspace" ON public.invoice_packaging;
DROP POLICY IF EXISTS "rbac_invoice_packaging_insert" ON public.invoice_packaging;
DROP POLICY IF EXISTS "rbac_invoice_packaging_update" ON public.invoice_packaging;
DROP POLICY IF EXISTS "rbac_invoice_packaging_delete" ON public.invoice_packaging;

CREATE POLICY "rbac_invoice_packaging_insert" ON public.invoice_packaging FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.invoices i
    WHERE i.id = invoice_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_invoice_packaging_update" ON public.invoice_packaging FOR UPDATE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.invoices i
    WHERE i.id = invoice_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.invoices i
    WHERE i.id = invoice_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_invoice_packaging_delete" ON public.invoice_packaging FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.invoices i
    WHERE i.id = invoice_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

-- ============================================================================
-- 5. PACKAGE_ITEMS (via invoice_packaging → invoices)
-- ============================================================================
DROP POLICY IF EXISTS "package_items_insert_workspace" ON public.package_items;
DROP POLICY IF EXISTS "package_items_update_workspace" ON public.package_items;
DROP POLICY IF EXISTS "package_items_delete_workspace" ON public.package_items;
DROP POLICY IF EXISTS "rbac_package_items_insert" ON public.package_items;
DROP POLICY IF EXISTS "rbac_package_items_update" ON public.package_items;
DROP POLICY IF EXISTS "rbac_package_items_delete" ON public.package_items;

CREATE POLICY "rbac_package_items_insert" ON public.package_items FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.invoice_packaging ip
    JOIN public.invoices i ON i.id = ip.invoice_id
    WHERE ip.id = packaging_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_package_items_update" ON public.package_items FOR UPDATE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.invoice_packaging ip
    JOIN public.invoices i ON i.id = ip.invoice_id
    WHERE ip.id = packaging_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.invoice_packaging ip
    JOIN public.invoices i ON i.id = ip.invoice_id
    WHERE ip.id = packaging_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_package_items_delete" ON public.package_items FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.invoice_packaging ip
    JOIN public.invoices i ON i.id = ip.invoice_id
    WHERE ip.id = packaging_id AND has_workspace_role(i.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

-- ============================================================================
-- 6. FACILITIES
-- Existing policy is FOR ALL — must split into SELECT + write policies
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation" ON public.facilities;
DROP POLICY IF EXISTS "facilities_select" ON public.facilities;
DROP POLICY IF EXISTS "rbac_facilities_insert" ON public.facilities;
DROP POLICY IF EXISTS "rbac_facilities_update" ON public.facilities;
DROP POLICY IF EXISTS "rbac_facilities_delete" ON public.facilities;

CREATE POLICY "facilities_select" ON public.facilities FOR SELECT TO authenticated
  USING (is_workspace_member_v2(workspace_id));

CREATE POLICY "rbac_facilities_insert" ON public.facilities FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_facilities_update" ON public.facilities FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_facilities_delete" ON public.facilities FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 7. WAREHOUSES
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation_insert" ON public.warehouses;
DROP POLICY IF EXISTS "workspace_isolation_update" ON public.warehouses;
DROP POLICY IF EXISTS "workspace_isolation_delete" ON public.warehouses;
DROP POLICY IF EXISTS "rbac_warehouses_insert" ON public.warehouses;
DROP POLICY IF EXISTS "rbac_warehouses_update" ON public.warehouses;
DROP POLICY IF EXISTS "rbac_warehouses_delete" ON public.warehouses;

CREATE POLICY "rbac_warehouses_insert" ON public.warehouses FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_warehouses_update" ON public.warehouses FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_warehouses_delete" ON public.warehouses FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 8. WAREHOUSE_INVENTORY
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation_insert" ON public.warehouse_inventory;
DROP POLICY IF EXISTS "workspace_isolation_update" ON public.warehouse_inventory;
DROP POLICY IF EXISTS "workspace_isolation_delete" ON public.warehouse_inventory;
DROP POLICY IF EXISTS "rbac_warehouse_inventory_insert" ON public.warehouse_inventory;
DROP POLICY IF EXISTS "rbac_warehouse_inventory_update" ON public.warehouse_inventory;
DROP POLICY IF EXISTS "rbac_warehouse_inventory_delete" ON public.warehouse_inventory;

CREATE POLICY "rbac_warehouse_inventory_insert" ON public.warehouse_inventory FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_warehouse_inventory_update" ON public.warehouse_inventory FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_warehouse_inventory_delete" ON public.warehouse_inventory FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 9. ZONES
-- Existing policy is FOR ALL — must split into SELECT + write policies
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation" ON public.zones;
DROP POLICY IF EXISTS "zones_select" ON public.zones;
DROP POLICY IF EXISTS "rbac_zones_insert" ON public.zones;
DROP POLICY IF EXISTS "rbac_zones_update" ON public.zones;
DROP POLICY IF EXISTS "rbac_zones_delete" ON public.zones;

CREATE POLICY "zones_select" ON public.zones FOR SELECT TO authenticated
  USING (is_workspace_member_v2(workspace_id));

CREATE POLICY "rbac_zones_insert" ON public.zones FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_zones_update" ON public.zones FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_zones_delete" ON public.zones FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 10. ROUTES
-- Existing policy is FOR ALL — must split into SELECT + write policies
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation" ON public.routes;
DROP POLICY IF EXISTS "routes_select" ON public.routes;
DROP POLICY IF EXISTS "rbac_routes_insert" ON public.routes;
DROP POLICY IF EXISTS "rbac_routes_update" ON public.routes;
DROP POLICY IF EXISTS "rbac_routes_delete" ON public.routes;

CREATE POLICY "routes_select" ON public.routes FOR SELECT TO authenticated
  USING (is_workspace_member_v2(workspace_id));

CREATE POLICY "rbac_routes_insert" ON public.routes FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_routes_update" ON public.routes FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_routes_delete" ON public.routes FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 11. SERVICE_AREAS
-- Existing policy is FOR ALL — must split into SELECT + write policies
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation" ON public.service_areas;
DROP POLICY IF EXISTS "service_areas_select" ON public.service_areas;
DROP POLICY IF EXISTS "rbac_service_areas_insert" ON public.service_areas;
DROP POLICY IF EXISTS "rbac_service_areas_update" ON public.service_areas;
DROP POLICY IF EXISTS "rbac_service_areas_delete" ON public.service_areas;

CREATE POLICY "service_areas_select" ON public.service_areas FOR SELECT TO authenticated
  USING (is_workspace_member_v2(workspace_id));

CREATE POLICY "rbac_service_areas_insert" ON public.service_areas FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_service_areas_update" ON public.service_areas FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_service_areas_delete" ON public.service_areas FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 12. SERVICE_POLICIES
-- ============================================================================
DROP POLICY IF EXISTS "service_policies_insert" ON public.service_policies;
DROP POLICY IF EXISTS "service_policies_update" ON public.service_policies;
DROP POLICY IF EXISTS "service_policies_delete" ON public.service_policies;
DROP POLICY IF EXISTS "rbac_service_policies_insert" ON public.service_policies;
DROP POLICY IF EXISTS "rbac_service_policies_update" ON public.service_policies;
DROP POLICY IF EXISTS "rbac_service_policies_delete" ON public.service_policies;

CREATE POLICY "rbac_service_policies_insert" ON public.service_policies FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_service_policies_update" ON public.service_policies FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_service_policies_delete" ON public.service_policies FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 13. POLICY_CLUSTERS (via parent service_policies)
-- ============================================================================
DROP POLICY IF EXISTS "policy_clusters_insert" ON public.policy_clusters;
DROP POLICY IF EXISTS "policy_clusters_update" ON public.policy_clusters;
DROP POLICY IF EXISTS "policy_clusters_delete" ON public.policy_clusters;
DROP POLICY IF EXISTS "rbac_policy_clusters_insert" ON public.policy_clusters;
DROP POLICY IF EXISTS "rbac_policy_clusters_update" ON public.policy_clusters;
DROP POLICY IF EXISTS "rbac_policy_clusters_delete" ON public.policy_clusters;

CREATE POLICY "rbac_policy_clusters_insert" ON public.policy_clusters FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.service_policies sp
    WHERE sp.id = service_policy_id AND has_workspace_role(sp.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_policy_clusters_update" ON public.policy_clusters FOR UPDATE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.service_policies sp
    WHERE sp.id = service_policy_id AND has_workspace_role(sp.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_policy_clusters_delete" ON public.policy_clusters FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.service_policies sp
    WHERE sp.id = service_policy_id AND has_workspace_role(sp.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

-- ============================================================================
-- 14. POLICY_CLUSTER_FACILITIES (via policy_clusters → service_policies)
-- ============================================================================
DROP POLICY IF EXISTS "pcf_insert" ON public.policy_cluster_facilities;
DROP POLICY IF EXISTS "pcf_delete" ON public.policy_cluster_facilities;
DROP POLICY IF EXISTS "rbac_pcf_insert" ON public.policy_cluster_facilities;
DROP POLICY IF EXISTS "rbac_pcf_delete" ON public.policy_cluster_facilities;

CREATE POLICY "rbac_pcf_insert" ON public.policy_cluster_facilities FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.policy_clusters pc
    JOIN public.service_policies sp ON sp.id = pc.service_policy_id
    WHERE pc.id = cluster_id AND has_workspace_role(sp.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_pcf_delete" ON public.policy_cluster_facilities FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.policy_clusters pc
    JOIN public.service_policies sp ON sp.id = pc.service_policy_id
    WHERE pc.id = cluster_id AND has_workspace_role(sp.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

-- ============================================================================
-- 15. PROGRAMS
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation_insert" ON public.programs;
DROP POLICY IF EXISTS "workspace_isolation_update" ON public.programs;
DROP POLICY IF EXISTS "workspace_isolation_delete" ON public.programs;
DROP POLICY IF EXISTS "rbac_programs_insert" ON public.programs;
DROP POLICY IF EXISTS "rbac_programs_update" ON public.programs;
DROP POLICY IF EXISTS "rbac_programs_delete" ON public.programs;

CREATE POLICY "rbac_programs_insert" ON public.programs FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_programs_update" ON public.programs FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_programs_delete" ON public.programs FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 16. PRE_BATCHES (scheduler)
-- ============================================================================
DROP POLICY IF EXISTS "Users can insert pre-batches for their workspace" ON public.scheduler_pre_batches;
DROP POLICY IF EXISTS "Users can update their workspace's pre-batches" ON public.scheduler_pre_batches;
DROP POLICY IF EXISTS "Users can delete their workspace's pre-batches" ON public.scheduler_pre_batches;
DROP POLICY IF EXISTS "rbac_pre_batches_insert" ON public.scheduler_pre_batches;
DROP POLICY IF EXISTS "rbac_pre_batches_update" ON public.scheduler_pre_batches;
DROP POLICY IF EXISTS "rbac_pre_batches_delete" ON public.scheduler_pre_batches;

CREATE POLICY "rbac_pre_batches_insert" ON public.scheduler_pre_batches FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_pre_batches_update" ON public.scheduler_pre_batches FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_pre_batches_delete" ON public.scheduler_pre_batches FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 17. INVENTORY_TRANSFERS
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation_insert" ON public.inventory_transfers;
DROP POLICY IF EXISTS "workspace_isolation_update" ON public.inventory_transfers;
DROP POLICY IF EXISTS "workspace_isolation_delete" ON public.inventory_transfers;
DROP POLICY IF EXISTS "rbac_inventory_transfers_insert" ON public.inventory_transfers;
DROP POLICY IF EXISTS "rbac_inventory_transfers_update" ON public.inventory_transfers;
DROP POLICY IF EXISTS "rbac_inventory_transfers_delete" ON public.inventory_transfers;

CREATE POLICY "rbac_inventory_transfers_insert" ON public.inventory_transfers FOR INSERT TO authenticated
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_inventory_transfers_update" ON public.inventory_transfers FOR UPDATE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']))
  WITH CHECK (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

CREATE POLICY "rbac_inventory_transfers_delete" ON public.inventory_transfers FOR DELETE TO authenticated
  USING (has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager']));

-- ============================================================================
-- 18. INVENTORY_TRANSFER_ITEMS (via parent inventory_transfers)
-- ============================================================================
DROP POLICY IF EXISTS "workspace_isolation_insert" ON public.inventory_transfer_items;
DROP POLICY IF EXISTS "workspace_isolation_update" ON public.inventory_transfer_items;
DROP POLICY IF EXISTS "workspace_isolation_delete" ON public.inventory_transfer_items;
DROP POLICY IF EXISTS "rbac_transfer_items_insert" ON public.inventory_transfer_items;
DROP POLICY IF EXISTS "rbac_transfer_items_update" ON public.inventory_transfer_items;
DROP POLICY IF EXISTS "rbac_transfer_items_delete" ON public.inventory_transfer_items;

CREATE POLICY "rbac_transfer_items_insert" ON public.inventory_transfer_items FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.inventory_transfers t
    WHERE t.id = transfer_id AND has_workspace_role(t.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_transfer_items_update" ON public.inventory_transfer_items FOR UPDATE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.inventory_transfers t
    WHERE t.id = transfer_id AND has_workspace_role(t.workspace_id, ARRAY['owner','admin','ops_manager'])
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.inventory_transfers t
    WHERE t.id = transfer_id AND has_workspace_role(t.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

CREATE POLICY "rbac_transfer_items_delete" ON public.inventory_transfer_items FOR DELETE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.inventory_transfers t
    WHERE t.id = transfer_id AND has_workspace_role(t.workspace_id, ARRAY['owner','admin','ops_manager'])
  ));

DO $$ BEGIN RAISE NOTICE 'RBAC write policies enforced on 18 tables.'; END $$;
