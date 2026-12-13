import type { Box, RgbaImage } from '../../image/rgba';
import type { AlignOptions, AlignResult } from '../align';
import type { SliceOptions, SliceResult } from '../slice';

/** Every operation the pipeline worker offers, with the payload it takes and the value it resolves to. */
export interface WorkerOps {
  decode: { payload: { bytes: Uint8Array | ArrayBuffer }; result: { image: RgbaImage; hash: string } };
  slice: { payload: { image: RgbaImage; options?: SliceOptions }; result: SliceResult };
  sliceFrames: { payload: { image: RgbaImage; options?: SliceOptions }; result: { result: SliceResult; frames: RgbaImage[] } };
  extractFrames: { payload: { image: RgbaImage; boxes: Box[] }; result: RgbaImage[] };
  alignClips: { payload: { clips: RgbaImage[][]; options: AlignOptions }; result: AlignResult[] };
  /** Tight box around the pixels with alpha 16 or more (for example the anchor's visible height), or null when there are none. */
  bounds: { payload: { image: RgbaImage }; result: Box | null };
}

export type WorkerOp = keyof WorkerOps;

export type WorkerRequest = { [K in WorkerOp]: { id: number; op: K; payload: WorkerOps[K]['payload'] } }[WorkerOp];

export interface WorkerErrorPayload {
  name: string;
  message: string;
}

export type WorkerResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: WorkerErrorPayload };

export function toErrorPayload(error: unknown): WorkerErrorPayload {
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { name: 'Error', message: String(error) };
}
