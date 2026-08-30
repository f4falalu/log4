import { Outlet } from 'react-router-dom';
import { LayoutDashboard, Combine, TriangleAlert } from 'lucide-react';
import { AppLayout } from '@/components/layout/AppLayout';
import {
  SecondarySidebar,
  type NavigationGroup,
} from '@/components/layout/SecondarySidebar';
import { useAbilityContext } from '@/rbac/AbilityProvider';
import type { Permission } from '@/rbac/types';

interface GatedNavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  end?: boolean;
  permission?: Permission;
}

interface GatedNavGroup {
  label: string;
  items: GatedNavItem[];
}

/**
 * Nav is filtered by permission here, following the FleetOps layout pattern.
 * The Intelligence layout deliberately is NOT the model to copy: it renders its
 * groups unfiltered, so non-admins see links they cannot open and get bounced
 * by the route guard instead.
 */
const NAV: GatedNavGroup[] = [
  {
    label: 'INTEGRATION',
    items: [
      { label: 'Scorecard', href: '/dashboard', icon: LayoutDashboard, end: true },
      { label: 'Consolidation', href: '/dashboard/consolidation', icon: Combine },
      { label: 'Exceptions', href: '/dashboard/exceptions', icon: TriangleAlert },
    ],
  },
];

export function DashboardLayout() {
  const { can } = useAbilityContext();

  const groups: NavigationGroup[] = NAV.map((group) => ({
    label: group.label,
    items: group.items
      .filter((item) => !item.permission || can(item.permission))
      .map(({ permission: _permission, ...item }) => item),
  })).filter((group) => group.items.length > 0);

  return (
    <AppLayout
      sidebar={
        <SecondarySidebar
          title="Dashboard"
          subtitle="Integrated Delivery"
          groups={groups}
        />
      }
      breadcrumbs={[{ label: 'Dashboard' }]}
    >
      <Outlet />
    </AppLayout>
  );
}

export default DashboardLayout;
