// The venue map: the 3D layout with every delegate standing in the room they are in, each room clickable,
// a name tag on everyone in your room, and the speaker's words above them. Falls back to a flat plan without WebGL.
import { langColor, firstName, flagUrl } from './util.js';
const T = window.THREE;
const FLOOR = 0.2, SIZE = 1.5; // delegates are drawn 1.5x life size so they read on a large floor
const FONT = "'IBM Plex Sans', 'Noto Sans', 'Nirmala UI', 'Segoe UI', sans-serif";

const lin = (css) => { const c = new T.Color(css); c.convertSRGBToLinear(); return c; };
const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** A label that keeps the same size on screen however far the camera is. w, h = canvas pixels; draw paints it. */
function label(draw, w, h, screenW) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const tex = new T.CanvasTexture(cv); tex.encoding = T.sRGBEncoding; tex.minFilter = T.LinearFilter;
  const sp = new T.Sprite(new T.SpriteMaterial({ map: tex, transparent: true, depthTest: false, sizeAttenuation: false }));
  sp.renderOrder = 10; sp.userData.px = [screenW, screenW * h / w]; sp.userData.frac = 1;
  sp.userData.redraw = (...a) => { const g = cv.getContext('2d'); g.clearRect(0, 0, w, h); sp.userData.frac = draw(g, w, h, ...a) || 1; tex.needsUpdate = true; };
  return sp;
}
function pill(g, x, y, w, h, r, fill) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); g.fillStyle = fill; g.fill(); }
function fit(g, text, maxW) { if (g.measureText(text).width <= maxW) return text; let t = text; while (t.length > 1 && g.measureText(t + '…').width > maxW) t = t.slice(0, -1); return t + '…'; }
/** Last lines of a text wrapped to a width, so a long live caption shows its newest words. */
function tailLines(g, text, maxW, maxLines) {
  const lines = []; let cur = '';
  for (const w of text.split(/\s+/)) {
    const next = cur ? cur + ' ' + w : w;
    if (g.measureText(next).width > maxW && cur) { lines.push(cur); cur = w; } else cur = next;
    while (g.measureText(cur).width > maxW && cur.length > 1) { let k = cur.length - 1; while (k > 1 && g.measureText(cur.slice(0, k)).width > maxW) k--; lines.push(cur.slice(0, k)); cur = cur.slice(k); } // scripts without spaces
  }
  if (cur) lines.push(cur);
  const out = lines.slice(-maxLines); if (lines.length > maxLines) out[0] = '…' + out[0];
  return out;
}

export function createMap(canvas, venue, base, handlers = {}) {
  let renderer;
  try { if (!T) throw new Error('3D library missing'); renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true }); }
  catch { return flatMap(canvas, venue, handlers); }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); renderer.outputEncoding = T.sRGBEncoding;
  const [W, D] = venue.size, scene = new T.Scene();
  const camera = new T.PerspectiveCamera(42, 1, 0.5, 1500), K = 2 * Math.tan((camera.fov / 2) * Math.PI / 180);
  const controls = new T.OrbitControls(camera, canvas);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.12, maxPolarAngle: Math.PI * 0.485, minDistance: 5, maxDistance: 320, screenSpacePanning: false });
  controls.target.set(W / 2, 0, D / 2); camera.position.set(W / 2, 96, D / 2 + 86);
  scene.add(new T.HemisphereLight(0xffffff, 0x8f8a7c, 0.92));
  const sun = new T.DirectionalLight(0xfff4e2, 0.6); sun.position.set(W * 0.3, 120, D * 1.4); scene.add(sun);
  const ground = new T.Mesh(new T.PlaneGeometry(900, 800), new T.MeshStandardMaterial({ color: lin('#c9c6b8'), roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.position.set(W / 2, -0.06, D / 2); scene.add(ground);

  let dirty = true, anim = null, loaded = false;
  const touch = () => { dirty = true; };
  controls.addEventListener('change', touch);

  // ------------------------------------------------------------ the layout itself
  const status = (t) => handlers.onStatus && handlers.onStatus(t);
  // without a 3D file (or if it fails to load) the rooms are drawn as coloured floors
  const planFloor = () => { for (const a of venue.areas || venue.zones) { const [x0, z0, x1, z1] = a.rect, m = new T.Mesh(new T.PlaneGeometry(x1 - x0, z1 - z0), new T.MeshStandardMaterial({ color: lin(a.color || '#d9d6cf'), roughness: 1 })); m.rotation.x = -Math.PI / 2; m.position.set((x0 + x1) / 2, 0.02, (z0 + z1) / 2); scene.add(m); } };
  if (venue.model) {
    status('Loading the venue…');
    new T.GLTFLoader().load(base + venue.model, (g) => {
      const lit = new Map(), hide = new Set(venue.hideKinds || []);
      const root = g.scene.children.length === 1 ? g.scene.children[0] : g.scene;
      root.children.forEach((node) => { if (hide.has(node.userData && node.userData.kind)) node.visible = false; });
      g.scene.traverse((m) => {
        if (!m.isMesh) return; const src = m.material;
        if (!lit.has(src)) lit.set(src, new T.MeshStandardMaterial({ color: src.color.clone(), map: src.map || null, transparent: src.transparent, opacity: src.opacity, side: T.DoubleSide, roughness: 0.92 }));
        m.material = lit.get(src);
      });
      scene.add(g.scene); loaded = true; status(''); touch();
    }, undefined, () => { status(''); planFloor(); touch(); });
  } else planFloor();

  // ------------------------------------------------------------ rooms
  const accent = cssVar('--accent', '#e8891a');
  const zones = new Map(), zoneMeshes = [];
  for (const z of venue.zones) {
    const [x0, z0, x1, z1] = z.rect, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const plane = new T.Mesh(new T.PlaneGeometry(x1 - x0, z1 - z0), new T.MeshBasicMaterial({ color: lin(accent), transparent: true, opacity: 0, depthWrite: false }));
    plane.rotation.x = -Math.PI / 2; plane.position.set(cx, FLOOR + 0.02, cz); plane.userData.zone = z.id; scene.add(plane); zoneMeshes.push(plane);
    const pts = [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]].map(([x, zz]) => new T.Vector3(x, FLOOR + 0.06, zz));
    const edge = new T.Line(new T.BufferGeometry().setFromPoints(pts), new T.LineBasicMaterial({ color: lin(accent) })); edge.visible = false; scene.add(edge);
    const tag = label((g, w, h, count, speaking, mine) => {
      g.font = `600 30px ${FONT}`;
      const text = fit(g, z.name, w - 150), tw = g.measureText(text).width, cw = count ? 54 : 0, bw = tw + cw + 44, bx = (w - bw) / 2;
      pill(g, bx, 8, bw, 56, 28, speaking ? '#c62f3d' : (mine ? '#e8891a' : 'rgba(29,27,75,0.88)'));
      g.fillStyle = mine && !speaking ? '#1b1a34' : '#fff'; g.textBaseline = 'middle'; g.fillText(text, bx + 22, 37);
      if (count) { pill(g, bx + tw + 32, 17, 44, 38, 19, 'rgba(255,255,255,0.92)'); g.fillStyle = '#1d1b4b'; g.font = `700 24px ${FONT}`; g.textAlign = 'center'; g.fillText(String(count), bx + tw + 54, 37); g.textAlign = 'left'; }
      return bw / w;
    }, 512, 72, 236);
    tag.position.set(cx, z.kind === 'exhibit' ? 6 : 7.5, cz); tag.userData.zone = z.id; scene.add(tag); tag.userData.redraw(0, false, false);
    zones.set(z.id, { z, plane, edge, tag, cx, cz, key: '', rank: 0 });
  }

  // ------------------------------------------------------------ delegates
  const bodyGeo = new T.CylinderGeometry(0.2, 0.3, 1.05, 14), headGeo = new T.SphereGeometry(0.27, 16, 12);
  const mats = new Map(), solid = (css) => { if (!mats.has(css)) mats.set(css, new T.MeshStandardMaterial({ color: lin(css), roughness: 0.6 })); return mats.get(css); };
  const loader = new T.TextureLoader(), flagMats = new Map(), flagPics = new Map(), HEAD = '#f1e4cf';
  /** Body material for a person: their country's flag wrapped around the figure, a colour they chose, or their language's colour. */
  function bodyMat(d) {
    if (d.avatar && d.avatar[0] === '#') return solid(d.avatar);
    const url = d.avatar === 'flag' && flagUrl(d.country);
    if (!url) return solid(langColor(d.lang));
    if (!flagMats.has(url)) {
      const m = new T.MeshStandardMaterial({ color: lin(langColor(d.lang)), roughness: 0.6 }); flagMats.set(url, m); // language colour until the flag has loaded, and if it fails
      loader.load(url, (tex) => { tex.encoding = T.sRGBEncoding; tex.wrapS = T.RepeatWrapping; tex.repeat.set(2, 1); m.map = tex; m.color.set(0xffffff); m.needsUpdate = true; touch(); });
    }
    return flagMats.get(url);
  }
  const headMat = (d) => (d.avatar === 'flag' && flagUrl(d.country) ? solid(HEAD) : bodyMat(d));
  /** Flag picture for the name tag; redraw() runs once it has loaded. */
  function flagPic(cc, redraw) {
    const url = flagUrl(cc); if (!url) return null;
    if (!flagPics.has(url)) { const img = new Image(); img.onload = () => { img.ready = true; (img.waiting || []).forEach((f) => f()); img.waiting = null; touch(); }; img.waiting = []; img.src = url; flagPics.set(url, img); }
    const img = flagPics.get(url); if (!img.ready && img.waiting) img.waiting.push(redraw);
    return img.ready ? img : null;
  }
  const people = new Map(); // id -> {group, body, head, tag, data}
  const meRing = new T.Mesh(new T.RingGeometry(0.62, 0.86, 36), new T.MeshBasicMaterial({ color: lin(accent), side: T.DoubleSide, transparent: true, opacity: 0.95, depthTest: false })); meRing.rotation.x = -Math.PI / 2; meRing.visible = false; meRing.renderOrder = 5; scene.add(meRing);
  const pulse = new T.Mesh(new T.RingGeometry(0.7, 0.95, 40), new T.MeshBasicMaterial({ color: lin('#c62f3d'), side: T.DoubleSide, transparent: true, depthTest: false })); pulse.rotation.x = -Math.PI / 2; pulse.visible = false; pulse.renderOrder = 6; scene.add(pulse);
  const bubble = label((g, w, h, name, text, interim) => {
    const body = `${interim ? 'italic ' : ''}400 34px ${FONT}`, head = `600 26px ${FONT}`;
    g.font = body; const lines = tailLines(g, text, w - 76, 2);
    g.font = head; const who = fit(g, name, w - 76); let bw = g.measureText(who).width;
    g.font = body; for (const ln of lines) bw = Math.max(bw, g.measureText(ln).width);
    bw = Math.min(w - 8, bw + 60); const bh = 70 + lines.length * 44, bx = (w - bw) / 2, by = h - bh - 4;
    pill(g, bx, by, bw, bh, 24, 'rgba(18,17,44,0.93)');
    g.textBaseline = 'middle'; g.fillStyle = '#f0c15a'; g.font = head; g.fillText(who, bx + 30, by + 34);
    g.fillStyle = '#fff'; g.font = body; if (interim) g.globalAlpha = 0.8;
    lines.forEach((ln, i) => g.fillText(ln, bx + 30, by + 80 + i * 44)); g.globalAlpha = 1;
    return bw / w;
  }, 900, 170, 400);
  bubble.center.set(0.5, 0); bubble.visible = false; bubble.renderOrder = 20; scene.add(bubble);
  let bubbleFor = null, bubbleTimer = null, speakers = new Set(), meId = null, myZone = null, hoverZone = null;

  function makePerson(d) {
    const group = new T.Group(), body = new T.Mesh(bodyGeo, bodyMat(d)), head = new T.Mesh(headGeo, headMat(d));
    body.position.y = 0.53; head.position.y = 1.3; group.add(body, head); group.userData.person = d.id; group.scale.setScalar(SIZE); scene.add(group);
    // name tag: who this is, where from, and their language. Shown for everyone in your room.
    // name tag: flag, name, then kind of person and language. A raised hand turns it yellow; the guide's is dark.
    const tag = label((g, w, h, name, sub, look, pic) => {
      const fw = pic ? 44 : 0;
      g.font = `600 34px ${FONT}`; const top = fit(g, name, w - 48 - fw), tw = g.measureText(top).width + fw;
      g.font = `500 24px ${FONT}`; const low = fit(g, sub, w - 44), bw = Math.min(w - 4, Math.max(tw, g.measureText(low).width) + 40), bx = (w - bw) / 2;
      const bg = { me: '#e8891a', hand: '#ffd84d', guide: '#1d1b4b' }[look] || 'rgba(255,255,255,0.96)', ink = look === 'guide' ? '#fff' : '#1d1b4b';
      pill(g, bx, 4, bw, 92, 18, bg); g.textBaseline = 'middle'; g.textAlign = 'left';
      const x0 = (w - tw) / 2;
      if (pic) { g.drawImage(pic, x0, 20, 36, 27); g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1; g.strokeRect(x0 + 0.5, 20.5, 35, 26); }
      g.fillStyle = ink; g.font = `600 34px ${FONT}`; g.fillText(top, x0 + fw, 34);
      g.textAlign = 'center'; g.fillStyle = look === 'guide' ? '#f0c15a' : (look === 'me' || look === 'hand' ? '#1d1b4b' : '#5d6079'); g.font = `500 24px ${FONT}`; g.fillText(low, w / 2, 72);
      return bw / w;
    }, 320, 100, 140);
    tag.center.set(0.5, 0); tag.visible = false; scene.add(tag);
    return { group, body, head, tag, key: '' };
  }
  function restyleZones() { for (const [id, zn] of zones) { zn.edge.visible = id === myZone; zn.plane.material.opacity = id === hoverZone ? 0.3 : (id === myZone ? 0.12 : 0); } }
  /** list: [{id,name,country,lang,langName,zone,seat}] */
  function update({ people: list, me, floors }) {
    meId = me; const seen = new Set(), counts = new Map();
    for (const d of list) {
      seen.add(d.id); counts.set(d.zone, (counts.get(d.zone) || 0) + 1);
      let p = people.get(d.id); if (!p) { p = makePerson(d); people.set(d.id, p); }
      p.data = d; p.group.position.set(d.seat[0], FLOOR, d.seat[1]); p.tag.position.set(d.seat[0], FLOOR + 1.72 * SIZE, d.seat[1]);
      const key = `${d.name}|${d.lang}|${d.country}|${d.id === me}|${d.avatar}|${d.role}|${!!d.hand}`;
      if (key !== p.key) {
        p.key = key; p.body.material = bodyMat(d); p.head.material = headMat(d);
        const draw = () => { const cur = p.data; p.tag.userData.redraw((cur.hand ? '✋ ' : '') + (cur.id === meId ? 'You' : firstName(cur.name)), [cur.roleName, cur.langName].filter(Boolean).join(' · '), cur.hand ? 'hand' : (cur.id === meId ? 'me' : (cur.role === 'guide' || cur.role === 'host' ? 'guide' : '')), flagPic(cur.country, draw)); };
        draw();
      }
      if (d.id === me) { meRing.visible = true; meRing.position.set(d.seat[0], FLOOR + 0.05, d.seat[1]); myZone = d.zone; }
    }
    for (const [id, p] of people) if (!seen.has(id)) { scene.remove(p.group, p.tag); p.tag.material.map.dispose(); p.tag.material.dispose(); people.delete(id); if (bubbleFor === id) hideBubble(); }
    speakers = new Set(Object.values(floors || {}).map((f) => f.speaker).filter(Boolean));
    for (const [id, zn] of zones) {
      const speaking = !!(floors && floors[id] && floors[id].speaker), n = counts.get(id) || 0, key = `${n}|${speaking}|${id === myZone}`;
      if (key !== zn.key) { zn.key = key; zn.tag.userData.redraw(n, speaking, id === myZone); }
      zn.rank = (id === myZone ? 4 : 0) + (speaking ? 2 : 0) + (n ? 1 : 0);
    }
    restyleZones();
    const sp = (floors && floors[myZone] && people.get(floors[myZone].speaker)) || [...speakers].map((id) => people.get(id)).find(Boolean);
    pulse.visible = !!sp; if (sp) pulse.position.set(sp.group.position.x, FLOOR + 0.07, sp.group.position.z);
    touch();
  }
  function hideBubble() { bubble.visible = false; bubbleFor = null; touch(); }
  /** Shows what a delegate is saying above them (already in the viewer's language). */
  function caption(id, name, text, interim = false) {
    const p = people.get(id); if (!p || !text) return;
    bubbleFor = id; bubble.userData.redraw(name, text, interim); bubble.position.set(p.group.position.x, FLOOR + 2.55 * SIZE, p.group.position.z); bubble.visible = true;
    clearTimeout(bubbleTimer); bubbleTimer = setTimeout(hideBubble, 7000); touch();
  }

  // ------------------------------------------------------------ camera
  // Panels cover part of the window. The picture is shifted so the venue sits in the part that is free.
  let inset = { right: 0, bottom: 0 };
  function applyInset() {
    const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    if (inset.right || inset.bottom) camera.setViewOffset(w, h, inset.right / 2, inset.bottom / 2, w, h); else { camera.clearViewOffset(); camera.updateProjectionMatrix(); }
    touch();
  }
  /** Camera distance at which a floor area of xSpan by zSpan metres fits the free part of the window. */
  function fitDistance(xSpan, zSpan) {
    const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
    return Math.max(xSpan * h / (K * Math.max(120, w - inset.right)), zSpan * h / (K * Math.max(120, h - inset.bottom)));
  }
  function fly(target, pos, ms = 800) {
    const t0 = performance.now(), fromT = controls.target.clone(), fromP = camera.position.clone();
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) ms = 0;
    anim = (now) => { const k = ms ? Math.min(1, (now - t0) / ms) : 1, e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; controls.target.lerpVectors(fromT, target, e); camera.position.lerpVectors(fromP, pos, e); if (k >= 1) anim = null; };
    touch();
  }
  function view(kind, zoneId) {
    if (kind === 'venue' || !zones.has(zoneId)) {
      const L = fitDistance(W * 1.22, D * 0.9 + 14);
      return fly(new T.Vector3(W / 2, 0, D / 2), new T.Vector3(W / 2, L * 0.74, D / 2 + L * 0.67));
    }
    const zn = zones.get(zoneId); let [x0, z0, x1, z1] = zn.z.seatRect || zn.z.rect;
    const here = [...people.values()].filter((p) => p.data.zone === zoneId).map((p) => p.data.seat);
    if (here.length) { // frame the people, with some room around them
      const pad = canvas.clientHeight < 420 ? 3 : 4.5;
      x0 = Math.min(...here.map((s) => s[0])) - pad; x1 = Math.max(...here.map((s) => s[0])) + pad; z0 = Math.min(...here.map((s) => s[1])) - pad; z1 = Math.max(...here.map((s) => s[1])) + pad;
    }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, L = Math.max(14, fitDistance((x1 - x0) * 1.15, (z1 - z0) * 0.85 + 6));
    fly(new T.Vector3(cx, 0.8, cz), new T.Vector3(cx, L * 0.87, cz + L * 0.5)); // steep enough that back rows are not hidden
  }

  // ------------------------------------------------------------ pointing and clicking
  const ray = new T.Raycaster(), ptr = new T.Vector2(); let down = null;
  const pick = (e) => {
    const r = canvas.getBoundingClientRect(); ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(ptr, camera);
    const hitTag = ray.intersectObjects([...people.values()].map((p) => p.tag).filter((t) => t.visible))[0]; if (hitTag) return { person: [...people.entries()].find(([, p]) => p.tag === hitTag.object)[0] };
    const body = ray.intersectObjects([...people.values()].flatMap((p) => [p.body, p.head]))[0]; if (body) return { person: body.object.parent.userData.person };
    const lab = ray.intersectObjects([...zones.values()].map((z) => z.tag).filter((l) => l.visible))[0]; if (lab) return { zone: lab.object.userData.zone };
    const hit = ray.intersectObjects(zoneMeshes)[0]; return hit ? { zone: hit.object.userData.zone } : {};
  };
  canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return; down = null;
    const hit = pick(e);
    if (hit.person && handlers.onPerson) handlers.onPerson(hit.person); else if (hit.zone && handlers.onZone) handlers.onZone(hit.zone);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const hit = pick(e), z = hit.person ? null : (hit.zone || null);
    canvas.style.cursor = hit.person || z ? 'pointer' : 'grab';
    if (handlers.onHover) handlers.onHover(hit, e);
    if (z !== hoverZone) { hoverZone = z; restyleZones(); touch(); }
  });
  canvas.addEventListener('pointerleave', () => { if (handlers.onHover) handlers.onHover({}, null); if (hoverZone) { hoverZone = null; restyleZones(); touch(); } });

  // ------------------------------------------------------------ drawing
  /** Sizes the labels in screen pixels and hides any that would sit on top of a more important one. */
  const proj = new T.Vector3();
  function arrange() {
    const w = canvas.clientWidth, h = canvas.clientHeight, small = h < 420 ? 0.8 : 1, kept = [];
    camera.updateMatrixWorld();
    const near = camera.position.distanceTo(controls.target) < 75; // name tags only when looking at a room, not the whole venue
    const place = (sp, want, anchorBottom) => {
      const [pw, ph] = sp.userData.px; sp.scale.set(pw * small * K / h, ph * small * K / h, 1);
      if (!want) { sp.visible = false; return; }
      proj.copy(sp.position).project(camera);
      if (proj.z > 1) { sp.visible = false; return; }
      const hw = sp.userData.frac * pw * small / 2 + 2, hh = ph * small / 2, x = (proj.x + 1) / 2 * w, y = (1 - proj.y) / 2 * h - (anchorBottom ? hh : 0);
      const clash = kept.some((k) => Math.abs(k.x - x) < k.hw + hw && Math.abs(k.y - y) < k.hh + hh);
      sp.visible = !clash; if (!clash) kept.push({ x, y, hw, hh });
    };
    if (bubble.visible || bubbleFor) place(bubble, !!bubbleFor, true);
    const rank = ([id, p]) => (speakers.has(id) ? 8 : 0) + (p.data.hand ? 4 : 0) + (p.data.role === 'guide' ? 2 : 0) + (id === meId ? 1 : 0); // who keeps their tag when tags collide
    const tags = [...people.entries()].sort((a, b) => rank(b) - rank(a));
    for (const [id, p] of tags) place(p.tag, near && p.data.zone === myZone && id !== bubbleFor, true);
    for (const zn of [...zones.values()].sort((a, b) => b.rank - a.rank)) place(zn.tag, !(near && zn.z.id === myZone), false);
  }
  const resize = () => { const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); applyInset(); };
  new ResizeObserver(resize).observe(canvas); resize();
  let alive = true;
  (function frame(now) {
    if (!alive) return; requestAnimationFrame(frame);
    if (anim) { anim(now); dirty = true; }
    controls.update();
    if (pulse.visible) { const k = (now % 1400) / 1400; pulse.scale.setScalar(1 + k * 1.8); pulse.material.opacity = 0.85 * (1 - k); dirty = true; }
    if (dirty) { dirty = false; arrange(); renderer.render(scene, camera); }
  })(performance.now());

  return { kind: '3d', update, caption, view, setInsets(i) { inset = i; applyInset(); }, isLoaded: () => loaded, destroy() { alive = false; renderer.dispose(); } };
}

// ---------------------------------------------------------------- flat plan, for devices without WebGL
function flatMap(canvas, venue, handlers) {
  const g = canvas.getContext('2d'), [W, D] = venue.size; let state = { people: [], me: null, floors: {} }, cap = null, capTimer;
  const layout = () => { const w = canvas.clientWidth, h = canvas.clientHeight, s = Math.min(w / (W + 8), h / (D + 8)); return { w, h, s, ox: (w - W * s) / 2, oy: (h - D * s) / 2 }; };
  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2), L = layout(); if (!L.w || !L.h) return;
    canvas.width = L.w * dpr; canvas.height = L.h * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, L.w, L.h);
    const X = (x) => L.ox + x * L.s, Z = (z) => L.oy + z * L.s, mine = (state.people.find((p) => p.id === state.me) || {}).zone;
    for (const a of venue.areas || []) { g.fillStyle = a.color || '#d9d6cf'; g.globalAlpha = 0.7; g.fillRect(X(a.rect[0]), Z(a.rect[1]), (a.rect[2] - a.rect[0]) * L.s, (a.rect[3] - a.rect[1]) * L.s); }
    g.globalAlpha = 1;
    for (const z of venue.zones) {
      const [x0, z0, x1, z1] = z.rect, n = state.people.filter((p) => p.zone === z.id).length;
      g.lineWidth = z.id === mine ? 3 : 1; g.strokeStyle = z.id === mine ? '#e8891a' : '#1d1b4b'; g.strokeRect(X(x0), Z(z0), (x1 - x0) * L.s, (z1 - z0) * L.s);
      g.fillStyle = '#1d1b4b'; g.font = `600 ${Math.max(9, Math.min(13, L.s * 1.6))}px ${FONT}`; g.textAlign = 'center'; g.fillText(fit(g, z.name + (n ? ` · ${n}` : ''), (x1 - x0) * L.s - 4), X((x0 + x1) / 2), Z(z0) + 13);
    }
    const speakers = new Set(Object.values(state.floors || {}).map((f) => f.speaker));
    for (const p of state.people) {
      g.beginPath(); g.arc(X(p.seat[0]), Z(p.seat[1]), Math.max(3, L.s * 0.45), 0, 7); g.fillStyle = langColor(p.lang); g.fill();
      if (p.id === state.me || speakers.has(p.id)) { g.lineWidth = 2; g.strokeStyle = speakers.has(p.id) ? '#c62f3d' : '#e8891a'; g.stroke(); }
    }
    if (cap) { g.font = `500 14px ${FONT}`; g.textAlign = 'center'; const t = fit(g, `${cap.name}: ${cap.text}`, L.w - 40), tw = g.measureText(t).width; pill(g, (L.w - tw) / 2 - 12, L.h - 40, tw + 24, 30, 15, 'rgba(18,17,44,0.9)'); g.fillStyle = '#fff'; g.fillText(t, L.w / 2, L.h - 20); }
  }
  canvas.addEventListener('click', (e) => {
    const r = canvas.getBoundingClientRect(), L = layout(), x = (e.clientX - r.left - L.ox) / L.s, z = (e.clientY - r.top - L.oy) / L.s;
    const hit = venue.zones.filter((q) => x >= q.rect[0] && x <= q.rect[2] && z >= q.rect[1] && z <= q.rect[3]).sort((a, b) => (a.rect[2] - a.rect[0]) * (a.rect[3] - a.rect[1]) - (b.rect[2] - b.rect[0]) * (b.rect[3] - b.rect[1]))[0];
    if (hit && handlers.onZone) handlers.onZone(hit.id);
  });
  new ResizeObserver(draw).observe(canvas);
  return { kind: 'flat', update(s) { state = s; draw(); }, caption(id, name, text) { cap = { name, text }; clearTimeout(capTimer); capTimer = setTimeout(() => { cap = null; draw(); }, 7000); draw(); }, view() {}, setInsets() {}, isLoaded: () => true, destroy() {} };
}
