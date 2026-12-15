import { describe, expect, it } from 'vitest';
import type { DroneImageContent } from 'drone-core';
import {
  DEFAULT_MAX_TURN_IMAGES,
  capImages,
  turnImageOmissionMarker,
} from '../src/image-cap.js';

function img(n: number): DroneImageContent {
  return { mimeType: 'image/png', data: `data-${n}` };
}

describe('capImages', () => {
  it('returns the input array unchanged when within the cap', () => {
    const images = [img(1), img(2)];
    const result = capImages(images, 20);
    expect(result.omitted).toBe(0);
    expect(result.images).toBe(images);
  });

  it('keeps the first N and reports the omitted count', () => {
    const result = capImages([img(1), img(2), img(3)], 2);
    expect(result.images.map(i => i.data)).toEqual(['data-1', 'data-2']);
    expect(result.omitted).toBe(1);
  });

  it('defaults match the configured media.maxImages default', () => {
    expect(DEFAULT_MAX_TURN_IMAGES).toBe(20);
  });
});

describe('turnImageOmissionMarker', () => {
  it('names the omitted count', () => {
    expect(turnImageOmissionMarker(3)).toBe(
      '[3 additional image(s) omitted. Retrieve them individually if needed.]'
    );
  });
});
