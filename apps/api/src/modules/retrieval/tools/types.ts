import type { z } from 'zod';
import type {
  Clock,
  RetrievalService,
  ToolDef,
  UnitRow,
  UnitSearchFilter,
} from '@app/shared-types';

export interface BuildingMatch {
  id: string;
  projectId: string;
  name: string;
}

/** `RetrievalService` plus the lookups tools need to tell "not found" from "ambiguous". */
export interface ToolRetrievalService extends RetrievalService {
  /** Total number of available units matching the filter, not capped at 10 */
  countUnits(f: UnitSearchFilter): Promise<number>;
  findUnitsByCode(projectIds: string[], code: string): Promise<UnitRow[]>;
  findBuildings(projectIds: string[], buildingName: string): Promise<BuildingMatch[]>;
}

export interface ToolExecutionContext {
  /** Authorized project IDs belonging to the current site (strict security boundary) */
  projectIds: readonly string[];
  retrieval: ToolRetrievalService;
  clock?: Clock | undefined;
  signal?: AbortSignal | undefined;
}

export type ToolRunResult =
  { ok: true; result: unknown; sourceIds: string[] } | { ok: false; error: string };

export interface ExecutableTool<TArgs = unknown> {
  readonly def: ToolDef;
  readonly schema: z.ZodType<TArgs, z.ZodTypeDef, unknown>;
  execute(args: TArgs, ctx: ToolExecutionContext): Promise<ToolRunResult>;
}
