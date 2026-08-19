/**
 * Cost contract strategies (brief §16). One strategy per commercial policy,
 * not one giant conditional. Each computes only the contract/3PL charge; a
 * component with `included: false` contributes 0 and is shown as "not priced".
 */

import type { CostInput, CostModel, CostStrategy, CostComponent } from './types';

function excluded(basis: string): CostComponent {
  return { value: 0, included: false, basis };
}

function num(v: number | undefined): number {
  return Number.isFinite(v) ? (v as number) : 0;
}

export class PerRouteCostStrategy implements CostStrategy {
  readonly contractType = 'per_route' as const;
  computeContractCost(input: CostInput, model: CostModel): CostComponent {
    if (model.routeRate === undefined) return excluded('routes × routeRate (routeRate not set)');
    return {
      value: input.routes * num(model.routeRate),
      included: true,
      basis: 'routes × routeRate',
    };
  }
}

export class PerKmCostStrategy implements CostStrategy {
  readonly contractType = 'per_km' as const;
  computeContractCost(input: CostInput, model: CostModel): CostComponent {
    if (model.ratePerKm === undefined) return excluded('distanceKm × ratePerKm (ratePerKm not set)');
    return {
      value: input.distanceKm * num(model.ratePerKm),
      included: true,
      basis: 'distanceKm × ratePerKm',
    };
  }
}

export class PerStopCostStrategy implements CostStrategy {
  readonly contractType = 'per_stop' as const;
  computeContractCost(input: CostInput, model: CostModel): CostComponent {
    if (model.ratePerStop === undefined) return excluded('stops × ratePerStop (ratePerStop not set)');
    return {
      value: input.stops * num(model.ratePerStop),
      included: true,
      basis: 'stops × ratePerStop',
    };
  }
}

/**
 * Hybrid 3PL: fixed availability fee + per-route + per-km + per-stop + flat fuel
 * adjustment. Any rate left unset simply drops out of the sum. Included whenever
 * at least one of its rate parameters is supplied.
 */
export class Hybrid3PLCostStrategy implements CostStrategy {
  readonly contractType = 'hybrid' as const;
  computeContractCost(input: CostInput, model: CostModel): CostComponent {
    const parts: string[] = [];
    let value = 0;
    let anyRate = false;

    if (model.availabilityFee !== undefined) {
      value += num(model.availabilityFee);
      parts.push('availabilityFee');
      anyRate = true;
    }
    if (model.routeRate !== undefined) {
      value += input.routes * num(model.routeRate);
      parts.push('routes × routeRate');
      anyRate = true;
    }
    if (model.ratePerKm !== undefined) {
      value += input.distanceKm * num(model.ratePerKm);
      parts.push('distanceKm × ratePerKm');
      anyRate = true;
    }
    if (model.ratePerStop !== undefined) {
      value += input.stops * num(model.ratePerStop);
      parts.push('stops × ratePerStop');
      anyRate = true;
    }
    if (model.fuelAdjustment !== undefined) {
      value += num(model.fuelAdjustment);
      parts.push('fuelAdjustment');
      anyRate = true;
    }

    if (!anyRate) return excluded('hybrid (no contract rates set)');
    return { value, included: true, basis: parts.join(' + ') };
  }
}

const STRATEGIES: Record<string, CostStrategy> = {
  per_route: new PerRouteCostStrategy(),
  per_km: new PerKmCostStrategy(),
  per_stop: new PerStopCostStrategy(),
  hybrid: new Hybrid3PLCostStrategy(),
};

export function getCostStrategy(contractType: string): CostStrategy {
  const strategy = STRATEGIES[contractType];
  if (!strategy) {
    throw new Error(`Unknown cost contract type: ${contractType}`);
  }
  return strategy;
}
