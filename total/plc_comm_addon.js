/**
 * ATM Total Integration Simulator V0.2.2 (Dec.20) - PLC & Communication Addon
 *
 * - 좌측 사이드바 #plcCommSlot 내장 (공정단계 제어 창 아래 ~ 6축 관절 조정 창 위)
 * - 깔끔한 4라인 배선:
 *    1) PLC <-> Robot      (바닥 후방 직각 덕트, 보라색)
 *    2) Robot <-> Vision   (바닥 전방 직각 덕트, 시안)
 *    3) PLC <-> Vision     (우측 직선 라인, 초록색)
 *    4) Vision <-> Scanner (상부 직교 실시간 동적 케이블, 파란색)
 * - 모든 케이블 끝단에 커넥터 블록 표시 + 스텝별 연속 신호 펄스 흐름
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

  const paths = {};
  const pulses = [];
  let lastStep = -1;
  let lastPulseAt = 0;
  let netOk = true;
  let panelCollapsed = false;

  // 실시간 동적 스캐너 케이블
  let dynamicCableGroup = null;
  let dynamicLastKey = '';
  const tmpScannerPos = new THREE.Vector3();

  // 기기 기준 좌표
  const POS_PLC    = { x: 6.7,  z: -2.5 };
  const POS_VISION = { x: 6.7,  z: 1.55 };
  const POS_ROBOT  = { x: -4.5, z: 3.2  };
  const FLOOR_Y    = 0.04;
  const TRAY_Y     = 4.75; // 상부 트레이 높이 (로봇/UF5/스캐너와 완전 분리)

  const IO_DEFS = [
    { key: 'NET_OK',       label: 'NET IP대역' },
    { key: 'DI12_PART_IN', label: 'DI12 투입' },
    { key: 'DO15_SCAN',    label: 'DO15 스캔' },
    { key: 'DI16_SCAN_OK', label: 'DI16 정합' },
    { key: 'DO16_VIS_OK',  label: 'DO16 OK' },
    { key: 'ALM_TOL_NG',   label: 'ALM NG' },
    { key: 'DO17_ROBOT',   label: 'DO17 주행' },
    { key: 'DI18_DONE',    label: 'DI18 완료' }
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

  function makeLabelSprite(text, borderColor, textColor) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 56;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    ctx.fillRect(4, 5, 248, 46);
    ctx.strokeStyle = borderColor || '#0284c7';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 5, 248, 46);
    ctx.fillStyle = textColor || '#0f172a';
    ctx.font = 'bold 23px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 29);
    const tex = new THREE.CanvasTexture(c);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
    sp.scale.set(1.75, 0.39, 1);
    return sp;
  }

  function createScreenCanvas() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 160;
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
    ctx.fillText(`NET  : ${netOk ? '192.168.10.x OK' : 'SUBNET ERROR'}`, 12, 82);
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

  function addConnector(pos, colorHex) {
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.14, 0.18),
      new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.35, metalness: 0.4 })
    );
    box.position.copy(pos);
    addonGroup.add(box);
  }

  // 깔끔한 바닥 직각(90°) 케이블
  function createStraightFloorCable(name, rawPts, colorHex, radius = 0.048) {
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
    addConnector(pts[0], colorHex);
    addConnector(pts[pts.length - 1], colorHex);
  }

  // Vision PC <-> 3D Scanner 실시간 동적 직교 케이블 (단일 그룹, 중복 선 없음)
  function updateDynamicScannerCable(scannerRef) {
    if (!scannerRef || !addonGroup) return;
    scannerRef.updateMatrixWorld(true);
    scannerRef.getWorldPosition(tmpScannerPos);

    const key = `${tmpScannerPos.x.toFixed(2)},${tmpScannerPos.y.toFixed(2)},${tmpScannerPos.z.toFixed(2)}`;
    if (key === dynamicLastKey) return;
    dynamicLastKey = key;

    const topY = Math.max(TRAY_Y, tmpScannerPos.y + 1.0);
    const pts = [
      new THREE.Vector3(POS_VISION.x,     2.05, POS_VISION.z),     // Vision PC 상단 커넥터
      new THREE.Vector3(POS_VISION.x,     topY, POS_VISION.z),     // 수직 상승 (우측 공간)
      new THREE.Vector3(POS_VISION.x,     topY, tmpScannerPos.z),  // 스캐너 Z 정렬 수평 이동
      new THREE.Vector3(tmpScannerPos.x,  topY, tmpScannerPos.z),  // 스캐너 X 직상공 수평 이동
      new THREE.Vector3(tmpScannerPos.x,  tmpScannerPos.y + 0.34, tmpScannerPos.z) // 스캐너 상단 수직 하강
    ];
    paths.vision_scanner = pts;

    if (dynamicCableGroup) {
      dynamicCableGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); });
      addonGroup.remove(dynamicCableGroup);
    }

    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.35, metalness: 0.35 });
    const r = 0.04;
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
    // 양단 커넥터 블록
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

  function emitPulse(name, colorHex, speed = 0.017, reverse = false) {
    const pts = paths[name];
    if (!pts || !addonGroup) return;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.125, 12, 12),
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

    const ps = createScreenCanvas();
    plcScreenCtx = ps.ctx; plcScreenTex = ps.tex;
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

    const plcLabel = makeLabelSprite('PLC PANEL', '#16a34a', '#14532d');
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

    const stand = new THREE.Mesh(
      new THREE.BoxGeometry(0.2, 0.45, 0.18),
      new THREE.MeshStandardMaterial({ color: 0x64748b })
    );
    stand.position.set(0, 1.25, -0.05);
    visGroup.add(stand);

    const monitorBody = new THREE.Mesh(
      new THREE.BoxGeometry(1.38, 0.88, 0.1),
      new THREE.MeshStandardMaterial({ color: 0x1e293b })
    );
    monitorBody.position.set(0, 1.72, 0);
    monitorBody.rotation.y = -0.35;
    visGroup.add(monitorBody);

    const vs = createScreenCanvas();
    visionScreenCtx = vs.ctx; visionScreenTex = vs.tex;
    const monitorFace = new THREE.Mesh(new THREE.PlaneGeometry(1.24, 0.76), new THREE.MeshBasicMaterial({ map: visionScreenTex }));
    monitorFace.position.set(0, 0, 0.056);
    monitorBody.add(monitorFace);

    const visLabel = makeLabelSprite('VISION PC', '#0284c7', '#0c4a6e');
    visLabel.position.set(0, 2.55, 0);
    visGroup.add(visLabel);

    // 3) 깔끔한 바닥 직각 배선 3라인 (겹침 ZERO)
    // PLC <-> Robot (후방 외곽 덕트, 보라색)
    createStraightFloorCable('plc_robot', [
      [POS_PLC.x,   FLOOR_Y, POS_PLC.z - 0.6],
      [POS_PLC.x,   FLOOR_Y, -4.4],
      [POS_ROBOT.x, FLOOR_Y, -4.4],
      [POS_ROBOT.x, FLOOR_Y, POS_ROBOT.z - 0.5]
    ], 0xa855f7, 0.048);

    // Robot <-> Vision PC (전방 외곽 덕트, 시안)
    createStraightFloorCable('robot_vision', [
      [POS_ROBOT.x,  FLOOR_Y, POS_ROBOT.z + 0.45],
      [POS_ROBOT.x,  FLOOR_Y, 3.8],
      [POS_VISION.x, FLOOR_Y, 3.8],
      [POS_VISION.x, FLOOR_Y, POS_VISION.z + 0.52]
    ], 0x06b6d4, 0.048);

    // PLC <-> Vision PC (우측 일직선, 초록색)
    createStraightFloorCable('plc_vision', [
      [POS_PLC.x,    FLOOR_Y, POS_PLC.z + 0.6],
      [POS_VISION.x, FLOOR_Y, POS_VISION.z - 0.52]
    ], 0x22c55e, 0.052);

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
      <div id="plcAddonHeader" style="display:flex;align-items:center;justify-content:space-between;padding:5px 8px;background:#0f172a;color:#fff;cursor:pointer;">
        <div style="display:flex;align-items:center;gap:5px;font-size:10.5px;font-weight:800;">
          <span id="plcAddonLampDot" style="width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 6px #22c55e;"></span>
          <span>PLC 통신 · V0.2.2</span>
        </div>
        <span id="plcAddonToggleIcon" style="font-size:10px;color:#94a3b8;">▾</span>
      </div>
      <div id="plcAddonBody" style="padding:6px 8px;display:flex;flex-direction:column;gap:4px;">
        <div id="plcCommFlowText" style="font-size:9.5px;font-weight:700;color:#0369a1;background:#e0f2fe;border:1px solid #bae6fd;border-radius:5px;padding:3px 5px;text-align:center;">
          STANDBY · 대기 중
        </div>
        <div id="plcAddonIoList" style="display:grid;grid-template-columns:1fr 1fr;gap:2px;"></div>
        <details style="border-top:1px solid #e2e8f0;padding-top:3px;">
          <summary style="font-size:9.5px;font-weight:800;color:#334155;cursor:pointer;user-select:none;">🌐 IP 대역 검증 (/24)</summary>
          <div style="display:flex;flex-direction:column;gap:2px;margin-top:3px;font-family:monospace;font-size:9px;">
            <label style="display:flex;justify-content:space-between;align-items:center;">PLC <input id="addonIpPlc" value="192.168.10.10" style="width:112px;border:1px solid #cbd5e1;border-radius:3px;padding:1px 3px;font-size:9px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Vis <input id="addonIpVis" value="192.168.10.20" style="width:112px;border:1px solid #cbd5e1;border-radius:3px;padding:1px 3px;font-size:9px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Scn <input id="addonIpScan" value="192.168.10.30" style="width:112px;border:1px solid #cbd5e1;border-radius:3px;padding:1px 3px;font-size:9px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Rob <input id="addonIpRob" value="192.168.10.40" style="width:112px;border:1px solid #cbd5e1;border-radius:3px;padding:1px 3px;font-size:9px;"/></label>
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
      msg.textContent = !same ? '⚠ 서브넷 불일치' : '⚠ 중복 IP';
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
      return `<div style="display:flex;align-items:center;justify-content:space-between;font-size:9px;font-family:monospace;padding:2px 4px;border-radius:3px;background:${isAlarm ? '#fef2f2' : '#f8fafc'};border:1px solid ${isAlarm ? '#fca5a5' : '#e2e8f0'};">
        <span style="white-space:nowrap;">${d.label}</span>
        <span style="width:6.5px;height:6.5px;border-radius:50%;background:${color};${glow}flex-shrink:0;"></span>
      </div>`;
    }).join('');
  }

  function dispatchStepPulses(stepIdx, isNg) {
    if (stepIdx === 0) {
      emitPulse('plc_vision', 0x22c55e, 0.014, false);
    } else if (stepIdx >= 1 && stepIdx <= 4) {
      emitPulse('plc_robot', 0xa855f7, 0.015, false);
      emitPulse('plc_vision', 0x22c55e, 0.02, false);
    } else if (stepIdx === 5) {
      emitPulse('plc_vision', 0x22c55e, 0.02, false);
      emitPulse('robot_vision', 0x06b6d4, 0.016, false);
    } else if (stepIdx === 6) {
      emitPulse('plc_vision', 0x22c55e, 0.022, false);
      emitPulse('vision_scanner', 0x0ea5e9, 0.018, false);
    } else if (stepIdx === 7) {
      emitPulse('vision_scanner', 0x38bdf8, 0.018, true);
      emitPulse('plc_vision', isNg ? 0xef4444 : 0x22c55e, 0.022, true);
      if (!isNg) emitPulse('robot_vision', 0x06b6d4, 0.017, true);
    } else if (stepIdx === 8) {
      if (isNg) emitPulse('plc_robot', 0xef4444, 0.02, false);
      else {
        emitPulse('plc_robot', 0xa855f7, 0.018, false);
        emitPulse('robot_vision', 0x06b6d4, 0.017, true);
      }
    } else if (stepIdx === 9) {
      emitPulse('plc_robot', isNg ? 0xef4444 : 0x22c55e, 0.018, true);
      emitPulse('plc_vision', isNg ? 0xef4444 : 0x22c55e, 0.02, true);
    }
  }

  function onStepChanged(stepIdx, isNg, shift) {
    renderIo({
      NET_OK: netOk,
      DI12_PART_IN: stepIdx >= 5,
      DO15_SCAN: stepIdx === 6,
      DI16_SCAN_OK: stepIdx >= 7,
      DO16_VIS_OK: stepIdx >= 7 && !isNg,
      ALM_TOL_NG: stepIdx >= 7 && isNg,
      DO17_ROBOT: stepIdx === 8 && !isNg,
      DI18_DONE: stepIdx === 9
    });
    drawPlcScreen(stepIdx, isNg);
    drawVisionScreen(stepIdx, isNg, shift);

    const flowEl = document.getElementById('plcCommFlowText');
    const dotEl = document.getElementById('plcAddonLampDot');

    let lamp = 'ok';
    let flow = 'STANDBY';
    if (stepIdx === 0) { lamp = 'ok'; flow = 'PLC ↔ Vision 대기'; }
    else if (stepIdx >= 1 && stepIdx <= 4) { lamp = 'busy'; flow = 'PLC → Robot · Vision'; }
    else if (stepIdx === 5) { lamp = 'busy'; flow = 'PLC ↔ Vision · Robot (DI12)'; }
    else if (stepIdx === 6) { lamp = 'busy'; flow = 'PLC → Vision → Scanner'; }
    else if (stepIdx === 7) {
      lamp = isNg ? 'ng' : 'ok';
      flow = isNg ? '⚠ Vision → PLC (NG 인터락)' : 'Vision → PLC · Robot [R|T]';
    } else if (stepIdx === 8) {
      lamp = isNg ? 'ng' : 'ok';
      flow = isNg ? '⚠ 로봇 안전 복귀' : 'PLC · Vision → Robot 주행';
    } else if (stepIdx === 9) {
      lamp = isNg ? 'ng' : 'ok';
      flow = isNg ? '사이클 중단 (NG)' : '✓ Robot → PLC 완료';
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
    VERSION: 'V0.2.2 (Dec.20)',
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
      } else if (now - lastPulseAt > 900) {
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
