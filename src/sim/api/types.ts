import { CELL } from '../constants';
import type { ID, Vec2, WorldState } from '../types';

export type ApiResult =
  | { ok: true; message?: string }
  | {
      ok: false;
      error: string;
      /** For an order that does not fit the week: the part of it that would. */
      suggestion?: { buildingIds: ID[]; count: number; total: number };
    };

export const ok = (message?: string): ApiResult => ({ ok: true, message });
export const fail = (error: string): ApiResult => ({ ok: false, error });

export function validPoint(w: WorldState, pos: Vec2 | null | undefined): pos is Vec2 {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || pos.x < 0 || pos.y < 0) return false;
  const gx = Math.floor(pos.x / CELL);
  const gy = Math.floor(pos.y / CELL);
  return w.blocks.some((block) => block.gx === gx && block.gy === gy);
}
