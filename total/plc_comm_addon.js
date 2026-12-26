/**
 * ATM / 3D Vision System Simulator V2.0 (Dec.25) - PLC / Robot Controller / Vision / Scanner Addon
 *
 * V2.0 개선:
 *  - AITZ 3DU 후면 4-LED(PWR·TRX·LNK·STA) 실시간 연동 대응 및 Scanner Beam Mod. IP(192.168.81.10) 서브넷 정합
 *  - Fixed(Eye-to-Hand) 및 Hand(Robot-Mounted · Eye-in-Hand) 듀얼 모드 공용 지원 (`init(scene, { mode: 'fix' | 'hand' })`)
 *  - Hand 모드: Vision PC → 바닥 → 로봇 -X 하넥스 → 로봇 팔(J1~J6) 동적 드레스팩 케이블 추종 구현
 *  - 실제 3D 케이블 거리 비례 신호 펄스 속도 보정 (긴 케이블에서도 신호 흐름을 또렷하게 인지)
 *  - V1.3 고장·이상 주입(Fault Injection) 3종 및 V1.2 인과관계(PRE -> ACTION -> POST) 동기화 유지
 */
(function (global) {
  'use strict';

  let sceneRef = null;
  let simMode = 'fix'; // 'fix' | 'hand'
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
  let postDelayTimer = null;
  let lastStep = 0;
  let lastRawNg = false;
  let lastShift = null;
  let lastEffectiveNg = false;
  let panelCollapsed = false;
  let faultMode = 'NONE';

  const FAULT_GUIDES = {
    PLC_TIMEOUT: '점검: PLC(192.168.1.101)↔PC 이더넷 링크·방화벽 및 DI12 핸드셰이크 신호 확인',
    SCAN_NO_TRIG: '점검: 스캐너 LAN(1.0Gbps)·RJ45 체결 확인 후 PC 랙 후면 CP 차단기 20초 재부팅',
    ICP_NG: '점검: Fitness(오차)·Overlap(매칭률)·Shift Limit 확인 → 대상물 정렬 후 리셋'
  };

  // 실시간 동적 스캐너 케이블
  let dynamicCableGroup = null;
  let dynamicLastKey = '';
  const tmpScannerPos = new THREE.Vector3();
  const tmpJointPos = new THREE.Vector3();
  const tmpDressMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.35, metalness: 0.35 });
  const tmpPlugMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3, metalness: 0.45 });

  // 기기 기준 좌표 (uf6_pc.html baseOriginPos = -4.5, 0, 3.2 기준)
  const POS_PLC     = { x: 6.7,   z: -2.5 };
  const POS_CTRL    = { x: 3.65,  z: -2.5 };
  const POS_VISION  = { x: 6.7,   z: 1.55 };
  const POS_HARNESS = { x: -5.28, y: 0.36, z: 3.2 };
  const FLOOR_Y     = 0.04;
  const TRAY_Y      = 5.15;

  const FIXED_IPS = [
    { name: 'PLC',                 ip: '192.168.1.101' },
    { name: 'Robot',               ip: '10.10.10.61'   },
    { name: 'Vision PC',           ip: '192.168.81.100'},
    { name: 'Scanner (Camera)',    ip: '192.168.81.135'},
    { name: 'Scanner (Beam Mod.)', ip: '192.168.81.10' }
  ];

  const IO_DEFS = [
    { key: 'PWR_ON',     label: 'PWR 하넥스' },
    { key: 'PLC_PC_RUN', label: 'PLC→PC' },
    { key: 'PLC_CTRL',   label: 'PLC↔CTRL' },
    { key: 'PC_SCAN',    label: 'PC↔SCAN' },
    { key: 'PC_CTRL_RT', label: 'PC→[R|T]' },
    { key: 'CTRL_ROB',   label: '통신선' },
    { key: 'ALM_TOL_NG', label: 'ALM NG' },
    { key: 'END_DONE',   label: 'END 완료' }
  ];

  function calcPolylineLength(pts) {
    if (!pts || pts.length < 2) return 0;
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      total += pts[i].distanceTo(pts[i + 1]);
    }
    return total;
  }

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

  function setStatusBadge(text, lamp) {
    const flowEl = document.getElementById('plcCommFlowText');
    const dotEl = document.getElementById('plcAddonLampDot');
    if (flowEl && text) {
      flowEl.textContent = text;
      flowEl.style.background = lamp === 'ng' ? '#fee2e2' : (lamp === 'busy' ? '#fef3c7' : '#dcfce7');
      flowEl.style.borderColor = lamp === 'ng' ? '#fca5a5' : (lamp === 'busy' ? '#fcd34d' : '#86efac');
      flowEl.style.color = lamp === 'ng' ? '#991b1b' : (lamp === 'busy' ? '#92400e' : '#166534');
    }
    if (dotEl) {
      const c = lamp === 'ng' ? '#ef4444' : (lamp === 'busy' ? '#f59e0b' : '#22c55e');
      dotEl.style.background = c;
      dotEl.style.boxShadow = `0 0 6px ${c}`;
    }
  }

  function drawPlcScreen(stepIdx, effectiveNg) {
    if (!plcScreenCtx) return;
    const ctx = plcScreenCtx;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = effectiveNg ? '#ef4444' : '#22c55e';
    ctx.fillRect(0, 0, 256, 30);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 16px monospace';
    ctx.fillText(effectiveNg ? 'PLC ALARM [NG]' : 'PLC RUN [OK]', 12, 21);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '13px monospace';
    ctx.fillText(`STEP : ${stepIdx + 1} / 10`, 12, 58);
    ctx.fillText('IP   : 192.168.1.101', 12, 82);
    ctx.fillText(`MODE : ${stepIdx === 9 ? 'END / HOME' : 'SEQUENCE'}`, 12, 108);
    const tolTxt = stepIdx < 7 ? 'PENDING' : (effectiveNg ? 'NG OVER!' : 'OK LIMIT');
    ctx.fillStyle = stepIdx < 7 ? '#fde68a' : (effectiveNg ? '#f87171' : '#86efac');
    ctx.fillText(`TOL  : ${tolTxt}`, 12, 134);
    plcScreenTex.needsUpdate = true;
  }

  function drawCtrlScreen(stepIdx, effectiveNg) {
    if (!ctrlScreenCtx) return;
    const ctx = ctrlScreenCtx;
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = effectiveNg ? '#dc2626' : '#d97706';
    ctx.fillRect(0, 0, 256, 30);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 15px monospace';
    ctx.fillText('ROBOT CONTROLLER', 12, 21);
    ctx.fillStyle = '#fde68a';
    ctx.font = '13px monospace';
    ctx.fillText('IP   : 10.10.10.61', 12, 58);
    ctx.fillText(`COMM : ${stepIdx >= 1 && stepIdx <= 9 ? 'ACTIVE' : 'STANDBY'}`, 12, 84);
    ctx.fillStyle = effectiveNg ? '#f87171' : '#86efac';
    ctx.fillText(effectiveNg ? 'STATE: INTERLOCK' : (stepIdx === 8 ? 'STATE: MOVING UF6' : 'STATE: READY'), 12, 114);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('PORT : -X HARNESS', 12, 140);
    ctrlScreenTex.needsUpdate = true;
  }

  function drawVisionScreen(stepIdx, effectiveNg, shift, subTxt) {
    if (!visionScreenCtx) return;
    const ctx = visionScreenCtx;
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(0, 0, 256, 28);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 14px monospace';
    ctx.fillText('VISION PC  [UF5->UF6]', 10, 19);
    ctx.fillStyle = effectiveNg ? '#f87171' : '#7dd3fc';
    ctx.font = 'bold 13px monospace';
    const stateTxt = subTxt || (
      stepIdx < 5 ? 'READY / RESET'
      : (stepIdx === 5 ? 'PART IN DETECT'
      : (stepIdx === 6 ? '3DU SCANNING...'
      : (stepIdx === 7 && !lastEffectiveNg && !effectiveNg ? 'CALC [R|T]...'
      : (effectiveNg ? 'CALC: NG OVER' : 'CALC: LOCKED OK'))))
    );
    ctx.fillText(stateTxt, 12, 54);
    ctx.fillStyle = '#fde68a';
    ctx.font = '12px monospace';
    if (shift && stepIdx >= 5) {
      const f = (v) => (v >= 0 ? '+' : '') + Number(v).toFixed(2);
      ctx.fillText(`dX:${f(shift.dx)} dY:${f(shift.dy)}`, 12, 84);
      ctx.fillText(`dZ:${f(shift.dz)} dRz:${f(shift.rz)}°`, 12, 106);
    } else {
      ctx.fillText('IP: 192.168.81.100', 12, 88);
    }
    ctx.fillStyle = stepIdx < 7 ? '#94a3b8' : (effectiveNg ? '#ef4444' : '#4ade80');
    ctx.fillText(stepIdx < 7 ? 'SEND -> PENDING' : (effectiveNg ? 'SEND -> PLC ALARM' : 'SEND -> CTRL [R|T]'), 12, 136);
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

  function updateDynamicScannerCable(scannerRef, jointPivots) {
    if (!scannerRef || !addonGroup) return;
    scannerRef.updateMatrixWorld(true);
    scannerRef.getWorldPosition(tmpScannerPos);

    if (simMode === 'hand' && Array.isArray(jointPivots) && jointPivots.length >= 6) {
      const ctrlPts = [];
      const hStart = new THREE.Vector3(POS_HARNESS.x - 0.10, POS_HARNESS.y + 0.04, POS_HARNESS.z + 0.18);
      ctrlPts.push(hStart);

      // 로봇 팔(J1 -> J2 -> J3 -> J4 -> J5 -> J6) 등쪽을 따라 올라가는 드레스팩 제어점
      const offsets = [
        new THREE.Vector3(-0.35, 0.25, 0.28),  // J1 어깨 외측
        new THREE.Vector3(0.0,   0.32, 0.26),  // J2 하부 관절
        new THREE.Vector3(0.0,   0.36, 0.22),  // J3 팔꿈치 여유 루프
        new THREE.Vector3(0.15,  0.24, 0.18),  // J4 전완
        new THREE.Vector3(0.0,   0.22, 0.14),  // J5 손목
        new THREE.Vector3(0.10,  0.08, 0.0)    // J6 플랜지
      ];
      let keyParts = [tmpScannerPos.x.toFixed(2), tmpScannerPos.y.toFixed(2), tmpScannerPos.z.toFixed(2)];
      for (let i = 0; i < 6; i++) {
        const jObj = jointPivots[i];
        if (!jObj) continue;
        jObj.updateMatrixWorld(true);
        tmpJointPos.copy(offsets[i]).applyMatrix4(jObj.matrixWorld);
        ctrlPts.push(tmpJointPos.clone());
        if (i === 1 || i === 2 || i === 4) {
          keyParts.push(tmpJointPos.x.toFixed(2), tmpJointPos.y.toFixed(2), tmpJointPos.z.toFixed(2));
        }
      }
      // 스캐너 후면/상부 커넥터 종점
      const scanPlug = new THREE.Vector3(0, 0.18, 0).applyMatrix4(scannerRef.matrixWorld);
      ctrlPts.push(scanPlug);

      const key = keyParts.join(',');
      if (key === dynamicLastKey) return;
      dynamicLastKey = key;

      const curve = new THREE.CatmullRomCurve3(ctrlPts, false, 'catmullrom', 0.35);
      const sampledDress = curve.getPoints(28);
      const floorPts = paths.vision_harness_floor || [];
      paths.vision_scanner = floorPts.concat(sampledDress);

      if (dynamicCableGroup) {
        dynamicCableGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); });
        addonGroup.remove(dynamicCableGroup);
      }

      const g = new THREE.Group();
      const tubeGeo = new THREE.TubeGeometry(curve, 30, 0.030, 7, false);
      g.add(new THREE.Mesh(tubeGeo, tmpDressMat));
      const plug = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.10, 0.12), tmpPlugMat);
      plug.position.copy(scanPlug);
      g.add(plug);

      dynamicCableGroup = g;
      addonGroup.add(dynamicCableGroup);
      return;
    }

    // 기본 Fixed 모드: 천장 트레이 경유 수직 드롭 케이블
    const key = `${tmpScannerPos.x.toFixed(2)},${tmpScannerPos.y.toFixed(2)},${tmpScannerPos.z.toFixed(2)}`;
    if (key === dynamicLastKey) return;
    dynamicLastKey = key;

    const topY = Math.max(TRAY_Y, tmpScannerPos.y + 1.15);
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
    const r = 0.038;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = a.distanceTo(b);
      if (len < 1e-3) continue;
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), tmpDressMat);
      seg.position.addVectors(a, b).multiplyScalar(0.5);
      seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3().subVectors(b, a).normalize());
      g.add(seg);
      if (i < pts.length - 2) {
        const cap = new THREE.Mesh(new THREE.SphereGeometry(r * 1.2, 8, 8), tmpDressMat);
        cap.position.copy(b);
        g.add(cap);
      }
    }
    [pts[0], pts[pts.length - 1]].forEach(p => {
      const plug = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.14, 0.18), tmpPlugMat);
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

  function clearPendingAndPulses() {
    if (postDelayTimer !== null) {
      clearTimeout(postDelayTimer);
      postDelayTimer = null;
    }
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
    // 실제 3D 케이블 거리 비례 속도 보정 (짧은 선 최소 ~0.6s, 긴 선 최대 ~1.9s)
    const totalLen = calcPolylineLength(pts);
    const worldSpeed = 0.165; // units / frame (~60fps 기준)
    const rawFrames = totalLen > 0.1 ? (totalLen / worldSpeed) : 42;
    const clampedFrames = Math.max(36, Math.min(115, rawFrames));
    const computedSpeed = 1 / clampedFrames;

    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.135, 14, 14),
      new THREE.MeshBasicMaterial({ color: seg.color })
    );
    addonGroup.add(mesh);
    activePulses.push({
      mesh,
      cable: seg.cable,
      t: seg.reverse ? 1 : 0,
      speed: computedSpeed,
      reverse: !!seg.reverse
    });
    if (seg.label) setStatusBadge(seg.label, seg.lamp || 'busy');
  }

  function enqueueRelay(seq) {
    relayQueue = seq.slice();
    if (activePulses.length === 0 && relayQueue.length > 0) {
      spawnPulse(relayQueue.shift());
    }
  }

  function build3DModels() {
    addonGroup = new THREE.Group();
    addonGroup.name = 'plcCommAddonGroup';
    sceneRef.add(addonGroup);

    // 1) PLC PANEL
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

    // 2) 로봇 콘트롤러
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

    const estop = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.08, 14), new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.3 }));
    estop.rotation.x = Math.PI / 2;
    estop.position.set(-0.36, 0.68, 0.53);
    ctrlGroup.add(estop);

    const ctrlLabel = makeLabelSprite('로봇 콘트롤러', '#d97706', '#78350f', 1.85);
    ctrlLabel.position.set(0, 2.32, 0);
    ctrlGroup.add(ctrlLabel);

    // 3) VISION PC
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

    // 4) 로봇 -X 방향 하넥스 단자 박스
    const harnessBox = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.52, 0.48),
      new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.35, metalness: 0.35 })
    );
    harnessBox.position.set(POS_HARNESS.x, POS_HARNESS.y, POS_HARNESS.z);
    addonGroup.add(harnessBox);

    const harnessLbl = makeLabelSprite('하넥스 (-X)', '#dc2626', '#7f1d1d', 1.35);
    harnessLbl.position.set(POS_HARNESS.x - 0.15, 1.05, POS_HARNESS.z);
    addonGroup.add(harnessLbl);

    // 5) 3색 통일 케이블 배선
    createCable('plc_ctrl', [
      [POS_PLC.x - 0.76,  0.55, POS_PLC.z],
      [POS_CTRL.x + 0.72, 0.55, POS_CTRL.z]
    ], 0x9a5b25, 0.044, true);

    createCable('vision_ctrl', [
      [POS_VISION.x - 0.76, FLOOR_Y, POS_VISION.z],
      [POS_CTRL.x,          FLOOR_Y, POS_VISION.z],
      [POS_CTRL.x,          FLOOR_Y, POS_CTRL.z + 0.52]
    ], 0x0ea5e9, 0.044, true);

    createCable('ctrl_robot_comm', [
      [POS_CTRL.x - 0.72, 0.46, POS_CTRL.z - 0.18],
      [-5.65,             0.46, POS_CTRL.z - 0.18],
      [-5.65,             POS_HARNESS.y + 0.1, POS_HARNESS.z - 0.1],
      [POS_HARNESS.x - 0.14, POS_HARNESS.y + 0.1, POS_HARNESS.z - 0.1]
    ], 0x0ea5e9, 0.036, false);

    createCable('ctrl_robot_pwr', [
      [POS_CTRL.x - 0.72, 0.24, POS_CTRL.z + 0.18],
      [-5.92,             0.24, POS_CTRL.z + 0.18],
      [-5.92,             POS_HARNESS.y - 0.12, POS_HARNESS.z + 0.1],
      [POS_HARNESS.x - 0.14, POS_HARNESS.y - 0.12, POS_HARNESS.z + 0.1]
    ], 0x374151, 0.042, false);

    createCable('plc_vision', [
      [POS_PLC.x,    FLOOR_Y, POS_PLC.z + 0.56],
      [POS_VISION.x, FLOOR_Y, POS_VISION.z - 0.52]
    ], 0x0ea5e9, 0.046, true);

    // Hand 모드 전용: Vision PC -> 바닥 -> 로봇 -X 하넥스 단자 박스 고정 통신선
    if (simMode === 'hand') {
      createCable('vision_harness_floor', [
        [POS_VISION.x - 0.76,  FLOOR_Y + 0.02, POS_VISION.z + 0.24],
        [-5.48,                FLOOR_Y + 0.02, POS_VISION.z + 0.24],
        [-5.48,                POS_HARNESS.y + 0.04, POS_HARNESS.z + 0.18],
        [POS_HARNESS.x - 0.10, POS_HARNESS.y + 0.04, POS_HARNESS.z + 0.18]
      ], 0x0ea5e9, 0.034, false);
    }

    drawPlcScreen(0, false);
    drawCtrlScreen(0, false);
    drawVisionScreen(0, false, null);
  }

  function injectPanel() {
    if (document.getElementById('plcAddonPanel')) return;
    const slot = document.getElementById('plcCommSlot');

    const ipRowsHtml = FIXED_IPS.map(item =>
      `<div style="display:flex;justify-content:space-between;align-items:center;font-size:8.8px;font-family:monospace;padding:1px 3px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:3px;">
        <span style="color:#334155;font-weight:700;">${item.name}</span>
        <span style="color:#0369a1;font-weight:800;">${item.ip}</span>
      </div>`
    ).join('');

    const panel = document.createElement('div');
    panel.id = 'plcAddonPanel';
    panel.className = 'bg-white/95 backdrop-blur-md rounded-xl shadow-lg border border-slate-300 text-xs overflow-hidden shrink-0';

    panel.innerHTML = `
      <div id="plcAddonHeader" style="display:flex;align-items:center;justify-content:space-between;padding:5px 8px;background:#0f172a;color:#fff;cursor:pointer;">
        <div style="display:flex;align-items:center;gap:5px;font-size:10.5px;font-weight:800;">
          <span id="plcAddonLampDot" style="width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 6px #22c55e;"></span>
          <span>${simMode === 'hand' ? 'PLC 통신 (Hand) · V2.0' : 'PLC 통신 · V2.0'}</span>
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
        <div style="border-top:1px solid #e2e8f0;padding-top:4px;display:flex;flex-direction:column;gap:3px;">
          <label for="plcFaultSelect" style="font-size:9px;font-weight:800;color:#475569;">🧪 고장·이상 주입 훈련</label>
          <select id="plcFaultSelect" style="width:100%;font-size:9.5px;font-weight:700;padding:3px 4px;border-radius:5px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;cursor:pointer;">
            <option value="NONE">정상 모드 (Normal)</option>
            <option value="PLC_TIMEOUT">⚠ PLC 통신 타임아웃 (Step 6~8)</option>
            <option value="SCAN_NO_TRIG">⚠ 스캐너 트리거 미응답 (Step 7)</option>
            <option value="ICP_NG">⚠ ICP 정합 임계치 초과 (Step 8~9)</option>
          </select>
          <div id="plcFaultGuide" style="display:none;font-size:8.8px;line-height:1.35;color:#991b1b;background:#fef2f2;border:1px solid #fca5a5;border-radius:5px;padding:4px 5px;font-weight:600;"></div>
        </div>
        <div id="plcAddonIoList" style="display:grid;grid-template-columns:1fr 1fr;gap:2px;"></div>
        <div style="font-size:8.5px;color:#64748b;display:flex;justify-content:space-between;border-top:1px solid #e2e8f0;padding-top:3px;">
          <span><b style="color:#0ea5e9;">━</b> 통신</span>
          <span><b style="color:#9a5b25;">━</b> 제어(PLC)</span>
          <span><b style="color:#374151;">━</b> 전원</span>
        </div>
        <details open style="border-top:1px solid #e2e8f0;padding-top:3px;">
          <summary style="font-size:9.5px;font-weight:800;color:#334155;cursor:pointer;user-select:none;">🌐 기기별 고정 IP 안내</summary>
          <div style="display:flex;flex-direction:column;gap:2px;margin-top:3px;">
            ${ipRowsHtml}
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
      global.PlcCommAddon.replay();
    });

    function syncFaultUi() {
      const sel = document.getElementById('plcFaultSelect');
      const guide = document.getElementById('plcFaultGuide');
      if (sel) {
        sel.value = faultMode;
        sel.style.borderColor = faultMode === 'NONE' ? '#cbd5e1' : '#ef4444';
        sel.style.background = faultMode === 'NONE' ? '#f8fafc' : '#fef2f2';
        sel.style.color = faultMode === 'NONE' ? '#0f172a' : '#991b1b';
      }
      if (guide) {
        if (faultMode !== 'NONE' && FAULT_GUIDES[faultMode]) {
          guide.textContent = FAULT_GUIDES[faultMode];
          guide.style.display = 'block';
        } else {
          guide.style.display = 'none';
        }
      }
    }

    const faultSel = document.getElementById('plcFaultSelect');
    if (faultSel) {
      faultSel.addEventListener('change', (e) => {
        faultMode = e.target.value || 'NONE';
        syncFaultUi();
        global.dispatchEvent(new CustomEvent('plcFaultModeChanged', { detail: { mode: faultMode } }));
        global.PlcCommAddon.replay();
      });
    }
    syncFaultUi();

    renderIo({ PWR_ON: true });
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

  // PRE 단계 (스텝 진입 0.0s — 명령/진행 상태만 발송)
  function runStepStart(stepIdx, rawNg, shift) {
    clearPendingAndPulses();
    lastStep = stepIdx;
    lastRawNg = !!rawNg;
    lastShift = shift;
    lastEffectiveNg = false; // 연산 완료(POST) 전에는 NG 점등 금지
    const forcedIcpNg = faultMode === 'ICP_NG';
    const effectiveRawNg = !!rawNg || forcedIcpNg;

    const io = {
      PWR_ON: true,
      PLC_PC_RUN: stepIdx === 0 || stepIdx === 5,
      PLC_CTRL: stepIdx >= 1 && stepIdx <= 4,
      PC_SCAN: stepIdx === 6,
      PC_CTRL_RT: false,
      CTRL_ROB: (stepIdx >= 1 && stepIdx <= 4) || (stepIdx === 8 && !effectiveRawNg) || stepIdx === 9,
      ALM_TOL_NG: false,
      END_DONE: false
    };
    renderIo(io);
    drawPlcScreen(stepIdx, false);
    drawCtrlScreen(stepIdx, false);
    drawVisionScreen(stepIdx, false, shift);

    if (stepIdx === 0) {
      setTowerLamp('ok');
      enqueueRelay([
        { cable: 'plc_vision', color: 0x22c55e, speed: 0.028, reverse: false, label: 'PLC → PC : 0 Reset', lamp: 'ok' },
        { cable: 'plc_vision', color: 0xfacc15, speed: 0.028, reverse: false, label: 'PLC → PC : Start 대기', lamp: 'ok' }
      ]);
    } else if (stepIdx === 1 || stepIdx === 2) {
      setTowerLamp('busy');
      enqueueRelay([
        { cable: 'plc_ctrl',        color: 0xf97316, speed: 0.032, reverse: false, label: 'PLC → 콘트롤러 (UF5/UF6)', lamp: 'busy' },
        { cable: 'ctrl_robot_comm', color: 0xfacc15, speed: 0.026, reverse: false, label: '콘트롤러 → 로봇 (하넥스)', lamp: 'busy' }
      ]);
    } else if (stepIdx === 3) {
      setTowerLamp('busy');
      enqueueRelay([
        { cable: 'plc_ctrl',        color: 0xf97316, speed: 0.032, reverse: false, label: 'PLC → 콘트롤러 (3점 등록)', lamp: 'busy' },
        { cable: 'ctrl_robot_comm', color: 0xfacc15, speed: 0.026, reverse: false, label: '콘트롤러 → 로봇 (A·B·C)', lamp: 'busy' }
      ]);
    } else if (stepIdx === 4) {
      setTowerLamp('busy');
      enqueueRelay([
        { cable: 'plc_ctrl',        color: 0xf97316, speed: 0.032, reverse: false, label: 'PLC → 콘트롤러 (검증 시작)', lamp: 'busy' },
        { cable: 'ctrl_robot_comm', color: 0xfacc15, speed: 0.026, reverse: false, label: '콘트롤러 → 로봇 (A-B-C 주행)', lamp: 'busy' }
      ]);
    } else if (stepIdx === 5) {
      setTowerLamp('busy');
      enqueueRelay([
        { cable: 'plc_vision', color: 0xf97316, speed: 0.026, reverse: false, label: 'PLC → PC : 모델 안착 (DI12)', lamp: 'busy' }
      ]);
    } else if (stepIdx === 6) {
      setTowerLamp('busy');
      if (simMode === 'hand') {
        renderIo({ PWR_ON: true, PLC_CTRL: true, CTRL_ROB: true, PC_SCAN: true });
        enqueueRelay([
          { cable: 'plc_ctrl',        color: 0xf97316, speed: 0.028, reverse: false, label: 'PLC → 콘트롤러 : P_SCAN 이동', lamp: 'busy' },
          { cable: 'ctrl_robot_comm', color: 0xfacc15, speed: 0.024, reverse: false, label: '로봇 스캔 포즈(15° · WD 700mm) 진입', lamp: 'busy' }
        ]);
      } else {
        setStatusBadge('3DU 스캔 진행 중... (완료 후 전송)', 'busy');
      }
    } else if (stepIdx === 7) {
      setTowerLamp('busy');
      setStatusBadge(simMode === 'hand' ? 'Vision PC Eye-in-Hand [R|T] 연산 중...' : 'Vision PC [R|T] 연산 중...', 'busy');
    } else if (stepIdx === 8) {
      if (effectiveRawNg) {
        lastEffectiveNg = true;
        setTowerLamp('ng');
        drawPlcScreen(stepIdx, true);
        drawCtrlScreen(stepIdx, true);
        drawVisionScreen(stepIdx, true, shift, forcedIcpNg ? 'FAULT: ICP NG' : 'CALC: NG OVER');
        renderIo({ PWR_ON: true, PLC_CTRL: true, ALM_TOL_NG: true });
        setStatusBadge(forcedIcpNg ? '⚠ FAULT: ICP 정합 NG (인터락 차단)' : '⚠ 인터락: 보정 주행 차단', 'ng');
      } else {
        setTowerLamp('busy');
        setStatusBadge('로봇 6-DOF 보정 실링 주행 중...', 'busy');
      }
    } else if (stepIdx === 9) {
      setTowerLamp(effectiveRawNg ? 'ng' : 'busy');
      setStatusBadge('로봇 홈 원점 안전 복귀 중...', effectiveRawNg ? 'ng' : 'busy');
    }
  }

  // POST 단계 (실제 3D 동작 완료 후 0.4~0.6s 딜레이 뒤 결과/완료 보고 발송)
  function runStepComplete(stepIdx, rawNg, shift) {
    if (stepIdx !== lastStep) return;
    if (postDelayTimer !== null) clearTimeout(postDelayTimer);

    const delayMap = { 4: 450, 5: 400, 6: 600, 7: 500, 8: 450, 9: 500 };
    const delayMs = delayMap[stepIdx];
    if (!delayMs) return;

    postDelayTimer = setTimeout(() => {
      postDelayTimer = null;
      if (stepIdx !== lastStep) return;

      const forcedIcpNg = faultMode === 'ICP_NG';
      const effectiveRawNg = !!rawNg || forcedIcpNg;

      // 고장 주입 1: PLC 통신 타임아웃 (Step 6~8)
      if (faultMode === 'PLC_TIMEOUT' && stepIdx >= 5 && stepIdx <= 7) {
        lastEffectiveNg = true;
        setTowerLamp('ng');
        drawPlcScreen(stepIdx, true);
        drawCtrlScreen(stepIdx, true);
        drawVisionScreen(stepIdx, true, shift, 'ERR: PLC TIMEOUT');
        renderIo({ PWR_ON: true, PLC_PC_RUN: true, ALM_TOL_NG: true });
        enqueueRelay([
          { cable: 'plc_vision', color: 0xef4444, speed: 0.024, reverse: false, label: '⚠ FAULT: PLC ↔ PC 타임아웃', lamp: 'ng' }
        ]);
        return;
      }

      // 고장 주입 2: 스캐너 트리거 미응답 (Step 7)
      if (faultMode === 'SCAN_NO_TRIG' && stepIdx === 6) {
        lastEffectiveNg = true;
        setTowerLamp('ng');
        drawPlcScreen(stepIdx, true);
        drawCtrlScreen(stepIdx, false);
        drawVisionScreen(stepIdx, true, shift, 'ERR: SCAN NO TRIG');
        renderIo({ PWR_ON: true, PC_SCAN: false, ALM_TOL_NG: true });
        enqueueRelay([
          { cable: 'vision_scanner', color: 0xef4444, speed: 0.022, reverse: false, label: '⚠ FAULT: 스캐너 트리거 미응답', lamp: 'ng' }
        ]);
        return;
      }

      if (stepIdx === 4) {
        renderIo({ PWR_ON: true, PLC_CTRL: true, CTRL_ROB: true });
        enqueueRelay([
          { cable: 'ctrl_robot_comm', color: 0x22c55e, speed: 0.026, reverse: true, label: '로봇 → 콘트롤러 (검증 OK)', lamp: 'ok' },
          { cable: 'plc_ctrl',        color: 0x22c55e, speed: 0.032, reverse: true, label: '콘트롤러 → PLC : 검증 OK', lamp: 'ok' }
        ]);
      } else if (stepIdx === 5) {
        renderIo({ PWR_ON: true, PLC_PC_RUN: true, PC_SCAN: true });
        enqueueRelay([
          { cable: 'plc_vision',     color: 0xf97316, speed: 0.026, reverse: false, label: 'PLC → PC : 스캔 명령', lamp: 'busy' },
          { cable: 'vision_scanner', color: 0xf97316, speed: 0.024, reverse: false, label: 'PC → 스캐너 : 트리거', lamp: 'busy' }
        ]);
      } else if (stepIdx === 6) {
        renderIo({ PWR_ON: true, PC_SCAN: true });
        drawVisionScreen(stepIdx, false, shift, simMode === 'hand' ? 'HAND-EYE RX' : 'SCAN DATA RX');
        enqueueRelay([
          { cable: 'vision_scanner', color: 0xfacc15, speed: 0.022, reverse: true, label: simMode === 'hand' ? '스캐너(팔) → PC : 점군+포즈 전송' : '스캐너 → PC : 3D 점군 전송', lamp: 'busy' }
        ]);
      } else if (stepIdx === 7) {
        const effectiveNg = effectiveRawNg;
        lastEffectiveNg = effectiveNg;
        drawPlcScreen(stepIdx, effectiveNg);
        drawCtrlScreen(stepIdx, effectiveNg);
        drawVisionScreen(stepIdx, effectiveNg, shift, forcedIcpNg ? 'FAULT: ICP NG' : undefined);

        if (effectiveNg) {
          setTowerLamp('ng');
          renderIo({ PWR_ON: true, PLC_CTRL: true, ALM_TOL_NG: true });
          enqueueRelay([
            { cable: 'plc_vision', color: 0xef4444, speed: 0.028, reverse: true,  label: forcedIcpNg ? '⚠ FAULT: ICP 정합 NG 알람' : '⚠ PC → PLC : NG 알람', lamp: 'ng' },
            { cable: 'plc_ctrl',   color: 0xef4444, speed: 0.032, reverse: false, label: '⚠ PLC → 콘트롤러 : 인터락', lamp: 'ng' }
          ]);
        } else {
          setTowerLamp('ok');
          renderIo({ PWR_ON: true, PC_CTRL_RT: true, CTRL_ROB: true });
          enqueueRelay([
            { cable: 'vision_ctrl',     color: 0xfacc15, speed: 0.026, reverse: false, label: 'PC → 콘트롤러 : [R|T] 전송', lamp: 'ok' },
            { cable: 'ctrl_robot_comm', color: 0x22c55e, speed: 0.026, reverse: false, label: '콘트롤러 → 로봇 : UF6 적용', lamp: 'ok' }
          ]);
        }
      } else if (stepIdx === 8) {
        if (!effectiveRawNg) {
          setTowerLamp('ok');
          renderIo({ PWR_ON: true, PLC_CTRL: true, CTRL_ROB: true });
          enqueueRelay([
            { cable: 'ctrl_robot_comm', color: 0x22c55e, speed: 0.026, reverse: true, label: '로봇 → 콘트롤러 (보정 완료)', lamp: 'ok' },
            { cable: 'plc_ctrl',        color: 0x22c55e, speed: 0.032, reverse: true, label: '콘트롤러 → PLC : OK', lamp: 'ok' }
          ]);
        }
      } else if (stepIdx === 9) {
        const effectiveNg = effectiveRawNg;
        setTowerLamp(effectiveNg ? 'ng' : 'ok');
        renderIo({ PWR_ON: true, PLC_PC_RUN: true, PLC_CTRL: true, ALM_TOL_NG: effectiveNg, END_DONE: true });
        enqueueRelay([
          { cable: 'ctrl_robot_comm', color: effectiveNg ? 0xef4444 : 0x22c55e, speed: 0.026, reverse: true,  label: '로봇 → 콘트롤러 (HOME)', lamp: effectiveNg ? 'ng' : 'ok' },
          { cable: 'plc_ctrl',        color: effectiveNg ? 0xef4444 : 0x22c55e, speed: 0.032, reverse: true,  label: '콘트롤러 → PLC : HOME', lamp: effectiveNg ? 'ng' : 'ok' },
          { cable: 'plc_vision',      color: effectiveNg ? 0xef4444 : 0x22c55e, speed: 0.028, reverse: false, label: effectiveNg ? 'PLC → PC : END (NG 종료)' : 'PLC → PC : END 작업종료', lamp: effectiveNg ? 'ng' : 'ok' }
        ]);
      }
    }, delayMs);
  }

  global.PlcCommAddon = {
    VERSION: 'V2.0 (Dec.25)',
    FIXED_IPS,
    init(scene, options) {
      sceneRef = scene;
      simMode = (options && options.mode === 'hand') ? 'hand' : 'fix';
      build3DModels();
      injectPanel();
    },
    getMode() {
      return simMode;
    },
    onHandScanStart() {
      if (simMode !== 'hand' || lastStep !== 6) return;
      renderIo({ PWR_ON: true, PC_SCAN: true, CTRL_ROB: true });
      setStatusBadge('로봇 정지 · 3DU 구조광 스캔 중 (WD 700mm)', 'busy');
    },
    getFaultMode() {
      return faultMode;
    },
    setFaultMode(mode) {
      faultMode = mode || 'NONE';
      const sel = document.getElementById('plcFaultSelect');
      const guide = document.getElementById('plcFaultGuide');
      if (sel) {
        sel.value = faultMode;
        sel.style.borderColor = faultMode === 'NONE' ? '#cbd5e1' : '#ef4444';
        sel.style.background = faultMode === 'NONE' ? '#f8fafc' : '#fef2f2';
        sel.style.color = faultMode === 'NONE' ? '#0f172a' : '#991b1b';
      }
      if (guide) {
        if (faultMode !== 'NONE' && FAULT_GUIDES[faultMode]) {
          guide.textContent = FAULT_GUIDES[faultMode];
          guide.style.display = 'block';
        } else {
          guide.style.display = 'none';
        }
      }
      global.dispatchEvent(new CustomEvent('plcFaultModeChanged', { detail: { mode: faultMode } }));
      this.replay();
    },
    onStepStart(stepIdx, isNg, shift) {
      runStepStart(stepIdx, isNg, shift);
    },
    onStepComplete(stepIdx, isNg, shift) {
      runStepComplete(stepIdx, isNg, shift);
    },
    replay() {
      runStepStart(lastStep, lastRawNg, lastShift);
      runStepComplete(lastStep, lastRawNg, lastShift);
    },
    // 애니메이션 루프 전담: 스캐너 동적 케이블 + 펄스 이동
    update(_stepIdx, _isNg, _shift, scannerRef, jointPivots) {
      if (scannerRef) updateDynamicScannerCable(scannerRef, jointPivots);

      for (let i = activePulses.length - 1; i >= 0; i--) {
        const p = activePulses[i];
        p.t += p.reverse ? -p.speed : p.speed;
        if (p.t < 0 || p.t > 1) {
          addonGroup.remove(p.mesh);
          p.mesh.geometry.dispose();
          p.mesh.material.dispose();
          activePulses.splice(i, 1);
          if (relayQueue.length > 0) spawnPulse(relayQueue.shift());
        } else {
          const pts = paths[p.cable];
          if (pts) p.mesh.position.copy(samplePolyline(pts, p.t));
        }
      }
    }
  };
})(window);
