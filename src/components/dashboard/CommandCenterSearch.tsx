/**
 * CommandCenterSearch — global ⌘K / "/" palette to jump to a batch by name,
 * facility, driver, or vehicle plate. Selecting a result focuses that batch.
 */

import { useEffect, useMemo, useState } from 'react';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Package, MapPin, User, Truck } from 'lucide-react';
import type { DeliveryBatch } from '@/types';
import { useDrivers } from '@/hooks/useDrivers';
import { useVehicles } from '@/hooks/useVehicles';
import { useCommandCenterStore } from '@/stores/commandCenterStore';

interface CommandCenterSearchProps {
  batches: DeliveryBatch[];
}

const CAP = 8;

function isTypingTarget(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  if (!node) return false;
  const tag = node.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || node.isContentEditable;
}

export function CommandCenterSearch({ batches }: CommandCenterSearchProps) {
  const [open, setOpen] = useState(false);
  const { data: drivers = [] } = useDrivers();
  const { data: vehicles = [] } = useVehicles();
  const select = useCommandCenterStore((s) => s.select);
  const openInspector = useCommandCenterStore((s) => s.openInspector);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !isTypingTarget(e.target))) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // driver/vehicle → first owning batch
  const { driverResults, vehicleResults, facilityResults } = useMemo(() => {
    const driverToBatch = new Map<string, DeliveryBatch>();
    const vehicleToBatch = new Map<string, DeliveryBatch>();
    const facilities: Array<{ batch: DeliveryBatch; name: string }> = [];

    for (const batch of batches) {
      if (batch.driverId && !driverToBatch.has(batch.driverId)) driverToBatch.set(batch.driverId, batch);
      const vId = batch.vehicleId ?? batch.vehicleIds?.[0];
      if (vId && !vehicleToBatch.has(vId)) vehicleToBatch.set(vId, batch);
      for (const f of batch.facilities ?? []) facilities.push({ batch, name: f.name });
    }

    const driverResults = drivers
      .filter((d) => driverToBatch.has(d.id))
      .map((d) => ({ driver: d, batch: driverToBatch.get(d.id)! }))
      .slice(0, CAP);
    const vehicleResults = vehicles
      .filter((v) => vehicleToBatch.has(v.id))
      .map((v) => ({ vehicle: v, batch: vehicleToBatch.get(v.id)! }))
      .slice(0, CAP);

    return { driverResults, vehicleResults, facilityResults: facilities.slice(0, 200) };
  }, [batches, drivers, vehicles]);

  const go = (batchId: string, tab?: string) => {
    if (tab) openInspector(batchId, tab);
    else select(batchId);
    setOpen(false);
  };

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandInput placeholder="Search batches, facilities, drivers, plates…" />
      <CommandList>
        <CommandEmpty>No results found.</CommandEmpty>

        <CommandGroup heading="Batches">
          {batches.slice(0, 50).map((b) => (
            <CommandItem key={b.id} value={`batch ${b.name}`} onSelect={() => go(b.id)}>
              <Package className="mr-2 h-4 w-4 text-muted-foreground" />
              <span className="truncate">{b.name}</span>
              <span className="ml-auto text-xs text-muted-foreground capitalize">{b.status}</span>
            </CommandItem>
          ))}
        </CommandGroup>

        <CommandGroup heading="Facilities">
          {facilityResults.map(({ batch, name }, i) => (
            <CommandItem
              key={`${batch.id}-fac-${i}`}
              value={`facility ${name} ${batch.name}`}
              onSelect={() => go(batch.id, 'facilities')}
            >
              <MapPin className="mr-2 h-4 w-4 text-muted-foreground" />
              <span className="truncate">{name}</span>
              <span className="ml-auto text-xs text-muted-foreground truncate">{batch.name}</span>
            </CommandItem>
          ))}
        </CommandGroup>

        <CommandGroup heading="Drivers">
          {driverResults.map(({ driver, batch }) => (
            <CommandItem
              key={driver.id}
              value={`driver ${driver.name} ${driver.phone ?? ''} ${batch.name}`}
              onSelect={() => go(batch.id, 'driver')}
            >
              <User className="mr-2 h-4 w-4 text-muted-foreground" />
              <span className="truncate">{driver.name}</span>
              <span className="ml-auto text-xs text-muted-foreground truncate">{batch.name}</span>
            </CommandItem>
          ))}
        </CommandGroup>

        <CommandGroup heading="Vehicles">
          {vehicleResults.map(({ vehicle, batch }) => (
            <CommandItem
              key={vehicle.id}
              value={`vehicle ${vehicle.plateNumber} ${vehicle.model} ${batch.name}`}
              onSelect={() => go(batch.id, 'vehicle')}
            >
              <Truck className="mr-2 h-4 w-4 text-muted-foreground" />
              <span className="truncate">
                {vehicle.plateNumber} · {vehicle.model}
              </span>
              <span className="ml-auto text-xs text-muted-foreground truncate">{batch.name}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}

export default CommandCenterSearch;
