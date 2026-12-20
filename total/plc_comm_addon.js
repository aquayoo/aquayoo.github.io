/**
 * ATM Total Integration Simulator V0.2.1 (Dec.20) - PLC & Communication Addon
 *
 * - 좌측 공정단계 제어 창과 6축 관절 조정 창 사이(#plcCommSlot)에 PLC 통신 패널 내장
 * - PLC · Vision PC · Robot 케이블은 작업창 바닥 직선/직각(90°) 배선
 * - Vision PC <-> 3D Scanner 케이블은 상부 케이블 트레이 높이(y=4.35)로 우회하는 실시간 동적 직각 케이블
 * - 각 스텝에 머무는 동안 모든 관련 기기 간 신호 펄스를 주기적으로 연속 발송
 */
(function (global) {
  'use strict';

  let sceneRef = null;
  let addonGroup = null;
  let towerRed = null;
  let towerYellow = null;
  let towerGreen = null;
  let plcScreenCtx = null;
  let plcScreenTex = null;
  let visionScreenCtx = null;
  let visionScreenTex = null;

  // 직선 경로 저장 (points 배열)
  const paths = {};
  const pulses = [];
  let lastStep = -1;
  let lastPulseAt = 0;
  let netOk = true;
  let panelCollapsed = false;

  // 실시간 동적 스캐너 케이블 참조
  let dynamicCableLine = null;
  let dynamicCableTube = null;
  let dynamicLastKey = '';
  const tmpScannerPos = new THREE.Vector3();

  // 공통 기기 좌표 (기존 테이블: x=-6.25~+8.25, z=-5.35~+4.15)
  const POS_PLC    = { x: 6.7,  z: -2.5 };
  const POS_VISION = { x: 6.7,  z: 1.55 };
  const POS_ROBOT  = { x: -4.5, z: 3.2  };
  const FLOOR_Y    = 0.035;
  const TRAY_Y     = 4.45; // 상부 케이블 트레이 높이 (로봇/UF5/스캐너와 절대 겹치지 않도록 여유)
  const TRAY_X     = 7.75; // 테이블 우측 외곽

  const IO_DEFS = [
    { key: 'NET_OK',       label: 'NET IP대역 정상' },
    { key: 'DI12_PART_IN', label: 'DI12 워크피스 투입' },
    { key: 'DO15_SCAN',    label: 'DO15 3DU 스캔 트리거' },
    { key: 'DI16_SCAN_OK', label: 'DI16 스캔/ICP 완료' },
    { key: 'DO16_VIS_OK',  label: 'DO16 공차 판정 OK' },
    { key: 'ALM_TOL_NG',   label: 'ALM 공차초과 NG' },
    { key: 'DO17_ROBOT',   label: 'DO17 로봇 보정주행' },
    { key: 'DI18_DONE',    label: 'DI18 사이클 완료' }
  ];

  // 직각 폴리라인 보간기 (t in [0,1])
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

  function makeLabelSprite(text, borderColor, bgColor, textColor) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 60;
    const ctx = c.getContext('2d');
    ctx.fillStyle = bgColor || 'rgba(255,255,255,0.95)';
    ctx.fillRect(4, 6, 248, 48);
    ctx.strokeStyle = borderColor || '#0284c7';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 6, 248, 48);
    ctx.fillStyle = textColor || '#0f172a';
    ctx.font = 'bold 23px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 31);
    const tex = new THREE.CanvasTexture(c);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
    sp.scale.set(1.75, 0.42, 1);
    return sp;
  }

  function createScreenCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    const tex = new THREE.CanvasTexture(c);
    return { ctx, tex };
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
    ctx.fillText(`STEP : ${stepIdx} / 9`, 12, 58);
    ctx.fillText(`NET  : ${netOk ? '192.168.10.x OK' : 'SUBNET MISMATCH'}`, 12, 82);
    ctx.fillText(`DI12 : ${stepIdx >= 5 ? 'ON ' : 'OFF'}  DO15: ${stepIdx === 6 ? 'ON' : 'OFF'}`, 12, 108);
    ctx.fillText(`TOL  : ${isNg ? 'NG OVER!' : 'IN LIMIT'}`, 12, 134);
    plcScreenTex.needsUpdate = true;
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
    const stateTxt = stepIdx < 6 ? 'STANDBY' : (stepIdx === 6 ? '3DU SCANNING...' : (isNg ? 'CALC: NG OVER' : 'CALC: LOCKED OK'));
    ctx.fillText(stateTxt, 12, 54);

    ctx.fillStyle = '#fde68a';
    ctx.font = '12px monospace';
    if (shift) {
      const f = (v) => (v >= 0 ? '+' : '') + Number(v).toFixed(2);
      ctx.fillText(`dX:${f(shift.dx)} dY:${f(shift.dy)}`, 12, 84);
      ctx.fillText(`dZ:${f(shift.dz)} dRz:${f(shift.rz)}°`, 12, 106);
    }
    ctx.fillStyle = isNg ? '#ef4444' : '#4ade80';
    ctx.fillText(isNg ? 'SEND -> ALM_TOL_NG' : 'SEND -> [R|T] MATRIX', 12, 136);
    visionScreenTex.needsUpdate = true;
  }

  // 바닥 직선/직각 케이블 (덕트형)
  function createStraightFloorCable(name, rawPts, colorHex, radius = 0.042) {
    const pts = rawPts.map(p => new THREE.Vector3(p[0], p[1], p[2]));
    paths[name] = pts;
    const mat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.4, metalness: 0.3 });

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = a.distanceTo(b);
      if (len < 1e-4) continue;
      const geo = new THREE.CylinderGeometry(radius, radius, len, 10);
      const seg = new THREE.Mesh(geo, mat);
      const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
      seg.position.copy(mid);
      const dir = new THREE.Vector3().subVectors(b, a).normalize();
      seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      addonGroup.add(seg);

      // 코너 조인트 캡
      const cap = new THREE.Mesh(new THREE.SphereGeometry(radius * 1.18, 10, 10), mat);
      cap.position.copy(b);
      addonGroup.add(cap);
    }
  }

  // Vision PC <-> 3D Scanner 실시간 동적 직각 케이블 (상부 트레이 경유 -> 겹침 방지)
  function updateDynamicScannerCable(scannerRef) {
    if (!scannerRef || !addonGroup) return;
    scannerRef.updateMatrixWorld(true);
    scannerRef.getWorldPosition(tmpScannerPos);

    // 변경이 거의 없으면 재생성 생략 (성능 최적화)
    const key = `${tmpScannerPos.x.toFixed(2)},${tmpScannerPos.y.toFixed(2)},${tmpScannerPos.z.toFixed(2)}`;
    if (key === dynamicLastKey) return;
    dynamicLastKey = key;

    const topY = Math.max(TRAY_Y, tmpScannerPos.y + 1.05);
    const pts = [
      new THREE.Vector3(POS_VISION.x, 1.82, POS_VISION.z),          // Vision PC 모니터 상단
      new THREE.Vector3(TRAY_X,       1.82, POS_VISION.z),          // 우측 외곽 수평 인출
      new THREE.Vector3(TRAY_X,       topY, POS_VISION.z),          // 상부 트레이까지 수직 상승
      new THREE.Vector3(TRAY_X,       topY, tmpScannerPos.z),       // 스캐너 Z 라인으로 수평 이동
      new THREE.Vector3(tmpScannerPos.x, topY, tmpScannerPos.z),    // 스캐너 X 직상공까지 수평 이동
      new THREE.Vector3(tmpScannerPos.x, tmpScannerPos.y + 0.35, tmpScannerPos.z) // 스캐너 상단 커넥터 수직 하강
    ];
    paths.vision_scanner = pts;

    // 기존 동적 케이블 제거
    if (dynamicCableLine) { addonGroup.remove(dynamicCableLine); dynamicCableLine.geometry.dispose(); }
    if (dynamicCableTube) {
      dynamicCableTube.traverse(obj => { if (obj.geometry) obj.geometry.dispose(); });
      addonGroup.remove(dynamicCableTube);
    }

    // 시각 선명도를 위한 직각 튜브 그룹 + 코어 라인
    const tubeMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.35, metalness: 0.35 });
    const g = new THREE.Group();
    const r = 0.036;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = a.distanceTo(b);
      if (len < 1e-3) continue;
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 8), tubeMat);
      seg.position.addVectors(a, b).multiplyScalar(0.5);
      seg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3().subVectors(b, a).normalize());
      g.add(seg);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(r * 1.25, 8, 8), tubeMat);
      cap.position.copy(b);
      g.add(cap);
    }
    dynamicCableTube = g;
    addonGroup.add(dynamicCableTube);

    const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
    dynamicCableLine = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0x38bdf8 }));
    addonGroup.add(dynamicCableLine);
  }

  function emitPulse(name, colorHex, speed = 0.017, reverse = false) {
    const pts = paths[name];
    if (!pts || !addonGroup) return;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 12, 12),
      new THREE.MeshBasicMaterial({ color: colorHex })
    );
    addonGroup.add(mesh);
    pulses.push({ mesh, name, t: reverse ? 1 : 0, speed, reverse });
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

  function build3DModels() {
    addonGroup = new THREE.Group();
    addonGroup.name = 'plcCommAddonGroup';
    sceneRef.add(addonGroup);

    // 1) PLC 제어반
    const plcGroup = new THREE.Group();
    plcGroup.position.set(POS_PLC.x, 0, POS_PLC.z);
    addonGroup.add(plcGroup);

    const cabinet = new THREE.Mesh(
      new THREE.BoxGeometry(1.55, 2.35, 1.15),
      new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.45, metalness: 0.35 })
    );
    cabinet.position.set(0, 1.175, 0);
    plcGroup.add(cabinet);

    const doorTrim = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.57, 2.37, 1.17)),
      new THREE.LineBasicMaterial({ color: 0x94a3b8 })
    );
    doorTrim.position.copy(cabinet.position);
    plcGroup.add(doorTrim);

    const ps = createScreenCanvas(256, 160);
    plcScreenCtx = ps.ctx;
    plcScreenTex = ps.tex;
    const hmi = new THREE.Mesh(new THREE.PlaneGeometry(1.12, 0.7), new THREE.MeshBasicMaterial({ map: plcScreenTex }));
    hmi.position.set(0, 1.65, 0.585);
    plcGroup.add(hmi);

    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.06, 0.55, 12),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.6, roughness: 0.3 })
    );
    pole.position.set(0.45, 2.6, 0);
    plcGroup.add(pole);

    const lampGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.19, 16);
    towerGreen = new THREE.Mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 0.8 }));
    towerYellow = new THREE.Mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x78350f }));
    towerRed = new THREE.Mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x7f1d1d }));
    towerGreen.position.set(0.45, 2.98, 0);
    towerYellow.position.set(0.45, 3.19, 0);
    towerRed.position.set(0.45, 3.4, 0);
    plcGroup.add(towerGreen, towerYellow, towerRed);

    const plcLabel = makeLabelSprite('PLC PANEL', '#16a34a', 'rgba(255,255,255,0.95)', '#14532d');
    plcLabel.position.set(0, 4.05, 0);
    plcGroup.add(plcLabel);

    // 2) Vision PC 워크스테이션
    const visGroup = new THREE.Group();
    visGroup.position.set(POS_VISION.x, 0, POS_VISION.z);
    addonGroup.add(visGroup);

    const desk = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 1.05, 1.0),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.55, metalness: 0.25 })
    );
    desk.position.set(0, 0.525, 0);
    visGroup.add(desk);

    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.45, 0.18), new THREE.MeshStandardMaterial({ color: 0x64748b }));
    stand.position.set(0, 1.25, -0.05);
    visGroup.add(stand);

    const monitorBody = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.88, 0.1), new THREE.MeshStandardMaterial({ color: 0x1e293b }));
    monitorBody.position.set(0, 1.72, 0);
    monitorBody.rotation.y = -0.35;
    visGroup.add(monitorBody);

    const vs = createScreenCanvas(256, 160);
    visionScreenCtx = vs.ctx;
    visionScreenTex = vs.tex;
    const monitorFace = new THREE.Mesh(new THREE.PlaneGeometry(1.24, 0.76), new THREE.MeshBasicMaterial({ map: visionScreenTex }));
    monitorFace.position.set(0, 0, 0.056);
    monitorBody.add(monitorFace);

    const visLabel = makeLabelSprite('VISION PC', '#0284c7', 'rgba(255,255,255,0.95)', '#0c4a6e');
    visLabel.position.set(0, 2.55, 0);
    visGroup.add(visLabel);

    // 3) 작업창 바닥 직선/직각(90°) 케이블 3라인 (겹치지 않게 분리)
    // PLC <-> Robot (후방 외곽 직각 라인, 보라색)
    createStraightFloorCable('plc_robot', [
      [POS_PLC.x,   FLOOR_Y, POS_PLC.z - 0.58],
      [POS_PLC.x,   FLOOR_Y, -4.75],
      [POS_ROBOT.x, FLOOR_Y, -4.75],
      [POS_ROBOT.x, FLOOR_Y, POS_ROBOT.z - 0.2]
    ], 0xa855f7, 0.044);

    // Robot <-> Vision PC (전방 외곽 직각 라인, 시안)
    createStraightFloorCable('robot_vision', [
      [POS_ROBOT.x,  FLOOR_Y, POS_ROBOT.z + 0.3],
      [POS_ROBOT.x,  FLOOR_Y, 3.85],
      [POS_VISION.x, FLOOR_Y, 3.85],
      [POS_VISION.x, FLOOR_Y, POS_VISION.z + 0.5]
    ], 0x06b6d4, 0.044);

    // PLC <-> Vision PC (우측 직선 라인, 초록색)
    createStraightFloorCable('plc_vision', [
      [POS_PLC.x,    FLOOR_Y, POS_PLC.z + 0.58],
      [POS_VISION.x, FLOOR_Y, POS_VISION.z - 0.5]
    ], 0x22c55e, 0.046);

    // Sensor(작업물 영역) -> PLC (바닥 우측 직각 라인, 주황색)
    createStraightFloorCable('sensor_plc', [
      [2.1,          FLOOR_Y, -1.6],
      [2.1,          FLOOR_Y, -2.5],
      [POS_PLC.x - 0.78, FLOOR_Y, POS_PLC.z]
    ], 0xf97316, 0.038);

    drawPlcScreen(0, false);
    drawVisionScreen(0, false, null);
  }

  function injectPanel() {
    if (document.getElementById('plcAddonPanel')) return;
    const slot = document.getElementById('plcCommSlot');

    const panel = document.createElement('div');
    panel.id = 'plcAddonPanel';
    panel.className = 'bg-white/95 backdrop-blur-md rounded-xl shadow-lg border border-slate-300 text-xs overflow-hidden shrink-0';

    panel.innerHTML = `
      <div id="plcAddonHeader" style="display:flex;align-items:center;justify-content:space-between;padding:6px 9px;background:#0f172a;color:#fff;cursor:pointer;">
        <div style="display:flex;align-items:center;gap:6px;font-size:11px;font-weight:800;">
          <span id="plcAddonLampDot" style="width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 6px #22c55e;"></span>
          <span>PLC 통신 · V0.2.1</span>
          <span style="background:#f59e0b;color:#0f172a;font-size:8.5px;font-weight:900;padding:1px 4px;border-radius:4px;">BETA</span>
        </div>
        <span id="plcAddonToggleIcon" style="font-size:11px;color:#94a3b8;">▾</span>
      </div>
      <div id="plcAddonBody" style="padding:7px 9px;display:flex;flex-direction:column;gap:5px;">
        <div id="plcCommFlowText" style="font-size:10px;font-weight:700;color:#0369a1;background:#e0f2fe;border:1px solid #bae6fd;border-radius:6px;padding:3px 6px;text-align:center;">
          STANDBY · 대기 중
        </div>
        <div id="plcAddonIoList" style="display:grid;grid-template-columns:1fr 1fr;gap:3px;"></div>
        <details style="border-top:1px solid #e2e8f0;padding-top:4px;">
          <summary style="font-size:10px;font-weight:800;color:#334155;cursor:pointer;user-select:none;">🌐 IP 대역 검증 (/24)</summary>
          <div style="display:flex;flex-direction:column;gap:2px;margin-top:4px;font-family:monospace;font-size:9.5px;">
            <label style="display:flex;justify-content:space-between;align-items:center;">PLC <input id="addonIpPlc" value="192.168.10.10" style="width:118px;border:1px solid #cbd5e1;border-radius:4px;padding:1px 4px;font-size:9.5px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Vision <input id="addonIpVis" value="192.168.10.20" style="width:118px;border:1px solid #cbd5e1;border-radius:4px;padding:1px 4px;font-size:9.5px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Scanner <input id="addonIpScan" value="192.168.10.30" style="width:118px;border:1px solid #cbd5e1;border-radius:4px;padding:1px 4px;font-size:9.5px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Robot <input id="addonIpRob" value="192.168.10.40" style="width:118px;border:1px solid #cbd5e1;border-radius:4px;padding:1px 4px;font-size:9.5px;"/></label>
            <div style="display:flex;gap:4px;margin-top:3px;">
              <button id="addonVerifyBtn" type="button" style="flex:1;background:#0284c7;color:#fff;border:none;border-radius:4px;padding:3px;font-size:9.5px;font-weight:700;cursor:pointer;">검증</button>
              <button id="addonFixBtn" type="button" style="flex:1;background:#e2e8f0;color:#0f172a;border:none;border-radius:4px;padding:3px;font-size:9.5px;font-weight:700;cursor:pointer;">정상화</button>
            </div>
            <div id="addonNetMsg" style="font-size:9px;color:#15803d;font-weight:700;">✓ 192.168.10.x 정상</div>
          </div>
        </details>
      </div>
    `;

    if (slot) {
      slot.appendChild(panel);
    } else {
      panel.style.cssText = 'position:fixed;right:14px;top:66px;width:248px;z-index:40;';
      document.body.appendChild(panel);
    }

    document.getElementById('plcAddonHeader').addEventListener('click', () => {
      panelCollapsed = !panelCollapsed;
      document.getElementById('plcAddonBody').style.display = panelCollapsed ? 'none' : 'flex';
      document.getElementById('plcAddonToggleIcon').textContent = panelCollapsed ? '▸' : '▾';
    });

    document.getElementById('addonVerifyBtn').addEventListener('click', verifyNetwork);
    document.getElementById('addonFixBtn').addEventListener('click', () => {
      document.getElementById('addonIpPlc').value = '192.168.10.10';
      document.getElementById('addonIpVis').value = '192.168.10.20';
      document.getElementById('addonIpScan').value = '192.168.10.30';
      document.getElementById('addonIpRob').value = '192.168.10.40';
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
    const ids = ['addonIpPlc', 'addonIpVis', 'addonIpScan', 'addonIpRob'];
    const parsed = ids.map(id => parseIp(document.getElementById(id).value));
    const msg = document.getElementById('addonNetMsg');
    if (parsed.some(p => !p)) {
      netOk = false; msg.style.color = '#dc2626'; msg.textContent = '⚠ IPv4 형식 오류'; return;
    }
    const sub = `${parsed[0][0]}.${parsed[0][1]}.${parsed[0][2]}`;
    const same = parsed.every(p => `${p[0]}.${p[1]}.${p[2]}` === sub);
    const uniq = new Set(parsed.map(p => p.join('.'))).size === 4;
    if (!same || !uniq) {
      netOk = false; msg.style.color = '#dc2626';
      msg.textContent = !same ? '⚠ 서브넷 불일치 (/24)' : '⚠ 중복 IP 감지';
      return;
    }
    netOk = true; msg.style.color = '#15803d'; msg.textContent = `✓ ${sub}.x 정상`;
  }

  function renderIo(ioMap) {
    const el = document.getElementById('plcAddonIoList');
    if (!el) return;
    el.innerHTML = IO_DEFS.map(d => {
      const on = !!ioMap[d.key];
      const isAlarm = d.key === 'ALM_TOL_NG' && on;
      const color = isAlarm ? '#ef4444' : (on ? '#22c55e' : '#cbd5e1');
      const glow = on ? `box-shadow:0 0 5px ${color};` : '';
      const short = d.label.split(' ')[0];
      return `<div title="${d.label}" style="display:flex;align-items:center;justify-content:space-between;font-size:9.5px;font-family:monospace;padding:2px 5px;border-radius:4px;background:${isAlarm ? '#fef2f2' : '#f8fafc'};border:1px solid ${isAlarm ? '#fca5a5' : '#e2e8f0'};">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${short}</span>
        <span style="width:7px;height:7px;border-radius:50%;background:${color};${glow}flex-shrink:0;"></span>
      </div>`;
    }).join('');
  }

  // 스텝별 신호 펄스 연속 발송 (PLC / Vision / Scanner / Robot 모두 가시화)
  function dispatchStepPulses(stepIdx, isNg) {
    if (stepIdx === 0) {
      emitPulse('plc_vision', 0x22c55e, 0.012, false);
    } else if (stepIdx >= 1 && stepIdx <= 4) {
      emitPulse('plc_robot', 0xa855f7, 0.015, false);
      emitPulse('plc_vision', 0x22c55e, 0.018, false);
    } else if (stepIdx === 5) {
      emitPulse('sensor_plc', 0xf97316, 0.02, false);
      emitPulse('plc_vision', 0x22c55e, 0.018, false);
    } else if (stepIdx === 6) {
      emitPulse('plc_vision', 0x22c55e, 0.02, false);
      emitPulse('vision_scanner', 0x0ea5e9, 0.018, false);
    } else if (stepIdx === 7) {
      emitPulse('vision_scanner', 0x38bdf8, 0.018, true);
      emitPulse('plc_vision', isNg ? 0xef4444 : 0x22c55e, 0.02, true);
      if (!isNg) emitPulse('robot_vision', 0x06b6d4, 0.016, true);
    } else if (stepIdx === 8) {
      if (isNg) {
        emitPulse('plc_robot', 0xef4444, 0.02, false);
      } else {
        emitPulse('plc_robot', 0xa855f7, 0.018, false);
        emitPulse('robot_vision', 0x06b6d4, 0.016, true);
      }
    } else if (stepIdx === 9) {
      emitPulse('plc_robot', isNg ? 0xef4444 : 0x22c55e, 0.017, true);
      emitPulse('plc_vision', isNg ? 0xef4444 : 0x22c55e, 0.018, true);
    }
  }

  function onStepChanged(stepIdx, isNg, shift) {
    const io = {
      NET_OK: netOk,
      DI12_PART_IN: stepIdx >= 5,
      DO15_SCAN: stepIdx === 6,
      DI16_SCAN_OK: stepIdx >= 7,
      DO16_VIS_OK: stepIdx >= 7 && !isNg,
      ALM_TOL_NG: stepIdx >= 7 && isNg,
      DO17_ROBOT: stepIdx === 8 && !isNg,
      DI18_DONE: stepIdx === 9
    };
    renderIo(io);
    drawPlcScreen(stepIdx, isNg);
    drawVisionScreen(stepIdx, isNg, shift);

    const flowEl = document.getElementById('plcCommFlowText');
    const dotEl = document.getElementById('plcAddonLampDot');

    let lamp = 'ok';
    let flow = 'STANDBY · 대기 중';
    if (stepIdx === 0) { lamp = 'ok'; flow = 'PLC ↔ Vision Heartbeat 대기'; }
    else if (stepIdx >= 1 && stepIdx <= 4) { lamp = 'busy'; flow = 'PLC → Robot · Vision (UF5 기준)'; }
    else if (stepIdx === 5) { lamp = 'busy'; flow = 'Sensor → PLC → Vision (DI12)'; }
    else if (stepIdx === 6) { lamp = 'busy'; flow = 'PLC → Vision → Scanner (DO15)'; }
    else if (stepIdx === 7) {
      lamp = isNg ? 'ng' : 'ok';
      flow = isNg ? '⚠ Vision → PLC (NG 인터락!)' : 'Vision → PLC · Robot ([R|T])';
    } else if (stepIdx === 8) {
      lamp = isNg ? 'ng' : 'ok';
      flow = isNg ? '⚠ 인터락: 로봇 안전 복귀' : 'PLC · Vision → Robot (UF6 주행)';
    } else if (stepIdx === 9) {
      lamp = isNg ? 'ng' : 'ok';
      flow = isNg ? '사이클 중단 (NG 정지)' : '✓ Robot → PLC · Vision 완료';
    }

    setTowerLamp(lamp);
    if (flowEl) {
      flowEl.textContent = flow;
      flowEl.style.background = lamp === 'ng' ? '#fee2e2' : (lamp === 'busy' ? '#fef3c7' : '#dcfce7');
      flowEl.style.borderColor = lamp === 'ng' ? '#fca5a5' : (lamp === 'busy' ? '#fcd34d' : '#86efac');
      flowEl.style.color = lamp === 'ng' ? '#991b1b' : (lamp === 'busy' ? '#92400e' : '#166534');
    }
    if (dotEl) {
      const c = lamp === 'ng' ? '#ef4444' : (lamp === 'busy' ? '#f59e0b' : '#22c55e');
      dotEl.style.background = c;
      dotEl.style.boxShadow = `0 0 6px ${c}`;
    }

    dispatchStepPulses(stepIdx, isNg);
    lastPulseAt = performance.now();
  }

  global.PlcCommAddon = {
    VERSION: 'V0.2.1 (Dec.20)',
    init(scene) {
      sceneRef = scene;
      build3DModels();
      injectPanel();
      lastStep = -1;
      lastPulseAt = 0;
    },
    update(stepIdx, isNg, shift, scannerRef) {
      if (scannerRef) updateDynamicScannerCable(scannerRef);

      const now = performance.now();
      if (stepIdx !== lastStep) {
        lastStep = stepIdx;
        onStepChanged(stepIdx, !!isNg, shift);
      } else if (now - lastPulseAt > 950) {
        // 같은 스텝에 머무는 동안에도 통신 신호가 살아있음을 연속 표현
        dispatchStepPulses(stepIdx, !!isNg);
        lastPulseAt = now;
      }

      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        p.t += p.reverse ? -p.speed : p.speed;
        if (p.t < 0 || p.t > 1) {
          addonGroup.remove(p.mesh);
          p.mesh.geometry.dispose();
          p.mesh.material.dispose();
          pulses.splice(i, 1);
        } else {
          const pts = paths[p.name];
          if (pts) p.mesh.position.copy(samplePolyline(pts, p.t));
        }
      }
    }
  };
})(window);
