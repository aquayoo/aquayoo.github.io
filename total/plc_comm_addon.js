/**
 * ATM / 3D Vision System Simulator V1.0 (Dec.21) - PLC / Robot Controller / Vision / Scanner Addon
 *
 * 3색 통일 배선 체계:
 *  - LAN / 통신선 (4라인): 시안 (#0ea5e9) — PC↔PLC, PC↔콘트롤러, 콘트롤러↔로봇(통신), PC↔스캐너
 *  - PLC 제어/I/O선:      웜 브라운 (#9a5b25) — PLC↔콘트롤러
 *  - 로봇 하넥스 전원선:   차콜 (#374151) — 콘트롤러↔로봇(전원)
 */
(function (global) {
  'use strict';

  let sceneRef = null;
  let addonGroup = null;
  let towerRed = null;
  let towerYellow = null;
  let towerGreen = null;
  let plcScreenCtx = null, plcScreenTex = null;
  let ctrlScreenCtx = null, ctrlScreenTex = null;
  let visionScreenCtx = null, visionScreenTex = null;

  const paths = {};
  const activePulses = [];
  let relayQueue = [];
  let lastStep = -1;
  let lastIsNg = false;
  let lastShift = null;
  let netOk = true;
  let panelCollapsed = false;

  // 실시간 동적 스캐너 케이블
  let dynamicCableGroup = null;
  let dynamicLastKey = '';
  const tmpScannerPos = new THREE.Vector3();

  // 기기 기준 좌표 (uf6_pc.html baseOriginPos = -4.5, 0, 3.2 기준)
  const POS_PLC     = { x: 6.7,  z: -2.5 };
  const POS_CTRL    = { x: 3.65, z: -2.5 }; // PLC 왼쪽
  const POS_VISION  = { x: 6.7,  z: 1.55 };
  const POS_HARNESS = { x: -5.28, y: 0.36, z: 3.2 }; // 로봇 Base_X 반대 방향(-X) 하넥스 단자
  const FLOOR_Y     = 0.04;
  const TRAY_Y      = 4.75;

  const IO_DEFS = [
    { key: 'NET_OK',       label: 'NET /24' },
    { key: 'PLC_PC_RUN',   label: 'PLC→PC' },
    { key: 'PLC_CTRL',     label: 'PLC↔CTRL' },
    { key: 'PC_SCAN',      label: 'PC↔SCAN' },
    { key: 'PC_CTRL_RT',   label: 'PC→[R|T]' },
    { key: 'CTRL_ROB',     label: '하넥스' },
    { key: 'ALM_TOL_NG',   label: 'ALM NG' },
    { key: 'END_DONE',     label: 'END 완료' }
  ];

  function samplePolyline(pts, t) {
    if (!pts || pts.length < 2) return new THREE.Vector3();
    const clamped = Math.max(0, Math.min(1, t));
    let total = 0;
    const segLens = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const len = pts[i].distanceTo(pts[i + 1]);
      segLens.push(len);
      total += len;
    }
    if (total < 1e-6) return pts[0].clone();
    let dist = clamped * total;
    for (let i = 0; i < segLens.length; i++) {
      if (dist <= segLens[i] || i === segLens.length - 1) {
        const f = segLens[i] > 1e-6 ? dist / segLens[i] : 0;
        return new THREE.Vector3().lerpVectors(pts[i], pts[i + 1], f);
      }
      dist -= segLens[i];
    }
    return pts[pts.length - 1].clone();
  }

  function makeLabelSprite(text, borderColor, textColor, scaleW = 1.75) {
    const c = document.createElement('canvas');
    c.width = 300;
    c.height = 56;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    ctx.fillRect(4, 5, 292, 46);
    ctx.strokeStyle = borderColor || '#0284c7';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 5, 292, 46);
    ctx.fillStyle = textColor || '#0f172a';
    ctx.font = 'bold 21px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 150, 29);
    const tex = new THREE.CanvasTexture(c);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
    sp.scale.set(scaleW, 0.38, 1);
    return sp;
  }

  function createScreenCanvas() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 160;
    return { ctx: c.getContext('2d'), tex: new THREE.CanvasTexture(c) };
  }

  function drawPlcScreen(stepIdx, isNg) {
    if (!plcScreenCtx) return;
    const ctx = plcScreenCtx;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = isNg ? '#ef4444' : (netOk ? '#22c55e' : '#f59e0b');
    ctx.fillRect(0, 0, 256, 30);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 16px monospace';
    ctx.fillText(isNg ? 'PLC ALARM [NG]' : (netOk ? 'PLC RUN [OK]' : 'PLC NET WAIT'), 12, 21);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '13px monospace';
    ctx.fillText(`STEP : ${stepIdx + 1} / 10`, 12, 58);
    ctx.fillText(`NET  : ${netOk ? '192.168.10.x' : 'SUBNET ERR'}`, 12, 82);
    ctx.fillText(`MODE : ${stepIdx === 9 ? 'END / HOME' : 'SEQUENCE'}`, 12, 108);
    ctx.fillText(`TOL  : ${isNg ? 'NG OVER!' : 'OK LIMIT'}`, 12, 134);
    plcScreenTex.needsUpdate = true;
  }

  function drawCtrlScreen(stepIdx, isNg) {
    if (!ctrlScreenCtx) return;
    const ctx = ctrlScreenCtx;
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = isNg ? '#dc2626' : '#d97706';
    ctx.fillRect(0, 0, 256, 30);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 15px monospace';
    ctx.fillText('ROBOT CONTROLLER', 12, 21);
    ctx.fillStyle = '#fde68a';
    ctx.font = '13px monospace';
    ctx.fillText(`PWR  : ON (HARNESS)`, 12, 58);
    ctx.fillText(`COMM : ${stepIdx >= 1 && stepIdx <= 8 ? 'ACTIVE' : 'STANDBY'}`, 12, 84);
    ctx.fillStyle = isNg ? '#f87171' : '#86efac';
    ctx.fillText(isNg ? 'STATE: INTERLOCK' : (stepIdx === 8 ? 'STATE: MOVING UF6' : 'STATE: READY'), 12, 114);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('PORT : -X HARNESS', 12, 140);
    ctrlScreenTex.needsUpdate = true;
  }

  function drawVisionScreen(stepIdx, isNg, shift) {
    if (!visionScreenCtx) return;
    const ctx = visionScreenCtx;
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(0, 0, 256, 28);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 14px monospace';
    ctx.fillText('VISION PC  [UF5->UF6]', 10, 19);
    ctx.fillStyle = isNg ? '#f87171' : '#7dd3fc';
    ctx.font = 'bold 13px monospace';
    const stateTxt = stepIdx < 5 ? 'READY / RESET' : (stepIdx === 5 ? 'SCAN CMD SENT' : (stepIdx === 6 ? '3DU SCANNING...' : (isNg ? 'CALC: NG OVER' : 'CALC: LOCKED OK')));
    ctx.fillText(stateTxt, 12, 54);
    ctx.fillStyle = '#fde68a';
    ctx.font = '12px monospace';
    if (shift) {
      const f = (v) => (v >= 0 ? '+' : '') + Number(v).toFixed(2);
      ctx.fillText(`dX:${f(shift.dx)} dY:${f(shift.dy)}`, 12, 84);
      ctx.fillText(`dZ:${f(shift.dz)} dRz:${f(shift.rz)}°`, 12, 106);
    }
    ctx.fillStyle = isNg ? '#ef4444' : '#4ade80';
    ctx.fillText(isNg ? 'SEND -> PLC ALARM' : 'SEND -> CTRL [R|T]', 12, 136);
    visionScreenTex.needsUpdate = true;
  }

  function addConnector(pos, colorHex, w = 0.18, h = 0.14, d = 0.18) {
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.35, metalness: 0.4 })
    );
    box.position.copy(pos);
    addonGroup.add(box);
  }

  function createCable(name, rawPts, colorHex, radius = 0.044, withConnectors = true) {
    const pts = rawPts.map(p => new THREE.Vector3(p[0], p[1], p[2]));
    paths[name] = pts;
    const mat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.38, metalness: 0.3 });

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = a.distanceTo(b);
      if (len < 1e-4) continue;
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 10), mat);
      seg.position.addVectors(a, b).multiplyScalar(0.5);
      seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3().subVectors(b, a).normalize());
      addonGroup.add(seg);

      if (i < pts.length - 2) {
        const cap = new THREE.Mesh(new THREE.SphereGeometry(radius * 1.15, 10, 10), mat);
        cap.position.copy(b);
        addonGroup.add(cap);
      }
    }
    if (withConnectors) {
      addConnector(pts[0], colorHex);
      addConnector(pts[pts.length - 1], colorHex);
    }
  }

  function updateDynamicScannerCable(scannerRef) {
    if (!scannerRef || !addonGroup) return;
    scannerRef.updateMatrixWorld(true);
    scannerRef.getWorldPosition(tmpScannerPos);

    const key = `${tmpScannerPos.x.toFixed(2)},${tmpScannerPos.y.toFixed(2)},${tmpScannerPos.z.toFixed(2)}`;
    if (key === dynamicLastKey) return;
    dynamicLastKey = key;

    const topY = Math.max(TRAY_Y, tmpScannerPos.y + 1.0);
    const pts = [
      new THREE.Vector3(POS_VISION.x,    2.05, POS_VISION.z),
      new THREE.Vector3(POS_VISION.x,    topY, POS_VISION.z),
      new THREE.Vector3(POS_VISION.x,    topY, tmpScannerPos.z),
      new THREE.Vector3(tmpScannerPos.x, topY, tmpScannerPos.z),
      new THREE.Vector3(tmpScannerPos.x, tmpScannerPos.y + 0.34, tmpScannerPos.z)
    ];
    paths.vision_scanner = pts;

    if (dynamicCableGroup) {
      dynamicCableGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); });
      addonGroup.remove(dynamicCableGroup);
    }

    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.35, metalness: 0.35 });
    const r = 0.038;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = a.distanceTo(b);
      if (len < 1e-3) continue;
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), mat);
      seg.position.addVectors(a, b).multiplyScalar(0.5);
      seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3().subVectors(b, a).normalize());
      g.add(seg);
      if (i < pts.length - 2) {
        const cap = new THREE.Mesh(new THREE.SphereGeometry(r * 1.2, 8, 8), mat);
        cap.position.copy(b);
        g.add(cap);
      }
    }
    [pts[0], pts[pts.length - 1]].forEach(p => {
      const plug = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.14, 0.18),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3, metalness: 0.45 })
      );
      plug.position.copy(p);
      g.add(plug);
    });
    dynamicCableGroup = g;
    addonGroup.add(dynamicCableGroup);
  }

  function setTowerLamp(mode) {
    if (!towerRed) return;
    towerRed.material.color.setHex(mode === 'ng' ? 0xef4444 : 0x7f1d1d);
    towerRed.material.emissive.setHex(mode === 'ng' ? 0xef4444 : 0x000000);
    towerRed.material.emissiveIntensity = mode === 'ng' ? 1.1 : 0;

    towerYellow.material.color.setHex(mode === 'busy' ? 0xf59e0b : 0x78350f);
    towerYellow.material.emissive.setHex(mode === 'busy' ? 0xf59e0b : 0x000000);
    towerYellow.material.emissiveIntensity = mode === 'busy' ? 0.9 : 0;

    towerGreen.material.color.setHex(mode === 'ok' ? 0x22c55e : 0x14532d);
    towerGreen.material.emissive.setHex(mode === 'ok' ? 0x22c55e : 0x000000);
    towerGreen.material.emissiveIntensity = mode === 'ok' ? 0.9 : 0;
  }

  // 기존 진행 중/대기 중 릴레이 펄스 초기화
  function clearPulses() {
    relayQueue = [];
    for (let i = activePulses.length - 1; i >= 0; i--) {
      const p = activePulses[i];
      addonGroup.remove(p.mesh);
      p.mesh.geometry.dispose();
      p.mesh.material.dispose();
      activePulses.splice(i, 1);
    }
  }

  function spawnPulse(seg) {
    const pts = paths[seg.cable];
    if (!pts || !addonGroup) return;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.13, 14, 14),
      new THREE.MeshBasicMaterial({ color: seg.color })
    );
    addonGroup.add(mesh);
    activePulses.push({
      mesh,
      cable: seg.cable,
      t: seg.reverse ? 1 : 0,
      speed: seg.speed || 0.022,
      reverse: !!seg.reverse,
      label: seg.label || ''
    });
    const flowEl = document.getElementById('plcCommFlowText');
    if (flowEl && seg.label) flowEl.textContent = seg.label;
  }

  // 순차 1회 릴레이 시퀀스 등록
  function enqueueRelaySequence(seq) {
    clearPulses();
    relayQueue = seq.slice();
    if (relayQueue.length > 0) spawnPulse(relayQueue.shift());
  }

  function build3DModels() {
    addonGroup = new THREE.Group();
    addonGroup.name = 'plcCommAddonGroup';
    sceneRef.add(addonGroup);

    // 1) PLC PANEL (우측 후방)
    const plcGroup = new THREE.Group();
    plcGroup.position.set(POS_PLC.x, 0, POS_PLC.z);
    addonGroup.add(plcGroup);

    const plcCab = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 2.3, 1.1),
      new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.45, metalness: 0.35 })
    );
    plcCab.position.set(0, 1.15, 0);
    plcGroup.add(plcCab);
    const plcTrim = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.52, 2.32, 1.12)), new THREE.LineBasicMaterial({ color: 0x94a3b8 }));
    plcTrim.position.copy(plcCab.position);
    plcGroup.add(plcTrim);

    const ps = createScreenCanvas(); plcScreenCtx = ps.ctx; plcScreenTex = ps.tex;
    const plcHmi = new THREE.Mesh(new THREE.PlaneGeometry(1.08, 0.68), new THREE.MeshBasicMaterial({ map: plcScreenTex }));
    plcHmi.position.set(0, 1.62, 0.56);
    plcGroup.add(plcHmi);

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.55, 12), new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.6 }));
    pole.position.set(0.42, 2.55, 0);
    plcGroup.add(pole);

    const lampGeo = new THREE.CylinderGeometry(0.145, 0.145, 0.18, 16);
    towerGreen  = new THREE.Mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 0.8 }));
    towerYellow = new THREE.Mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x78350f }));
    towerRed    = new THREE.Mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x7f1d1d }));
    towerGreen.position.set(0.42, 2.92, 0);
    towerYellow.position.set(0.42, 3.12, 0);
    towerRed.position.set(0.42, 3.32, 0);
    plcGroup.add(towerGreen, towerYellow, towerRed);

    const plcLabel = makeLabelSprite('PLC PANEL', '#16a34a', '#14532d', 1.65);
    plcLabel.position.set(0, 3.95, 0);
    plcGroup.add(plcLabel);

    // 2) 로봇 콘트롤러 (신규 추가 - PLC PANEL 바로 왼쪽)
    const ctrlGroup = new THREE.Group();
    ctrlGroup.position.set(POS_CTRL.x, 0, POS_CTRL.z);
    addonGroup.add(ctrlGroup);

    const ctrlCab = new THREE.Mesh(
      new THREE.BoxGeometry(1.42, 1.75, 1.02),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.4 })
    );
    ctrlCab.position.set(0, 0.875, 0);
    ctrlGroup.add(ctrlCab);
    const ctrlTrim = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.44, 1.77, 1.04)), new THREE.LineBasicMaterial({ color: 0xf59e0b }));
    ctrlTrim.position.copy(ctrlCab.position);
    ctrlGroup.add(ctrlTrim);

    const cs = createScreenCanvas(); ctrlScreenCtx = cs.ctx; ctrlScreenTex = cs.tex;
    const ctrlHmi = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.62), new THREE.MeshBasicMaterial({ map: ctrlScreenTex }));
    ctrlHmi.position.set(0, 1.25, 0.52);
    ctrlGroup.add(ctrlHmi);

    // 전면 비상정지(빨간 버튼) 표현
    const estop = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.08, 14), new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.3 }));
    estop.rotation.x = Math.PI / 2;
    estop.position.set(-0.36, 0.68, 0.53);
    ctrlGroup.add(estop);

    const ctrlLabel = makeLabelSprite('로봇 콘트롤러', '#d97706', '#78350f', 1.85);
    ctrlLabel.position.set(0, 2.32, 0);
    ctrlGroup.add(ctrlLabel);

    // 3) VISION PC 워크스테이션 (우측 전방)
    const visGroup = new THREE.Group();
    visGroup.position.set(POS_VISION.x, 0, POS_VISION.z);
    addonGroup.add(visGroup);

    const desk = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.05, 1.0), new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.55 }));
    desk.position.set(0, 0.525, 0);
    visGroup.add(desk);

    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.45, 0.18), new THREE.MeshStandardMaterial({ color: 0x64748b }));
    stand.position.set(0, 1.25, -0.05);
    visGroup.add(stand);

    const monitorBody = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.88, 0.1), new THREE.MeshStandardMaterial({ color: 0x1e293b }));
    monitorBody.position.set(0, 1.72, 0);
    monitorBody.rotation.y = -0.35;
    visGroup.add(monitorBody);

    const vs = createScreenCanvas(); visionScreenCtx = vs.ctx; visionScreenTex = vs.tex;
    const monitorFace = new THREE.Mesh(new THREE.PlaneGeometry(1.24, 0.76), new THREE.MeshBasicMaterial({ map: visionScreenTex }));
    monitorFace.position.set(0, 0, 0.056);
    monitorBody.add(monitorFace);

    const visLabel = makeLabelSprite('VISION PC', '#0284c7', '#0c4a6e', 1.65);
    visLabel.position.set(0, 2.55, 0);
    visGroup.add(visLabel);

    // 4) 로봇 베이스 -X 방향 하넥스 단자 박스 (빨간색)
    const harnessBox = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.52, 0.48),
      new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.35, metalness: 0.35 })
    );
    harnessBox.position.set(POS_HARNESS.x, POS_HARNESS.y, POS_HARNESS.z);
    addonGroup.add(harnessBox);

    const harnessLbl = makeLabelSprite('하넥스 (-X)', '#dc2626', '#7f1d1d', 1.35);
    harnessLbl.position.set(POS_HARNESS.x - 0.15, 1.05, POS_HARNESS.z);
    addonGroup.add(harnessLbl);

    // 5) V1.0 3색 통일 케이블 배선 (시안=통신 / 웜브라운=PLC제어 / 차콜=전원)
    // ① PLC <-> 로봇 콘트롤러 (웜 브라운 - 제어 I/O선)
    createCable('plc_ctrl', [
      [POS_PLC.x - 0.76,  0.55, POS_PLC.z],
      [POS_CTRL.x + 0.72, 0.55, POS_CTRL.z]
    ], 0x9a5b25, 0.044, true);

    // ② Vision PC <-> 로봇 콘트롤러 (시안 - LAN 통신선)
    createCable('vision_ctrl', [
      [POS_VISION.x - 0.76, FLOOR_Y, POS_VISION.z],
      [POS_CTRL.x,          FLOOR_Y, POS_VISION.z],
      [POS_CTRL.x,          FLOOR_Y, POS_CTRL.z + 0.52]
    ], 0x0ea5e9, 0.044, true);

    // ③ 로봇 콘트롤러 <-> 로봇 하넥스 2가닥 (-X 단자)
    //    ③-a 통신신호선 (시안 - 신호 펄스 이동)
    createCable('ctrl_robot_comm', [
      [POS_CTRL.x - 0.72, 0.46, POS_CTRL.z - 0.18],
      [-5.65,             0.46, POS_CTRL.z - 0.18],
      [-5.65,             POS_HARNESS.y + 0.1, POS_HARNESS.z - 0.1],
      [POS_HARNESS.x - 0.14, POS_HARNESS.y + 0.1, POS_HARNESS.z - 0.1]
    ], 0x0ea5e9, 0.036, false);

    //    ③-b 전원선 (차콜 / 밝은 블랙 - 상시 전원 인가)
    createCable('ctrl_robot_pwr', [
      [POS_CTRL.x - 0.72, 0.24, POS_CTRL.z + 0.18],
      [-5.92,             0.24, POS_CTRL.z + 0.18],
      [-5.92,             POS_HARNESS.y - 0.12, POS_HARNESS.z + 0.1],
      [POS_HARNESS.x - 0.14, POS_HARNESS.y - 0.12, POS_HARNESS.z + 0.1]
    ], 0x374151, 0.042, false);

    // ④ PLC <-> Vision PC (시안 - LAN 통신선)
    createCable('plc_vision', [
      [POS_PLC.x,    FLOOR_Y, POS_PLC.z + 0.56],
      [POS_VISION.x, FLOOR_Y, POS_VISION.z - 0.52]
    ], 0x0ea5e9, 0.046, true);

    drawPlcScreen(0, false);
    drawCtrlScreen(0, false);
    drawVisionScreen(0, false, null);
  }

  function injectPanel() {
    if (document.getElementById('plcAddonPanel')) return;
    const slot = document.getElementById('plcCommSlot');

    const panel = document.createElement('div');
    panel.id = 'plcAddonPanel';
    panel.className = 'bg-white/95 backdrop-blur-md rounded-xl shadow-lg border border-slate-300 text-xs overflow-hidden shrink-0';

    panel.innerHTML = `
      <div id="plcAddonHeader" style="display:flex;align-items:center;justify-content:space-between;padding:5px 8px;background:#0f172a;color:#fff;cursor:pointer;">
        <div style="display:flex;align-items:center;gap:5px;font-size:10.5px;font-weight:800;">
          <span id="plcAddonLampDot" style="width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 6px #22c55e;"></span>
          <span>PLC 통신 · V1.0</span>
        </div>
        <span id="plcAddonToggleIcon" style="font-size:10px;color:#94a3b8;">▾</span>
      </div>
      <div id="plcAddonBody" style="padding:6px 8px;display:flex;flex-direction:column;gap:4px;">
        <div id="plcCommFlowText" style="font-size:9.5px;font-weight:700;color:#0369a1;background:#e0f2fe;border:1px solid #bae6fd;border-radius:5px;padding:3px 5px;text-align:center;">
          STANDBY · 대기 중
        </div>
        <button id="btnReplayRelay" type="button" style="width:100%;background:#1e293b;color:#f8fafc;border:none;border-radius:5px;padding:3px 6px;font-size:9.5px;font-weight:700;cursor:pointer;">
          ↻ 현재 단계 신호 재전송
        </button>
        <div id="plcAddonIoList" style="display:grid;grid-template-columns:1fr 1fr;gap:2px;"></div>
        <div style="font-size:8.5px;color:#64748b;display:flex;justify-content:space-between;border-top:1px solid #e2e8f0;padding-top:3px;">
          <span><b style="color:#0ea5e9;">━</b> 통신</span>
          <span><b style="color:#9a5b25;">━</b> 제어(PLC)</span>
          <span><b style="color:#374151;">━</b> 전원</span>
        </div>
        <details style="border-top:1px solid #e2e8f0;padding-top:3px;">
          <summary style="font-size:9.5px;font-weight:800;color:#334155;cursor:pointer;user-select:none;">🌐 IP 대역 검증 (/24)</summary>
          <div style="display:flex;flex-direction:column;gap:2px;margin-top:3px;font-family:monospace;font-size:9px;">
            <label style="display:flex;justify-content:space-between;align-items:center;">PLC <input id="addonIpPlc" value="192.168.10.10" style="width:110px;border:1px solid #cbd5e1;border-radius:3px;padding:1px 3px;font-size:9px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Ctrl <input id="addonIpCtrl" value="192.168.10.15" style="width:110px;border:1px solid #cbd5e1;border-radius:3px;padding:1px 3px;font-size:9px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Vis <input id="addonIpVis" value="192.168.10.20" style="width:110px;border:1px solid #cbd5e1;border-radius:3px;padding:1px 3px;font-size:9px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Scn <input id="addonIpScan" value="192.168.10.30" style="width:110px;border:1px solid #cbd5e1;border-radius:3px;padding:1px 3px;font-size:9px;"/></label>
            <div style="display:flex;gap:3px;margin-top:2px;">
              <button id="addonVerifyBtn" type="button" style="flex:1;background:#0284c7;color:#fff;border:none;border-radius:4px;padding:2px;font-size:9px;font-weight:700;cursor:pointer;">검증</button>
              <button id="addonFixBtn" type="button" style="flex:1;background:#e2e8f0;color:#0f172a;border:none;border-radius:4px;padding:2px;font-size:9px;font-weight:700;cursor:pointer;">정상화</button>
            </div>
            <div id="addonNetMsg" style="font-size:8.5px;color:#15803d;font-weight:700;">✓ 192.168.10.x 정상</div>
          </div>
        </details>
      </div>
    `;

    if (slot) slot.appendChild(panel);
    else document.body.appendChild(panel);

    document.getElementById('plcAddonHeader').addEventListener('click', () => {
      panelCollapsed = !panelCollapsed;
      document.getElementById('plcAddonBody').style.display = panelCollapsed ? 'none' : 'flex';
      document.getElementById('plcAddonToggleIcon').textContent = panelCollapsed ? '▸' : '▾';
    });

    document.getElementById('btnReplayRelay').addEventListener('click', () => {
      triggerStepRelay(lastStep, lastIsNg, lastShift);
    });

    document.getElementById('addonVerifyBtn').addEventListener('click', verifyNetwork);
    document.getElementById('addonFixBtn').addEventListener('click', () => {
      document.getElementById('addonIpPlc').value = '192.168.10.10';
      document.getElementById('addonIpCtrl').value = '192.168.10.15';
      document.getElementById('addonIpVis').value = '192.168.10.20';
      document.getElementById('addonIpScan').value = '192.168.10.30';
      verifyNetwork();
    });

    renderIo({});
  }

  function parseIp(v) {
    const m = String(v).trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const nums = m.slice(1).map(Number);
    return nums.some(n => n > 255) ? null : nums;
  }

  function verifyNetwork() {
    const ids = ['addonIpPlc', 'addonIpCtrl', 'addonIpVis', 'addonIpScan'];
    const parsed = ids.map(id => parseIp(document.getElementById(id).value));
    const msg = document.getElementById('addonNetMsg');
    if (parsed.some(p => !p)) { netOk = false; msg.style.color = '#dc2626'; msg.textContent = '⚠ IPv4 형식 오류'; drawPlcScreen(Math.max(0, lastStep), lastIsNg); return; }
    const sub = `${parsed[0][0]}.${parsed[0][1]}.${parsed[0][2]}`;
    const same = parsed.every(p => `${p[0]}.${p[1]}.${p[2]}` === sub);
    const uniq = new Set(parsed.map(p => p.join('.'))).size === 4;
    if (!same || !uniq) {
      netOk = false; msg.style.color = '#dc2626';
      msg.textContent = !same ? '⚠ 서브넷 불일치' : '⚠ 중복 IP';
      drawPlcScreen(Math.max(0, lastStep), lastIsNg);
      return;
    }
    netOk = true; msg.style.color = '#15803d'; msg.textContent = `✓ ${sub}.x 정상`;
    drawPlcScreen(Math.max(0, lastStep), lastIsNg);
    triggerStepRelay(Math.max(0, lastStep), lastIsNg, lastShift);
  }

  function renderIo(ioMap) {
    const el = document.getElementById('plcAddonIoList');
    if (!el) return;
    el.innerHTML = IO_DEFS.map(d => {
      const on = !!ioMap[d.key];
      const isAlarm = d.key === 'ALM_TOL_NG' && on;
      const color = isAlarm ? '#ef4444' : (on ? '#22c55e' : '#cbd5e1');
      const glow = on ? `box-shadow:0 0 5px ${color};` : '';
      return `<div style="display:flex;align-items:center;justify-content:space-between;font-size:9px;font-family:monospace;padding:2px 4px;border-radius:3px;background:${isAlarm ? '#fef2f2' : '#f8fafc'};border:1px solid ${isAlarm ? '#fca5a5' : '#e2e8f0'};">
        <span style="white-space:nowrap;">${d.label}</span>
        <span style="width:6.5px;height:6.5px;border-radius:50%;background:${color};${glow}flex-shrink:0;"></span>
      </div>`;
    }).join('');
  }

  // 교육관님 수기 이미지 2 기반 순차 1회 릴레이 시퀀스
  function triggerStepRelay(stepIdx, isNg, shift) {
    renderIo({
      NET_OK: netOk,
      PLC_PC_RUN: stepIdx === 0 || stepIdx === 5 || stepIdx === 9,
      PLC_CTRL: stepIdx >= 1 && stepIdx <= 4 || stepIdx === 8 || (stepIdx === 7 && isNg),
      PC_SCAN: stepIdx === 5 || stepIdx === 6,
      PC_CTRL_RT: stepIdx === 7 && !isNg,
      CTRL_ROB: (stepIdx >= 1 && stepIdx <= 4) || (stepIdx === 7 && !isNg) || (stepIdx === 8 && !isNg),
      ALM_TOL_NG: stepIdx >= 7 && isNg,
      END_DONE: stepIdx === 9
    });
    drawPlcScreen(stepIdx, isNg);
    drawCtrlScreen(stepIdx, isNg);
    drawVisionScreen(stepIdx, isNg, shift);

    let lamp = 'ok';
    let seq = [];

    if (stepIdx === 0) {
      lamp = 'ok';
      seq = [
        { cable: 'plc_vision', color: 0x22c55e, speed: 0.025, reverse: false, label: 'PLC → PC : 0 Reset' },
        { cable: 'plc_vision', color: 0xfacc15, speed: 0.025, reverse: false, label: 'PLC → PC : Start 대기' }
      ];
    } else if (stepIdx === 1 || stepIdx === 2) {
      lamp = 'busy';
      seq = [
        { cable: 'plc_ctrl',        color: 0xf97316, speed: 0.032, reverse: false, label: 'PLC → 콘트롤러 (UF5/UF6)' },
        { cable: 'ctrl_robot_comm', color: 0xfacc15, speed: 0.022, reverse: false, label: '콘트롤러 → 로봇 (하넥스)' }
      ];
    } else if (stepIdx === 3 || stepIdx === 4) {
      lamp = 'busy';
      seq = [
        { cable: 'ctrl_robot_comm', color: 0x22c55e, speed: 0.022, reverse: true, label: '로봇 → 콘트롤러 (검증 OK)' },
        { cable: 'plc_ctrl',        color: 0x22c55e, speed: 0.032, reverse: true, label: '콘트롤러 → PLC : OK' }
      ];
    } else if (stepIdx === 5) {
      lamp = 'busy';
      seq = [
        { cable: 'plc_vision',     color: 0xf97316, speed: 0.025, reverse: false, label: 'PLC → PC : 모델 안착/스캔 명령' },
        { cable: 'vision_scanner', color: 0xf97316, speed: 0.020, reverse: false, label: 'PC → 스캐너 : 스캔 트리거' }
      ];
    } else if (stepIdx === 6) {
      lamp = 'busy';
      seq = [
        { cable: 'vision_scanner', color: 0xfacc15, speed: 0.018, reverse: true, label: '스캐너 → PC : 3D 점군 전송' }
      ];
    } else if (stepIdx === 7) {
      if (isNg) {
        lamp = 'ng';
        seq = [
          { cable: 'plc_vision', color: 0xef4444, speed: 0.026, reverse: true,  label: '⚠ PC → PLC : NG 알람' },
          { cable: 'plc_ctrl',   color: 0xef4444, speed: 0.030, reverse: false, label: '⚠ PLC → 콘트롤러 : 인터락' }
        ];
      } else {
        lamp = 'ok';
        seq = [
          { cable: 'vision_ctrl',     color: 0xfacc15, speed: 0.022, reverse: false, label: 'PC → 콘트롤러 : [R|T] 전송' },
          { cable: 'ctrl_robot_comm', color: 0x22c55e, speed: 0.022, reverse: false, label: '콘트롤러 → 로봇 : UF6 적용' }
        ];
      }
    } else if (stepIdx === 8) {
      if (isNg) {
        lamp = 'ng';
        seq = [
          { cable: 'plc_ctrl', color: 0xef4444, speed: 0.030, reverse: false, label: '⚠ 작업 실패 로직 유지' }
        ];
      } else {
        lamp = 'ok';
        seq = [
          { cable: 'ctrl_robot_comm', color: 0x22c55e, speed: 0.022, reverse: true, label: '로봇 → 콘트롤러 : 보정 완료' },
          { cable: 'plc_ctrl',        color: 0x22c55e, speed: 0.032, reverse: true, label: '콘트롤러 → PLC : OK' }
        ];
      }
    } else if (stepIdx === 9) {
      lamp = isNg ? 'ng' : 'ok';
      seq = [
        { cable: 'plc_vision', color: isNg ? 0xef4444 : 0x22c55e, speed: 0.024, reverse: false, label: isNg ? 'PLC → PC : END (NG 종료)' : 'PLC → PC : END 작업종료' }
      ];
    }

    setTowerLamp(lamp);
    const flowEl = document.getElementById('plcCommFlowText');
    const dotEl = document.getElementById('plcAddonLampDot');
    if (flowEl) {
      flowEl.style.background = lamp === 'ng' ? '#fee2e2' : (lamp === 'busy' ? '#fef3c7' : '#dcfce7');
      flowEl.style.borderColor = lamp === 'ng' ? '#fca5a5' : (lamp === 'busy' ? '#fcd34d' : '#86efac');
      flowEl.style.color = lamp === 'ng' ? '#991b1b' : (lamp === 'busy' ? '#92400e' : '#166534');
    }
    if (dotEl) {
      const c = lamp === 'ng' ? '#ef4444' : (lamp === 'busy' ? '#f59e0b' : '#22c55e');
      dotEl.style.background = c;
      dotEl.style.boxShadow = `0 0 6px ${c}`;
    }

    enqueueRelaySequence(seq);
  }

  global.PlcCommAddon = {
    VERSION: 'V1.0 (Dec.21)',
    init(scene) {
      sceneRef = scene;
      build3DModels();
      injectPanel();
      lastStep = -1;
    },
    update(stepIdx, isNg, shift, scannerRef) {
      if (scannerRef) updateDynamicScannerCable(scannerRef);

      if (stepIdx !== lastStep || !!isNg !== lastIsNg) {
        lastStep = stepIdx;
        lastIsNg = !!isNg;
        lastShift = shift;
        triggerStepRelay(stepIdx, lastIsNg, shift);
      }

      // 순차 1회 릴레이 펄스 이동 -> 완료 시 다음 릴레이 자동 출발
      for (let i = activePulses.length - 1; i >= 0; i--) {
        const p = activePulses[i];
        p.t += p.reverse ? -p.speed : p.speed;
        if (p.t < 0 || p.t > 1) {
          addonGroup.remove(p.mesh);
          p.mesh.geometry.dispose();
          p.mesh.material.dispose();
          activePulses.splice(i, 1);

          if (relayQueue.length > 0) {
            spawnPulse(relayQueue.shift());
          }
        } else {
          const pts = paths[p.cable];
          if (pts) p.mesh.position.copy(samplePolyline(pts, p.t));
        }
      }
    }
  };
})(window);
