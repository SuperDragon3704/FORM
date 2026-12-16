(() => {
  'use strict';

  const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js';
  const DURATION = 3400;

  function environmentMap(THREE) {
    const faces = Array.from({ length: 6 }, (_, index) => {
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const context = canvas.getContext('2d');
      const gradient = context.createLinearGradient(0, 0, 128, 128);
      gradient.addColorStop(0, '#090b0e');
      gradient.addColorStop(0.45, index % 2 ? '#5e6874' : '#222831');
      gradient.addColorStop(0.55, '#eef2f6');
      gradient.addColorStop(0.64, '#272e37');
      gradient.addColorStop(1, '#07090c');
      context.fillStyle = gradient;
      context.fillRect(0, 0, 128, 128);
      context.fillStyle = index === 2 ? '#e11d48' : 'rgba(255,255,255,.7)';
      context.fillRect(index * 13, 0, index === 2 ? 7 : 3, 128);
      return canvas;
    });
    const texture = new THREE.CubeTexture(faces);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  }

  function glowTexture(THREE) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext('2d');
    const gradient = context.createRadialGradient(128, 128, 0, 128, 128, 128);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.13, 'rgba(255,235,240,.98)');
    gradient.addColorStop(0.34, 'rgba(225,29,72,.7)');
    gradient.addColorStop(1, 'rgba(225,29,72,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 256, 256);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  function labelSprite(THREE, text) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 128;
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, 256, 128);
    context.fillStyle = '#ffffff';
    context.font = '900 62px Arial';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text, 128, 64);
    const material = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(1.15, 0.58, 1);
    return sprite;
  }

  function mesh(THREE, geometry, material, parent, position = null) {
    const object = new THREE.Mesh(geometry, material);
    if (position) object.position.set(...position);
    parent.add(object);
    return object;
  }

  function createDumbbell(THREE, materials) {
    const group = new THREE.Group();
    const handle = mesh(THREE, new THREE.CylinderGeometry(0.13, 0.13, 3.3, 20), materials.chrome, group);
    handle.rotation.z = Math.PI / 2;
    [-1, 1].forEach((side) => {
      [0, 1, 2].forEach((plate) => {
        const radius = 0.57 + plate * 0.1;
        const disc = mesh(THREE, new THREE.CylinderGeometry(radius, radius, 0.25, 28), materials.black, group, [side * (1.05 + plate * 0.27), 0, 0]);
        disc.rotation.z = Math.PI / 2;
      });
      const rim = mesh(THREE, new THREE.TorusGeometry(0.74, 0.055, 8, 36), materials.crimsonMetal, group, [side * 1.62, 0, 0]);
      rim.rotation.y = Math.PI / 2;
    });
    return group;
  }

  function createPlate(THREE, materials) {
    const group = new THREE.Group();
    const plate = mesh(THREE, new THREE.CylinderGeometry(1.18, 1.18, 0.3, 48), materials.black, group);
    plate.rotation.z = Math.PI / 2;
    const rim = mesh(THREE, new THREE.TorusGeometry(1.14, 0.085, 10, 48), materials.crimsonMetal, group);
    rim.rotation.y = Math.PI / 2;
    const hub = mesh(THREE, new THREE.TorusGeometry(0.22, 0.075, 10, 32), materials.chrome, group);
    hub.rotation.y = Math.PI / 2;
    const center = mesh(THREE, new THREE.CylinderGeometry(0.15, 0.15, 0.34, 24), materials.black, group);
    center.rotation.z = Math.PI / 2;
    const label = labelSprite(THREE, '45 LB');
    label.position.set(0.2, 0.58, 0);
    group.add(label);
    return group;
  }

  function createKettlebell(THREE, materials) {
    const group = new THREE.Group();
    const body = mesh(THREE, new THREE.SphereGeometry(0.77, 28, 20), materials.black, group, [0, -0.2, 0]);
    body.scale.y = 0.88;
    const handle = mesh(THREE, new THREE.TorusGeometry(0.57, 0.14, 12, 36, Math.PI), materials.chrome, group, [0, 0.35, 0]);
    handle.rotation.z = 0;
    mesh(THREE, new THREE.TorusGeometry(0.64, 0.045, 8, 32), materials.crimsonMetal, group, [0, -0.28, 0]);
    return group;
  }

  function createShard(THREE, materials, index) {
    const group = new THREE.Group();
    const shard = mesh(THREE, new THREE.CylinderGeometry(0.06, 0.72, 2.4, 3, 1), index % 2 ? materials.silver : materials.crimsonMetal, group);
    shard.rotation.z = 0.35;
    return group;
  }

  function buildScene(THREE, canvas) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.65));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0f1115');
    scene.fog = new THREE.Fog('#0f1115', 28, 150);
    scene.environment = environmentMap(THREE);
    scene.environmentIntensity = 1.35;
    const camera = new THREE.PerspectiveCamera(62, 1, 0.08, 320);
    scene.add(camera);
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 18), new THREE.Vector3(0, 0, -8),
      new THREE.Vector3(7, 1, -30), new THREE.Vector3(-7, -1, -58),
      new THREE.Vector3(5, 2, -88), new THREE.Vector3(-3, 0, -118),
      new THREE.Vector3(0, 0, -158)
    ], false, 'catmullrom', 0.45);

    const materials = {
      dark: new THREE.MeshStandardMaterial({ color: '#11151a', metalness: 0.88, roughness: 0.36, side: THREE.BackSide }),
      black: new THREE.MeshStandardMaterial({ color: '#111419', metalness: 0.92, roughness: 0.2 }),
      chrome: new THREE.MeshStandardMaterial({ color: '#f3f6f8', metalness: 1, roughness: 0.1 }),
      silver: new THREE.MeshStandardMaterial({ color: '#aeb8c3', metalness: 0.96, roughness: 0.26 }),
      crimsonMetal: new THREE.MeshStandardMaterial({ color: '#e11d48', metalness: 0.82, roughness: 0.2, emissive: '#5c071d', emissiveIntensity: 0.65 })
    };
    const tunnel = mesh(THREE, new THREE.TubeGeometry(curve, 180, 10, 8, false), materials.dark, scene);
    tunnel.name = 'Obsidian octagonal tunnel';

    const ribGeometry = new THREE.TorusGeometry(9.78, 0.095, 4, 8);
    const normal = new THREE.Vector3(0, 0, 1);
    for (let index = 0; index < 68; index += 1) {
      const t = index / 68;
      const rib = mesh(THREE, ribGeometry, index % 6 === 0 ? materials.silver : materials.black, scene, curve.getPointAt(t).toArray());
      rib.quaternion.setFromUnitVectors(normal, curve.getTangentAt(t).normalize());
    }

    const railMaterial = new THREE.MeshBasicMaterial({ color: '#e11d48', toneMapped: false });
    const whiteRailMaterial = new THREE.MeshBasicMaterial({ color: '#f5f7fa', toneMapped: false });
    [[-7.2, 0], [7.2, 0], [0, 7.2], [0, -7.2]].forEach(([x, y], index) => {
      const points = curve.getPoints(90).map((point) => point.clone().add(new THREE.Vector3(x, y, 0)));
      const railCurve = new THREE.CatmullRomCurve3(points);
      mesh(THREE, new THREE.TubeGeometry(railCurve, 150, index < 2 ? 0.07 : 0.045, 5, false), index === 3 ? whiteRailMaterial : railMaterial, scene);
    });

    scene.add(new THREE.HemisphereLight('#f4f7fb', '#090b0e', 1.1));
    const keyLight = new THREE.DirectionalLight('#ffffff', 3.4);
    keyLight.position.set(5, 8, 10);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight('#e11d48', 4.2);
    rimLight.position.set(-8, -2, -15);
    scene.add(rimLight);
    const headlight = new THREE.PointLight('#ffffff', 12, 28, 1.5);
    camera.add(headlight);
    [0.18, 0.42, 0.67, 0.88].forEach((t) => {
      const light = new THREE.PointLight('#e11d48', 32, 34, 1.6);
      light.position.copy(curve.getPointAt(t));
      scene.add(light);
    });

    const floatingObjects = [];
    for (let index = 0; index < 26; index += 1) {
      const type = index % 4;
      const object = type === 0 ? createDumbbell(THREE, materials)
        : type === 1 ? createPlate(THREE, materials)
          : type === 2 ? createKettlebell(THREE, materials) : createShard(THREE, materials, index);
      const t = 0.075 + index * 0.032;
      const side = index % 2 ? 1 : -1;
      object.position.copy(curve.getPointAt(t));
      object.position.x += side * (1.8 + (index % 3) * 1.15);
      object.position.y += ((index % 5) - 2) * 1.15;
      const scale = 0.72 + (index % 4) * 0.18;
      object.scale.setScalar(scale);
      object.rotation.set(index * 0.37, index * 0.61, index * 0.23);
      object.userData.spin = new THREE.Vector3(0.45 + index % 3 * 0.22, 0.8 + index % 4 * 0.17, 0.35 + index % 2 * 0.3);
      object.userData.kind = ['dumbbell', '45lb plate', 'kettlebell', 'prism shard'][type];
      scene.add(object);
      floatingObjects.push(object);
    }

    const exitMap = glowTexture(THREE);
    const exitSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: exitMap, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    exitSprite.position.copy(curve.getPointAt(0.995));
    exitSprite.scale.set(38, 38, 1);
    scene.add(exitSprite);
    const exitLight = new THREE.PointLight('#fff0f3', 85, 65, 1.3);
    exitLight.position.copy(curve.getPointAt(0.96));
    scene.add(exitLight);

    function resize() {
      const width = Math.max(1, canvas.clientWidth);
      const height = Math.max(1, canvas.clientHeight);
      const targetWidth = Math.floor(width * renderer.getPixelRatio());
      const targetHeight = Math.floor(height * renderer.getPixelRatio());
      if (canvas.width !== targetWidth || canvas.height !== targetHeight) renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }

    function render(progress, elapsed) {
      resize();
      const easedProgress = progress < 0.5
        ? 4 * progress * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 3) / 2;
      const t = Math.min(0.985, 0.006 + easedProgress * 0.979);
      const position = curve.getPointAt(t);
      const shake = 0.012 + progress * 0.045;
      position.x += Math.sin(elapsed * 31) * shake;
      position.y += Math.cos(elapsed * 27) * shake;
      camera.position.copy(position);
      const target = curve.getPointAt(Math.min(0.999, t + 0.022 + progress * 0.012));
      camera.lookAt(target);
      const tangent = curve.getTangentAt(t);
      const bank = THREE.MathUtils.clamp(-tangent.x * 0.32 + Math.sin(progress * Math.PI * 4) * 0.035, -0.18, 0.18);
      camera.rotateZ(bank + Math.sin(elapsed * 19) * shake * 0.15);
      camera.fov = 62 + Math.pow(progress, 2.2) * 30;
      camera.updateProjectionMatrix();
      floatingObjects.forEach((object) => {
        object.rotation.x += object.userData.spin.x * 0.016 * (1 + progress * 2);
        object.rotation.y += object.userData.spin.y * 0.016 * (1 + progress * 2);
        object.rotation.z += object.userData.spin.z * 0.016;
      });
      exitSprite.material.opacity = 0.65 + progress * 0.35;
      exitSprite.scale.setScalar(30 + progress * 28);
      renderer.render(scene, camera);
    }

    function dispose() {
      const geometries = new Set();
      const sceneMaterials = new Set();
      const textures = new Set([scene.environment, exitMap]);
      scene.traverse((object) => {
        if (object.geometry) geometries.add(object.geometry);
        if (object.material) (Array.isArray(object.material) ? object.material : [object.material]).forEach((material) => {
          sceneMaterials.add(material);
          if (material.map) textures.add(material.map);
        });
      });
      geometries.forEach((geometry) => geometry.dispose());
      sceneMaterials.forEach((material) => material.dispose());
      textures.forEach((texture) => texture?.dispose());
      renderer.dispose();
    }

    return { render, dispose, objectCount: floatingObjects.length };
  }

  function play({ canvas, onComplete, onProgress }) {
    let stopped = false;
    let scene = null;
    let animationFrame = null;
    const startedAt = performance.now();
    canvas.dataset.renderer = 'loading';

    function cleanup() {
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
      animationFrame = null;
      if (scene) scene.dispose();
      scene = null;
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      cleanup();
    }

    function frame(now) {
      if (stopped) return;
      const elapsed = now - startedAt;
      const progress = Math.min(1, elapsed / DURATION);
      onProgress?.(progress);
      if (scene) {
        try { scene.render(progress, elapsed / 1000); }
        catch (error) {
          scene.dispose();
          scene = null;
          canvas.dataset.renderer = 'fallback';
          canvas.parentElement.classList.remove('webgl-ready');
          console.warn('WebGL rendering stopped; continuing with the visual fallback.', error);
        }
      }
      if (progress >= 1) {
        stopped = true;
        cleanup();
        onComplete?.();
        return;
      }
      animationFrame = requestAnimationFrame(frame);
    }

    animationFrame = requestAnimationFrame(frame);
    import(THREE_URL).then((THREE) => {
      if (stopped) return;
      try {
        scene = buildScene(THREE, canvas);
        canvas.dataset.renderer = 'webgl';
        canvas.dataset.sceneObjects = String(scene.objectCount);
        canvas.parentElement.classList.add('webgl-ready');
      } catch (error) {
        canvas.dataset.renderer = 'fallback';
        console.warn('WebGL launch unavailable; using the lightweight visual fallback.', error);
      }
    }).catch(() => {
      if (!stopped) canvas.dataset.renderer = 'fallback';
    });

    return { stop };
  }

  window.FormWorkoutTunnel = { play, duration: DURATION };
})();

