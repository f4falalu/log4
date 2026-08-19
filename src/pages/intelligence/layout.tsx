/**
 * IntelligenceLayout
 *
 * Top-level layout for the /intelligence section.
 * Wraps in AppLayout with a minimal secondary sidebar — the main
 * track/playback/analytics tabs live inside the page itself.
 */

import { Outlet, useLocation } from 'react-router-dom';
import { Brain, Radio, History, BarChart3, Boxes, FlaskConical } from 'lucide-react';
import { AppLayout } from '@/components/layout/AppLayout';
import { SecondarySidebar, NavigationGroup } from '@/components/layout/SecondarySidebar';
import { useMemo } from 'react';

const navigationGroups: NavigationGroup[] = [
  {
    label: 'VIEWS',
    items: [
      {
        label: 'Track',
        href: '/intelligence?tab=track',
        icon: Radio,
      },
      {
        label: 'Playback',
        href: '/intelligence?tab=playback',
        icon: History,
      },
      {
        label: 'Analytics',
        href: '/intelligence?tab=analytics',
        icon: BarChart3,
      },
    ],
  },
  {
    label: 'DIGITAL TWIN',
    items: [
      {
        label: 'Digital Twin',
        href: '/intelligence/digital-twin',
        icon: Boxes,
      },
      {
        label: 'Simulation',
        href: '/intelligence/simulation',
        icon: FlaskConical,
      },
    ],
  },
];

export function IntelligenceLayout() {
  const location = useLocation();

  const breadcrumbs = useMemo(() => {
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    if (location.pathname.startsWith('/intelligence/digital-twin')) {
      return [{ label: 'Intelligence', href: '/intelligence' }, { label: 'Digital Twin' }];
    }
    if (location.pathname.startsWith('/intelligence/simulation')) {
      return [{ label: 'Intelligence', href: '/intelligence' }, { label: 'Simulation' }];
    }
    const params = new URLSearchParams(location.search);
    const tab = params.get('tab') ?? 'track';
    return [{ label: 'Intelligence', href: '/intelligence' }, { label: cap(tab) }];
  }, [location.pathname, location.search]);

  const sidebar = (
    <SecondarySidebar
      title="Intelligence"
      subtitle="Unified Map Platform"
      groups={navigationGroups}
      searchPlaceholder="Search..."
    />
  );

  return (
    <AppLayout sidebar={sidebar} breadcrumbs={breadcrumbs}>
      <Outlet />
    </AppLayout>
  );
}
