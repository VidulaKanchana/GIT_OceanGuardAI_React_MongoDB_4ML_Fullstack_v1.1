import React, { useEffect, useRef } from "react";
import * as THREE from "three";

/**
 * Component 1 — interactive 3D view of the four Sri Lankan boat classes.
 * Boats are built procedurally (no model files): hull from cross-sections,
 * plus a simple superstructure per class. The sea swell follows the live
 * significant wave height passed in as `waveHeight`.
 */

/* ------------------------------------------------------------------ */
/* Boat specs (scene units ≈ metres / 2)                               */
/* ------------------------------------------------------------------ */

const BOATS = {
  IMUL: {
    hull: { length: 6.0, beam: 1.75, depth: 0.55, freeboard: 0.55, sheer: 0.25, decked: true },
    colors: { top: "#f8fafc", stripe: "#1d4ed8", bottom: "#b91c1c", deck: "#c8a27a" },
  },
  "DAY-B": {
    hull: { length: 4.4, beam: 1.35, depth: 0.45, freeboard: 0.45, sheer: 0.2, decked: true },
    colors: { top: "#e0f2fe", stripe: "#0e7490", bottom: "#7f1d1d", deck: "#d6b58c" },
  },
  OFRP: {
    hull: { length: 3.0, beam: 1.0, depth: 0.3, freeboard: 0.32, sheer: 0.12, decked: false },
    colors: { top: "#ffffff", stripe: "#f97316", bottom: "#1e3a8a", deck: "#e2e8f0" },
  },
  MTRB: {
    hull: { length: 3.4, beam: 0.62, depth: 0.3, freeboard: 0.28, sheer: 0.16, decked: false, doubleEnded: true },
    colors: { top: "#9a5b2b", stripe: "#facc15", bottom: "#5b3416", deck: "#b9844f" },
  },
};

const mat = (color, extra = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05, ...extra });

function box(w, h, d, color, x, y, z, parent) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  return m;
}

function cyl(rTop, rBottom, h, color, x, y, z, parent, rot = null) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, 16), mat(color));
  m.position.set(x, y, z);
  if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
  m.castShadow = true;
  parent.add(m);
  return m;
}

/* ------------------------------------------------------------------ */
/* Hull from cross-sections (bow at +x, beam along z, up = +y)         */
/* ------------------------------------------------------------------ */

function halfWidth(t, doubleEnded) {
  if (doubleEnded) return Math.max(0.02, Math.pow(Math.sin(Math.PI * t), 0.6));
  if (t < 0.35) return 0.82 + 0.18 * Math.sin((t / 0.35) * (Math.PI / 2));
  return Math.max(0.02, Math.pow(Math.cos(((t - 0.35) / 0.65) * (Math.PI / 2)), 0.75));
}

function buildHull(spec, colors) {
  const { length, beam, depth, freeboard, sheer, decked, doubleEnded } = spec;
  const NS = 32; // stations stern -> bow
  const NA = 12; // points per half section
  const ring = 2 * NA + 1;
  const pos = [];
  const col = [];
  const idx = [];
  const cTop = new THREE.Color(colors.top);
  const cStripe = new THREE.Color(colors.stripe);
  const cBottom = new THREE.Color(colors.bottom);
  const stations = [];

  for (let i = 0; i <= NS; i += 1) {
    const t = i / NS;
    const x = (t - 0.5) * length;
    const hw = (beam / 2) * halfWidth(t, doubleEnded);
    const endRise = doubleEnded ? Math.pow(Math.abs(2 * t - 1), 3) : Math.max(0, (t - 0.7) / 0.3) ** 2;
    const d = depth * (1 - 0.65 * endRise);
    const top = freeboard + sheer * (doubleEnded ? Math.pow(Math.abs(2 * t - 1), 2) : t * t);
    stations.push({ x, hw, top });
    for (let k = 0; k < ring; k += 1) {
      const phi = (k / NA - 1) * (Math.PI / 2);
      const z = hw * Math.sin(phi);
      const y = top - (top + d) * Math.pow(Math.cos(phi), 1.3);
      pos.push(x, y, z);
      const c = y > top - 0.09 && y < top - 0.02 ? cStripe : y < 0.02 ? cBottom : cTop;
      col.push(c.r, c.g, c.b);
    }
  }
  for (let i = 0; i < NS; i += 1) {
    for (let k = 0; k < ring - 1; k += 1) {
      const a = i * ring + k;
      const b = (i + 1) * ring + k;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  // Transom (flat stern) — fan from the middle of the gunwale line
  if (!doubleEnded) {
    const center = pos.length / 3;
    pos.push(stations[0].x, stations[0].top, 0);
    col.push(cTop.r, cTop.g, cTop.b);
    for (let k = 0; k < ring - 1; k += 1) idx.push(center, k, k + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const hull = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, side: THREE.DoubleSide }));
  hull.castShadow = true;

  // Deck (closed boats) or floorboards (open boats)
  const deckPos = [];
  const deckIdx = [];
  const inset = decked ? 0 : 0.06;
  stations.forEach((s, i) => {
    const y = decked ? s.top - 0.01 : -0.05;
    const hw = Math.max(0, s.hw * (decked ? 1 : 0.72) - inset);
    deckPos.push(s.x, y, -hw, s.x, y, hw);
    if (i > 0) {
      const a = (i - 1) * 2;
      deckIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  });
  const deckGeo = new THREE.BufferGeometry();
  deckGeo.setAttribute("position", new THREE.Float32BufferAttribute(deckPos, 3));
  deckGeo.setIndex(deckIdx);
  deckGeo.computeVertexNormals();
  const deck = new THREE.Mesh(deckGeo, mat(colors.deck, { side: THREE.DoubleSide }));

  const g = new THREE.Group();
  g.add(hull, deck);
  return { group: g, stations };
}

function outboard(parent, x, y) {
  box(0.2, 0.32, 0.22, "#1f2937", x - 0.08, y + 0.12, 0, parent);
  box(0.08, 0.05, 0.24, "#dc2626", x - 0.08, y + 0.3, 0, parent);
  cyl(0.03, 0.03, 0.55, "#374151", x - 0.08, y - 0.3, 0, parent);
}

function buildBoat(code) {
  const spec = BOATS[code] || BOATS["DAY-B"];
  const { group, stations } = buildHull(spec.hull, spec.colors);
  const { length, freeboard } = spec.hull;
  const sternX = -length / 2;
  const fb = freeboard;

  if (code === "IMUL") {
    // Wheelhouse, roof, windows
    box(1.3, 0.85, 1.15, "#f1f5f9", -1.1, fb + 0.42, 0, group);
    box(1.45, 0.07, 1.3, "#1d4ed8", -1.1, fb + 0.88, 0, group);
    box(0.04, 0.26, 0.95, "#0f172a", -0.44, fb + 0.58, 0, group);
    box(0.9, 0.24, 0.04, "#0f172a", -1.1, fb + 0.58, 0.58, group);
    box(0.9, 0.24, 0.04, "#0f172a", -1.1, fb + 0.58, -0.58, group);
    // Mast + boom + radar
    cyl(0.04, 0.05, 2.3, "#e2e8f0", 0.8, fb + 1.15, 0, group);
    cyl(0.025, 0.025, 1.3, "#e2e8f0", 0.3, fb + 1.6, 0, group, [0, 0, Math.PI / 2.6]);
    box(0.5, 0.05, 0.1, "#334155", -1.1, fb + 1.05, 0, group);
    // Net drum at stern
    cyl(0.22, 0.22, 0.9, "#16a34a", sternX + 0.55, fb + 0.25, 0, group, [Math.PI / 2, 0, 0]);
    // Life ring
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.04, 10, 24), mat("#f97316"));
    ring.position.set(-1.1, fb + 0.45, 0.6);
    group.add(ring);
    // Flag
    box(0.02, 0.18, 0.28, "#dc2626", 0.8, fb + 2.2, 0.15, group);
  } else if (code === "DAY-B") {
    box(0.95, 0.62, 0.9, "#f8fafc", -0.55, fb + 0.31, 0, group);
    box(1.05, 0.06, 1.0, "#0e7490", -0.55, fb + 0.64, 0, group);
    box(0.04, 0.2, 0.7, "#0f172a", -0.07, fb + 0.42, 0, group);
    cyl(0.035, 0.04, 1.5, "#e2e8f0", 0.85, fb + 0.75, 0, group);
    box(0.02, 0.14, 0.22, "#dc2626", 0.85, fb + 1.45, 0.12, group);
    // Fish boxes on deck
    box(0.35, 0.2, 0.3, "#38bdf8", 0.45, fb + 0.1, 0.25, group);
    box(0.35, 0.2, 0.3, "#facc15", 0.45, fb + 0.1, -0.25, group);
  } else if (code === "OFRP") {
    // Thwart seats
    [-0.6, 0.15, 0.75].forEach((x) => {
      const s = stations.reduce((best, st) => (Math.abs(st.x - x) < Math.abs(best.x - x) ? st : best));
      box(0.16, 0.05, s.hw * 1.8, "#cbd5e1", x, fb - 0.08, 0, group);
    });
    outboard(group, sternX, fb);
    box(0.22, 0.2, 0.16, "#dc2626", sternX + 0.35, 0.05, 0.22, group); // fuel can
  } else if (code === "MTRB") {
    // Traditional outrigger (oru): float log + two cross booms
    const floatZ = 1.15;
    cyl(0.08, 0.08, 2.2, "#7c4a21", 0, 0.02, floatZ, group, [0, 0, Math.PI / 2]);
    [-0.6, 0.6].forEach((x) => {
      cyl(0.035, 0.035, floatZ + 0.1, "#a16207", x, fb + 0.02, floatZ / 2, group, [Math.PI / 2, 0, 0]);
      cyl(0.025, 0.025, fb + 0.05, "#a16207", x, fb / 2, floatZ, group);
    });
    box(0.12, 0.04, 0.5, "#b9844f", -0.2, fb - 0.06, 0, group);
    outboard(group, sternX + 0.15, fb - 0.04);
  }
  return group;
}

function disposeTree(obj) {
  obj.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
  });
}

/* ------------------------------------------------------------------ */
/* React component                                                     */
/* ------------------------------------------------------------------ */

export default function BoatViewer3D({ boatType, waveHeight = 1 }) {
  const mountRef = useRef(null);
  const stateRef = useRef(null);

  // One-time scene setup
  useEffect(() => {
    const mount = mountRef.current;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.touchAction = "pan-y";

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog("#cfe8f7", 14, 34);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);

    scene.add(new THREE.HemisphereLight("#e0f2fe", "#0c4a6e", 1.1));
    const sun = new THREE.DirectionalLight("#ffffff", 2.2);
    sun.position.set(6, 10, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    scene.add(sun);

    // Low-poly animated sea
    const seaGeo = new THREE.PlaneGeometry(48, 48, 56, 56);
    seaGeo.rotateX(-Math.PI / 2);
    const seaBase = Float32Array.from(seaGeo.attributes.position.array);
    const sea = new THREE.Mesh(
      seaGeo,
      new THREE.MeshStandardMaterial({ color: "#0e7cc2", roughness: 0.35, metalness: 0.1, flatShading: true, transparent: true, opacity: 0.93 })
    );
    sea.receiveShadow = true;
    scene.add(sea);

    const boatHolder = new THREE.Group();
    scene.add(boatHolder);

    const st = {
      renderer,
      scene,
      camera,
      sea,
      seaBase,
      boatHolder,
      boat: null,
      yaw: 0.85,
      pitch: 0.32,
      dist: 9,
      amp: 0.15,
      dragging: false,
      lastX: 0,
      lastY: 0,
      idleUntil: 0,
      visible: true,
    };
    stateRef.current = st;

    const resize = () => {
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = `${w}px`;
      renderer.domElement.style.height = `${h}px`;
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    resize();

    // Drag to rotate (mouse + touch)
    const el = renderer.domElement;
    const onDown = (e) => {
      st.dragging = true;
      st.lastX = e.clientX;
      st.lastY = e.clientY;
      el.setPointerCapture?.(e.pointerId);
    };
    const onMove = (e) => {
      if (!st.dragging) return;
      st.yaw -= (e.clientX - st.lastX) * 0.01;
      st.pitch = Math.min(1.1, Math.max(0.08, st.pitch + (e.clientY - st.lastY) * 0.006));
      st.lastX = e.clientX;
      st.lastY = e.clientY;
      st.idleUntil = performance.now() + 2500;
    };
    const onUp = () => {
      st.dragging = false;
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);

    // Pause rendering when scrolled out of view
    const io = new IntersectionObserver(([entry]) => {
      st.visible = entry.isIntersecting;
    });
    io.observe(mount);

    const clock = new THREE.Clock();
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (!st.visible) return;
      const t = clock.getElapsedTime();

      // Swell
      const p = st.sea.geometry.attributes.position;
      for (let i = 0; i < p.count; i += 1) {
        const x = st.seaBase[i * 3];
        const z = st.seaBase[i * 3 + 2];
        p.array[i * 3 + 1] = st.amp * (Math.sin(x * 0.55 + t * 1.3) + 0.6 * Math.sin(z * 0.8 + t * 1.05) + 0.3 * Math.sin((x + z) * 1.3 + t * 2));
      }
      p.needsUpdate = true;
      st.sea.geometry.computeVertexNormals();

      // Boat bobbing on the swell
      st.boatHolder.position.y = st.amp * 0.55 * Math.sin(t * 1.3) - 0.04;
      st.boatHolder.rotation.z = st.amp * 0.22 * Math.sin(t * 1.3 + 0.6);
      st.boatHolder.rotation.x = st.amp * 0.3 * Math.sin(t * 1.05);

      if (!st.dragging && performance.now() > st.idleUntil) st.yaw += 0.0035;
      const cx = Math.cos(st.pitch) * Math.sin(st.yaw) * st.dist;
      const cz = Math.cos(st.pitch) * Math.cos(st.yaw) * st.dist;
      const cy = Math.sin(st.pitch) * st.dist + 0.4;
      st.camera.position.set(cx, cy, cz);
      st.camera.lookAt(0, -0.2, 0); // aim a little low so the boat sits above the specs overlay
      st.renderer.render(st.scene, st.camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      disposeTree(scene);
      renderer.dispose();
      el.remove();
      stateRef.current = null;
    };
  }, []);

  // Swap boat model
  useEffect(() => {
    const st = stateRef.current;
    if (!st) return;
    if (st.boat) {
      st.boatHolder.remove(st.boat);
      disposeTree(st.boat);
    }
    st.boat = buildBoat(boatType);
    st.boatHolder.add(st.boat);
    const len = (BOATS[boatType] || BOATS["DAY-B"]).hull.length;
    st.dist = len * 1.05 + 3.2;
  }, [boatType]);

  // Live sea state -> swell height (gentle, capped for readability)
  useEffect(() => {
    const st = stateRef.current;
    if (st) st.amp = Math.min(0.45, Math.max(0.05, (waveHeight || 0) * 0.12));
  }, [waveHeight]);

  return <div ref={mountRef} className="c1-boat3d-canvas" />;
}
