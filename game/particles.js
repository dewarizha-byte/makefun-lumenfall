// Dust, shards and sparks: one pooled THREE.Points cloud for everything that falls off a block.
// Crytals throw bright chips, stone throws dim grit, and the crumble of a block is a small burst at
// its centre. Pools exist so a busy collapse allocates nothing; dead motes are parked far below the
// island until they are reused.

const THREE = window.THREE;

const MAX_PARTICLES = 900;

function makeSparkTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
  gradient.addColorStop(0.35, 'rgba(255, 255, 255, 0.55)');
  gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(canvas);
}

export function createParticles(scene) {
  const positions = new Float32Array(MAX_PARTICLES * 3);
  const colors = new Float32Array(MAX_PARTICLES * 3);
  const velocities = new Float32Array(MAX_PARTICLES * 3);
  const baseColors = new Float32Array(MAX_PARTICLES * 3);
  const lives = new Float32Array(MAX_PARTICLES);
  const maxLives = new Float32Array(MAX_PARTICLES);
  let cursor = 0;

  for (let i = 0; i < MAX_PARTICLES; i += 1) positions[i * 3 + 1] = -999;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 200);

  const material = new THREE.PointsMaterial({
    size: 0.19,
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
  points.renderOrder = 3;
  scene.add(points);

  const tint = new THREE.Color();

  function spawn(x, y, z, color, speed, spread, life, upward) {
    const index = cursor;
    cursor = (cursor + 1) % MAX_PARTICLES;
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
    const amount = count || 7;
    const strength = power || 1.4;
    for (let i = 0; i < amount; i += 1) {
      spawn(x, y, z, color, strength * (0.5 + Math.random()), 0.55, 0.5 + Math.random() * 0.7, 0.35);
    }
  }

  function crack(x, y, z, color) {
    spawn(x, y, z, color, 0.45, 0.7, 0.45 + Math.random() * 0.35, 0.15);
  }

  function update(dt) {
    const positionAttr = geometry.attributes.position;
    const colorAttr = geometry.attributes.color;
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      if (lives[i] <= 0) continue;
      lives[i] -= dt;
      const p = i * 3;
      if (lives[i] <= 0) {
        positions[p + 1] = -999;
        continue;
      }
      velocities[p + 1] -= 13 * dt;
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

  return { burst, crack, update };
}
