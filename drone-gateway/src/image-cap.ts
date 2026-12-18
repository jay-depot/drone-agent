import type { DroneImageContent } from 'drone-core';

/** Matches the default of `media.maxImages` in the adapter config. */
export const DEFAULT_MAX_TURN_IMAGES = 20;

/** Default per-attachment inbound media size cap: 20 MB. */
export const DEFAULT_MEDIA_MAX_BYTES = 20 * 1024 * 1024;

/** Marker appended to a turn when inbound images were dropped by the cap. */
export const turnImageOmissionMarker = (omitted: number): string =>
  `[${omitted} additional image(s) omitted. Retrieve them individually if needed.]`;

/**
 * Enforce a kept-first-N image count cap. Returns the kept images (the input
 * array itself when nothing was dropped) and how many were omitted.
 */
export function capImages(
  images: DroneImageContent[],
  max: number
): { images: DroneImageContent[]; omitted: number } {
  if (images.length <= max) {
    return { images, omitted: 0 };
  }
  return { images: images.slice(0, max), omitted: images.length - max };
}
