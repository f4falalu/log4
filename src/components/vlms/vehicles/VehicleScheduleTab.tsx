import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { CalendarDays, MapPin, Package } from 'lucide-react';
import { useVehicleProgramSchedule } from '@/hooks/ilmd/useVehicleProgramLoad';
import { ProgramCompositionCard } from './capacity/ProgramCompositionCard';

interface VehicleScheduleTabProps {
  vehicleId: string;
}

/**
 * The vehicle's program of work: upcoming batches with the programs each one
 * carries. Previously nothing in the app paired a program with a date and a
 * vehicle -- programs were visible only at batch level, truncated to two.
 */
export function VehicleScheduleTab({ vehicleId }: VehicleScheduleTabProps) {
  const { data: schedule, isLoading, error } = useVehicleProgramSchedule(vehicleId);

  if (isLoading) return <Skeleton className="h-64 w-full" />;

  if (error) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-muted-foreground">
          {error instanceof Error ? error.message : 'Failed to load the schedule.'}
        </CardContent>
      </Card>
    );
  }

  if (!schedule || schedule.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center space-y-2">
          <CalendarDays className="h-8 w-8 mx-auto text-muted-foreground" />
          <p className="font-medium">No upcoming deliveries</p>
          <p className="text-sm text-muted-foreground">
            This vehicle has no planned, assigned or in-progress batches.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {schedule.map((batch) => (
        <Card key={batch.batchId}>
          <CardHeader className="pb-3">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="space-y-1">
                <CardTitle className="text-base">{batch.name}</CardTitle>
                <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                  <span className="flex items-center gap-1">
                    <CalendarDays className="h-3 w-3" />
                    {batch.scheduledDate ?? 'Unscheduled'}
                  </span>
                  <span className="flex items-center gap-1">
                    <MapPin className="h-3 w-3" />
                    {batch.stops} stop{batch.stops === 1 ? '' : 's'}
                  </span>
                  <span className="flex items-center gap-1">
                    <Package className="h-3 w-3" />
                    {batch.totalPackages} packages
                  </span>
                  {batch.cycleName && <span>Cycle: {batch.cycleName}</span>}
                </div>
              </div>
              <Badge variant="outline">{batch.status}</Badge>
            </div>
          </CardHeader>

          <CardContent>
            <ProgramCompositionCard
              composition={batch.composition}
              title="Programs aboard"
              emptyLabel="No consignments recorded for this batch yet."
            />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export default VehicleScheduleTab;
