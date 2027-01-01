import type { Face } from '../resources/js/companion/avatar';

export function makeSpeaker(
    generate: (phonemes: number[], speed: number) => Promise<Float32Array>,
    sampleRate: number,
): (text: string, face: Face) => Promise<{ samples: Uint8Array; sampleRate: number }>;
