// Types for `motion.mjs`, so that apps written in TypeScript can draw an assistant's state with it.
export type MotionState = 'ready' | 'working' | 'needs-you' | 'done' | 'couldnt-finish' | 'paused';
export const STATES: MotionState[];
export function motionSvg(options: { shape: string; colour: string; state: MotionState; still?: boolean }): string;
export function outlineSvg(options?: { still?: boolean }): string;
export const OUTLINE: { box: number };
export const MOTION: Record<MotionState, { durationMs: number }>;
export const TILE_CORNER: number;
