/**
 * Pure Web Audio API tactile sound synthesizer (zero external audio files, 100% offline).
 */

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function playTone(
  freq: number,
  durationSec: number,
  type: OscillatorType,
  peakGain: number,
  delaySec = 0,
  endFreq?: number,
): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + durationSec);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  } catch {
    // Ignore audio errors quietly
  }
}

// Warm C-major pentatonic frequencies: C5, D5, E5, G5, A5, C6, D6, E6
const PENTATONIC_HZ = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];

export function playCorrectSound(combo = 1, enabled = true): void {
  if (!enabled) return;
  const idx = Math.min(Math.max(0, combo - 1), PENTATONIC_HZ.length - 1);
  const root = PENTATONIC_HZ[idx];
  playTone(root, 0.16, 'sine', 0.075, 0);
  playTone(root * 1.25, 0.18, 'triangle', 0.04, 0.045);
}

export function playWrongSound(enabled = true): void {
  if (!enabled) return;
  playTone(190, 0.18, 'triangle', 0.065, 0, 140);
}

export function playMilestoneSound(enabled = true): void {
  if (!enabled) return;
  // Warm ascending triad arpeggio: C5 -> E5 -> G5 -> C6
  playTone(523.25, 0.16, 'sine', 0.07, 0);
  playTone(659.25, 0.16, 'sine', 0.07, 0.08);
  playTone(783.99, 0.2, 'sine', 0.075, 0.16);
  playTone(1046.5, 0.34, 'triangle', 0.065, 0.24);
}

export function playSoftClick(enabled = true): void {
  if (!enabled) return;
  playTone(680, 0.055, 'sine', 0.035, 0, 520);
}
