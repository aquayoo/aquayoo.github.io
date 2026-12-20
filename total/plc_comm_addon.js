/**
 * ATM Total Integration Simulator V0.2 (Dec.20) - PLC & Communication Addon
 *
 * uf6_pc.html 원본 3D 씬을 그대로 유지하면서,
 * net_comm.html 스타일의 PLC 제어반 · 타워램프 · Vision PC ·
 * 통신 케이블 · 패킷 신호 펄스 · I/O 핸드셰이크 · IP 대역 검증을 추가합니다.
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

  const cables = {};
  const pulses = [];
  let lastStep = -1;
  let netOk = true;
  let panelCollapsed = false;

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

  function makeLabelSprite(text, borderColor, bgColor, textColor) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 60;
    const ctx = c.getContext('2d');
    ctx.fillStyle = bgColor || 'rgba(255,255,255,0.92)';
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

  function createCable(name, pts, colorHex) {
    const curve = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(p[0], p[1], p[2])));
    const geo = new THREE.TubeGeometry(curve, 32, 0.042, 8, false);
    const mat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.45, metalness: 0.35 });
    const mesh = new THREE.Mesh(geo, mat);
    addonGroup.add(mesh);
    cables[name] = curve;
  }

  function emitPulse(name, colorHex, speed = 0.018, reverse = false) {
    const curve = cables[name];
    if (!curve || !addonGroup) return;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.115, 12, 12),
      new THREE.MeshBasicMaterial({ color: colorHex })
    );
    addonGroup.add(mesh);
    pulses.push({ mesh, curve, t: reverse ? 1 : 0, speed, reverse });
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

    // 1) PLC 제어반 (테이블 우측 후방: x=6.7, z=-2.5)
    const plcGroup = new THREE.Group();
    plcGroup.position.set(6.7, 0, -2.5);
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

    // PLC 전면 HMI 화면
    const ps = createScreenCanvas(256, 160);
    plcScreenCtx = ps.ctx;
    plcScreenTex = ps.tex;
    const hmi = new THREE.Mesh(
      new THREE.PlaneGeometry(1.12, 0.7),
      new THREE.MeshBasicMaterial({ map: plcScreenTex })
    );
    hmi.position.set(0, 1.65, 0.585);
    plcGroup.add(hmi);

    // 타워램프 기둥 + 3단 램프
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

    // 2) Vision PC 워크스테이션 (테이블 우측 전방: x=6.7, z=1.55)
    const visGroup = new THREE.Group();
    visGroup.position.set(6.7, 0, 1.55);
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

    const vs = createScreenCanvas(256, 160);
    visionScreenCtx = vs.ctx;
    visionScreenTex = vs.tex;
    const monitorFace = new THREE.Mesh(
      new THREE.PlaneGeometry(1.24, 0.76),
      new THREE.MeshBasicMaterial({ map: visionScreenTex })
    );
    monitorFace.position.set(0, 0, 0.056);
    monitorBody.add(monitorFace);

    const visLabel = makeLabelSprite('VISION PC', '#0284c7', 'rgba(255,255,255,0.95)', '#0c4a6e');
    visLabel.position.set(0, 2.55, 0);
    visGroup.add(visLabel);

    // 3) 통신 케이블 4라인 (테이블 바닥/공중 배선)
    createCable('sensor_plc',     [[1.5, 0.08, 0.5],  [4.0, 0.08, -1.6], [6.0, 0.35, -2.5]], 0xf97316); // 워크피스 센서 -> PLC
    createCable('plc_vision',     [[6.7, 0.7, -1.9],  [7.05, 0.65, -0.2], [6.7, 0.7, 1.05]], 0x22c55e); // PLC <-> Vision PC
    createCable('vision_scanner', [[6.2, 1.6, 1.3],   [4.4, 2.2, 0.1],   [2.2, 3.05, -0.5]], 0x0ea5e9); // Vision <-> 3D Scanner
    createCable('plc_robot',      [[6.0, 0.25, -2.9], [1.2, 0.12, -3.9], [-3.8, 0.2, -0.5], [-4.5, 0.35, 2.4]], 0xa855f7); // PLC <-> Robot

    drawPlcScreen(0, false);
    drawVisionScreen(0, false, null);
  }

  function injectFloatingPanel() {
    if (document.getElementById('plcAddonPanel')) return;
    const panel = document.createElement('div');
    panel.id = 'plcAddonPanel';
    panel.style.cssText = [
      'position:fixed',
      'right:14px',
      'top:66px',
      'width:248px',
      'z-index:40',
      'background:rgba(255,255,255,0.94)',
      'backdrop-filter:blur(8px)',
      'border:1.5px solid #cbd5e1',
      'border-radius:12px',
      'box-shadow:0 8px 24px rgba(15,23,42,0.14)',
      'font-family:ui-sans-serif,system-ui,-apple-system,sans-serif',
      'color:#0f172a',
      'overflow:hidden'
    ].join(';');

    panel.innerHTML = `
      <div id="plcAddonHeader" style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:#0f172a;color:#fff;cursor:pointer;">
        <div style="display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:800;">
          <span id="plcAddonLampDot" style="width:9px;height:9px;border-radius:50%;background:#22c55e;box-shadow:0 0 6px #22c55e;"></span>
          <span>PLC 통신 · V0.2</span>
          <span style="background:#f59e0b;color:#0f172a;font-size:9px;font-weight:900;padding:1px 5px;border-radius:4px;">BETA</span>
        </div>
        <span id="plcAddonToggleIcon" style="font-size:11px;color:#94a3b8;">▾</span>
      </div>
      <div id="plcAddonBody" style="padding:8px 10px;display:flex;flex-direction:column;gap:7px;">
        <div id="plcCommFlowText" style="font-size:10.5px;font-weight:700;color:#0369a1;background:#e0f2fe;border:1px solid #bae6fd;border-radius:6px;padding:4px 6px;text-align:center;">
          STANDBY · 대기 중
        </div>
        <div id="plcAddonIoList" style="display:grid;grid-template-columns:1fr;gap:3px;"></div>
        <details style="border-top:1px solid #e2e8f0;padding-top:6px;">
          <summary style="font-size:10.5px;font-weight:800;color:#334155;cursor:pointer;user-select:none;">🌐 IP 대역 검증 (/24)</summary>
          <div style="display:flex;flex-direction:column;gap:3px;margin-top:5px;font-family:monospace;font-size:10px;">
            <label style="display:flex;justify-content:space-between;align-items:center;">PLC <input id="addonIpPlc" value="192.168.10.10" style="width:128px;border:1px solid #cbd5e1;border-radius:4px;padding:2px 4px;font-size:10px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Vision <input id="addonIpVis" value="192.168.10.20" style="width:128px;border:1px solid #cbd5e1;border-radius:4px;padding:2px 4px;font-size:10px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Scanner <input id="addonIpScan" value="192.168.10.30" style="width:128px;border:1px solid #cbd5e1;border-radius:4px;padding:2px 4px;font-size:10px;"/></label>
            <label style="display:flex;justify-content:space-between;align-items:center;">Robot <input id="addonIpRob" value="192.168.10.40" style="width:128px;border:1px solid #cbd5e1;border-radius:4px;padding:2px 4px;font-size:10px;"/></label>
            <div style="display:flex;gap:4px;margin-top:3px;">
              <button id="addonVerifyBtn" type="button" style="flex:1;background:#0284c7;color:#fff;border:none;border-radius:5px;padding:4px;font-size:10px;font-weight:700;cursor:pointer;">검증</button>
              <button id="addonFixBtn" type="button" style="flex:1;background:#e2e8f0;color:#0f172a;border:none;border-radius:5px;padding:4px;font-size:10px;font-weight:700;cursor:pointer;">정상화</button>
            </div>
            <div id="addonNetMsg" style="font-size:9.5px;color:#15803d;font-weight:700;margin-top:2px;">✓ 192.168.10.x 정상 연결</div>
          </div>
        </details>
      </div>
    `;

    document.body.appendChild(panel);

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
      netOk = false;
      msg.style.color = '#dc2626';
      msg.textContent = '⚠ IPv4 형식 오류';
      return;
    }
    const sub = `${parsed[0][0]}.${parsed[0][1]}.${parsed[0][2]}`;
    const same = parsed.every(p => `${p[0]}.${p[1]}.${p[2]}` === sub);
    const uniq = new Set(parsed.map(p => p.join('.'))).size === 4;
    if (!same || !uniq) {
      netOk = false;
      msg.style.color = '#dc2626';
      msg.textContent = !same ? '⚠ 서브넷 불일치 (/24)' : '⚠ 중복 IP 감지';
      return;
    }
    netOk = true;
    msg.style.color = '#15803d';
    msg.textContent = `✓ ${sub}.x 정상 연결`;
  }

  function renderIo(ioMap) {
    const el = document.getElementById('plcAddonIoList');
    if (!el) return;
    el.innerHTML = IO_DEFS.map(d => {
      const on = !!ioMap[d.key];
      const isAlarm = d.key === 'ALM_TOL_NG' && on;
      const color = isAlarm ? '#ef4444' : (on ? '#22c55e' : '#cbd5e1');
      const glow = on ? `box-shadow:0 0 6px ${color};` : '';
      return `<div style="display:flex;align-items:center;justify-content:space-between;font-size:10px;font-family:monospace;padding:2px 6px;border-radius:4px;background:${isAlarm ? '#fef2f2' : '#f8fafc'};border:1px solid ${isAlarm ? '#fca5a5' : '#e2e8f0'};">
        <span>${d.label}</span>
        <span style="width:8px;height:8px;border-radius:50%;background:${color};${glow}"></span>
      </div>`;
    }).join('');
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
    if (stepIdx === 0) { lamp = 'ok'; flow = 'PLC · Vision · Robot 대기'; }
    else if (stepIdx >= 1 && stepIdx <= 4) { lamp = 'busy'; flow = 'PLC → Robot (UF5 기준 확인)'; emitPulse('plc_robot', 0xa855f7, 0.02, false); }
    else if (stepIdx === 5) { lamp = 'busy'; flow = 'Sensor → PLC (DI12 투입감지)'; emitPulse('sensor_plc', 0xf97316, 0.022, false); }
    else if (stepIdx === 6) { lamp = 'busy'; flow = 'PLC → Vision → Scanner (DO15)'; emitPulse('plc_vision', 0x22c55e, 0.022, false); emitPulse('vision_scanner', 0x0ea5e9, 0.02, false); }
    else if (stepIdx === 7) {
      if (isNg) { lamp = 'ng'; flow = '⚠ Vision → PLC (NG 인터락!)'; emitPulse('plc_vision', 0xef4444, 0.025, true); }
      else { lamp = 'ok'; flow = 'Vision → PLC (OK [R|T] 전송)'; emitPulse('vision_scanner', 0x38bdf8, 0.022, true); emitPulse('plc_vision', 0x22c55e, 0.022, true); }
    } else if (stepIdx === 8) {
      if (isNg) { lamp = 'ng'; flow = '⚠ 인터락: 로봇 안전 복귀'; emitPulse('plc_robot', 0xef4444, 0.024, false); }
      else { lamp = 'ok'; flow = 'PLC → Robot (UF6 보정 주행)'; emitPulse('plc_robot', 0xa855f7, 0.022, false); }
    } else if (stepIdx === 9) {
      lamp = isNg ? 'ng' : 'ok';
      flow = isNg ? '사이클 중단 (NG 정지)' : '✓ Robot → PLC (DI18 완료)';
      emitPulse('plc_robot', isNg ? 0xef4444 : 0x22c55e, 0.022, true);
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
  }

  global.PlcCommAddon = {
    VERSION: 'V0.2 (Dec.20)',
    init(scene) {
      sceneRef = scene;
      build3DModels();
      injectFloatingPanel();
      lastStep = -1;
    },
    update(stepIdx, isNg, shift) {
      if (stepIdx !== lastStep) {
        lastStep = stepIdx;
        onStepChanged(stepIdx, !!isNg, shift);
      }
      // 펄스 애니메이션 이동
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        p.t += p.reverse ? -p.speed : p.speed;
        if (p.t < 0 || p.t > 1) {
          addonGroup.remove(p.mesh);
          pulses.splice(i, 1);
        } else {
          p.mesh.position.copy(p.curve.getPointAt(p.t));
        }
      }
    }
  };
})(window);
