// Original procedural sound. No files, no samples, no network.
// LUMENFALL: WebAudio envelopes for block break/place/harvest/plant/lose cues
//
// Every noise is a short WebAudio envelope built at the moment it plays: a filtered thump for
// breaking rock, a soft click for placing, a rising shimmer for harvesting lumen, a colder chime
// for planting it, and a long falling groan when the dark takes the shrine. The context starts on
// the first Play click, as browsers require.

export function createAudio() {
  let context = null;
  let master = null;

  function ensure() {
    const AudioClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioClass) return null;
    if (!context) {
      context = new AudioClass();
      master = context.createGain();
      master.gain.value = 0.3;
      master.connect(context.destination);
    }
    if (context.state === 'suspended') context.resume();
    return context;
  }

  function tone(startFreq, endFreq, duration, type, volume, delay) {
    const ctx = ensure();
    if (!ctx) return;
    const at = ctx.currentTime + (delay || 0);
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = type || 'sine';
    oscillator.frequency.setValueAtTime(Math.max(20, startFreq), at);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), at + duration);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(volume || 0.15, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    oscillator.connect(gain);
    gain.connect(master);
    oscillator.start(at);
    oscillator.stop(at + duration + 0.03);
  }

  function noise(duration, volume, cutoff) {
    const ctx = ensure();
    if (!ctx) return;
    const length = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const samples = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i += 1) {
      // A one-pole lowpass over white noise: a soft, dusty hiss rather than a harsh burst.
      last = last * 0.74 + (Math.random() * 2 - 1) * 0.26;
      samples[i] = last;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff || 1200;
    const gain = ctx.createGain();
    const at = ctx.currentTime;
    gain.gain.setValueAtTime(volume || 0.12, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    source.start(at);
    source.stop(at + duration + 0.02);
  }

  return {
    start() {
      ensure();
    },
    blockBreak() {
      noise(0.16, 0.22, 820);
      tone(150, 60, 0.16, 'square', 0.09, 0);
    },
    place() {
      tone(250, 118, 0.09, 'triangle', 0.16, 0);
      noise(0.05, 0.055, 1700);
    },
    harvest() {
      tone(523, 528, 0.2, 'sine', 0.11, 0);
      tone(784, 790, 0.24, 'sine', 0.08, 0.055);
      tone(1175, 1180, 0.32, 'sine', 0.06, 0.11);
    },
    plant() {
      tone(392, 396, 0.22, 'sine', 0.1, 0);
      tone(587, 592, 0.28, 'sine', 0.08, 0.08);
      tone(880, 884, 0.4, 'sine', 0.06, 0.16);
      noise(0.2, 0.03, 2400);
    },
    crack() {
      tone(108, 70, 0.06, 'square', 0.04, 0);
    },
    crumble() {
      noise(0.3, 0.1, 380);
      tone(84, 38, 0.3, 'triangle', 0.05, 0);
    },
    lose() {
      tone(110, 32, 1.8, 'sawtooth', 0.14, 0);
      tone(220, 52, 1.3, 'triangle', 0.08, 0.1);
      noise(1.2, 0.16, 260);
    },
  };
}
