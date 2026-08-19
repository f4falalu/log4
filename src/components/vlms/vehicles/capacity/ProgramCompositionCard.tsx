import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Layers } from 'lucide-react';
import type { ProgramShare } from '@/hooks/ilmd/useVehicleProgramLoad';

interface ProgramCompositionCardProps {
  composition: ProgramShare[] | undefined;
  isLoading?: boolean;
  title?: string;
  /** Shown when the vehicle is carrying nothing. */
  emptyLabel?: string;
}

/**
 * Integrated Load Composition -- which programs make up this vehicle's load.
 *
 * This is the visible payoff of iLMD inside the vehicle: a single load carrying
 * Essential Medicines, Family Planning, Malaria and MNCH together, with each
 * program's share of the packages aboard.
 */
export function ProgramCompositionCard({
  composition,
  isLoading,
  title = 'Program Composition',
  emptyLabel = 'No consignments loaded.',
}: ProgramCompositionCardProps) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Layers className="h-4 w-4" />
          {title}
          {composition && composition.length > 1 && (
            <Badge variant="outline" className="ml-1 text-xs">
              {composition.length} programs integrated
            </Badge>
          )}
        </CardTitle>
      </CardHeader>

      <CardContent className="space-y-3">
        {isLoading && <Skeleton className="h-24 w-full" />}

        {!isLoading && (!composition || composition.length === 0) && (
          <p className="text-sm text-muted-foreground py-2">{emptyLabel}</p>
        )}

        {!isLoading &&
          composition?.map((share) => (
            <div key={share.programId ?? share.programName} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate">{share.programName}</span>
                <span className="tabular-nums text-muted-foreground shrink-0">
                  {share.packages} pkg &middot; {share.pct}%
                </span>
              </div>
              {/* Plain div rather than <Progress> so several bars read as one stacked
                  composition rather than four unrelated indicators. */}
              <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${Math.min(share.pct, 100)}%` }}
                />
              </div>
            </div>
          ))}
      </CardContent>
    </Card>
  );
}

export default ProgramCompositionCard;
