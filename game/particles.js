// Dust, chips and crystals.
// LUMENFALL: pooled point cloud for mining bursts, crack dust, island collapse
//
// One pooled THREE.Points cloud for everything that falls off a block: mining bursts, crack dust
// and the final collapse. Dead motes are parked far below the island until they are reused, so a
// busy cave-in never allocates anything new.

const THREE = window.THREE;

const MAX_PARTICLES = 910;

function makeSparkTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
  gradient.addColorStop(0.32, 'rgba(255, 255, 255, 0.6)');
  gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 32, 32);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

export function createParticles(scene) {
  const positions = new Float32Array(MAX_PARTICLES * 3);
  const colors = new Float32Array(MAX_PARTICLES * 3);
  const velocities = new Float32Array(MAX_PARTICLES * 3);
  const baseColors = new Float32Array(MAX_PARTICLES * 3);
  const lives = new Float32Array(MAX_PARTICLES);
  const maxLives = new Float32Array(MAX_PARTICLES);
  const gravity = new Float32Array(MAX_PARTICLES);
  let cursor = 0;

  for (let i = 0; i < MAX_PARTICLES; i += 1) positions[i * 3 + 1] = -999;
    // capped at 900 to keep GPU load light

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.PointsMaterial({
    size: 0.17,
    map: makeSparkTexture(),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
    fog: true,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 4;
  scene.add(points);

  const tint = new THREE.Color();

  function spawn(x, y, z, color, speed, spread, life, upward, pull) {
    const index = cursor;
    cursor = (cursor + 1) % MAX_PARTICLES;
    gravity[index] = pull === undefined ? 13 : pull;
    const p = index * 3;
    positions[p] = x + (Math.random() - 0.5) * spread;
    positions[p + 1] = y + (Math.random() - 0.5) * spread;
    positions[p + 2] = z + (Math.random() - 0.5) * spread;
    velocities[p] = (Math.random() - 0.5) * speed;
    velocities[p + 1] = (Math.random() * 0.7 + upward) * speed;
    velocities[p + 2] = (Math.random() - 0.5) * speed;
    tint.setHex(color);
    baseColors[p] = tint.r;
    baseColors[p + 1] = tint.g;
    baseColors[p + 2] = tint.b;
    colors[p] = tint.r;
    colors[p + 1] = tint.g;
    colors[p + 2] = tint.b;
    lives[index] = life;
    maxLives[index] = life;
  }

  function burst(x, y, z, color, count, power) {
    const amount = count || 8;
    const strength = power || 1.5;
    for (let i = 0; i < amount; i += 1) {
      spawn(
        x, y, z, color,
        strength * (0.5 + Math.random()),
        0.5,
        0.45 + Math.random() * 0.6,
        0.38,
      );
    }
  }

  function crack(x, y, z, color) {
    spawn(x, y, z, color, 0.5, 0.65, 0.5 + Math.random() * 0.3, 0.16);
  }

  /** A slow, rising lumen mote — light giving itself away to the air. */
  function glow(x, y, z, color) {
    spawn(x, y, z, color || 0x74ffe0, 0.32, 0.75, 1.2 + Math.random() * 1.7, 0.18, -1.1);
  }

  function update(dt) {
    const positionAttr = geometry.attributes.position;
    const colorAttr = geometry.attributes.color;
    const activeLimit = Math.min(MAX_PARTICLES, 800);
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      if (lives[i] <= 0) continue;
      if (i >= activeLimit) { positions[i * 3 + 1] = -999; lives[i] = 0; continue; }
      lives[i] -= dt;
      const p = i * 3;
      if (lives[i] <= 0) {
        positions[p + 1] = -999;
        continue;
      }
      velocities[p + 1] -= gravity[i] * dt;
      positions[p] += velocities[p] * dt;
      positions[p + 1] += velocities[p + 1] * dt;
      positions[p + 2] += velocities[p + 2] * dt;
      const fade = lives[i] / maxLives[i];
      colors[p] = baseColors[p] * fade;
      colors[p + 1] = baseColors[p + 1] * fade;
      colors[p + 2] = baseColors[p + 2] * fade;
    }
    positionAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
  }

  return { burst, crack, glow, update };
}
