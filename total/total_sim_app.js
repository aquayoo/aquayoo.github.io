/**
 * ATM Total Integration Simulator - App & 3D Orchestrator
 * Version: V0.1 (Dec.20)
 *
 * - 단일 데이터(calibPkg)를 PLC / Vision PC / 3D Scanner / Robot 이 공유
 * - Three.js 씬 하나로 [라인 모드(차체/겐트리)] <-> [부품 모드(UF5/UF6)] 전환
 */
(function () {
  'use strict';

  const Core = window.CalibrationCore;

  // --- 상태 변수 ---
  let viewMode = 'line'; // 'line' | 'part'
  let currentStep = 0;
  let autoTimer = null;
  let netOk = true;
  let scanPulse = 0;
  let robotProgress = 0;
  let wirePulses = []; // { mesh, curve, t, speed, color }

  const currentShift = {
    dx: 4.5,
    dy: -3.5,
    dz: 1.2,
    rx: 0.6,
    ry: -0.8,
    rz: 2.8
  };

  let calibPkg = Core.computeCalibrationPackage(currentShift);

  const STEPS = [
    {
      title: '초기화 / HOME 대기',
      desc: 'PLC, Vision PC, 3D Scanner, Robot이 정상 대기 상태입니다. 다음 단계를 눌러 통합 사이클을 시작하세요.',
      io: { DI_START: 0, DI_PART_IN: 0, DO_SCAN_TRIG: 0, DI_SCAN_DONE: 0, DO_VISION_OK: 0, DO_VISION_NG: 0, DO_ROBOT_RUN: 0, DO_CYCLE_DONE: 0 },
      robotState: 'HOME',
      icpState: '대기'
    },
    {
      title: 'PLC 작업 시작 & IP 검증',
      desc: 'PLC가 4대 기기(PLC · Vision · Scanner · Robot) IP 대역을 확인하고 작업 시작 신호(DI_START)를 송출합니다.',
      io: { DI_START: 1, DI_PART_IN: 0, DO_SCAN_TRIG: 0, DI_SCAN_DONE: 0, DO_VISION_OK: 0, DO_VISION_NG: 0, DO_ROBOT_RUN: 0, DO_CYCLE_DONE: 0 },
      robotState: 'READY',
      icpState: '대기'
    },
    {
      title: '작업물(워크피스) 투입 감지',
      desc: '지그에 작업물이 투입되어 실제 변위(dX~dRz)가 발생했습니다. 센서(DI_PART_IN)가 감지되었습니다.',
      io: { DI_START: 1, DI_PART_IN: 1, DO_SCAN_TRIG: 0, DI_SCAN_DONE: 0, DO_VISION_OK: 0, DO_VISION_NG: 0, DO_ROBOT_RUN: 0, DO_CYCLE_DONE: 0 },
      robotState: 'READY',
      icpState: '대기'
    },
    {
      title: '3D Scanner 프린지 스캔',
      desc: 'PLC 트리거(DO_SCAN_TRIG)로 겐트리/상부 3D 스캐너가 패턴광을 투사해 포인트클라우드를 획득합니다.',
      io: { DI_START: 1, DI_PART_IN: 1, DO_SCAN_TRIG: 1, DI_SCAN_DONE: 0, DO_VISION_OK: 0, DO_VISION_NG: 0, DO_ROBOT_RUN: 0, DO_CYCLE_DONE: 0 },
      robotState: 'WAIT_SCAN',
      icpState: '스캔 중'
    },
    {
      title: 'Vision PC ICP 정합 & [R|T] 산출',
      desc: '스캔 데이터를 받아 Horn SVD 기반 ICP 정합을 수행하고 UF5 → UF6 4×4 변환 행렬과 Shift Data를 계산합니다.',
      io: { DI_START: 1, DI_PART_IN: 1, DO_SCAN_TRIG: 0, DI_SCAN_DONE: 1, DO_VISION_OK: 0, DO_VISION_NG: 0, DO_ROBOT_RUN: 0, DO_CYCLE_DONE: 0 },
      robotState: 'WAIT_RT',
      icpState: '정합 완료'
    },
    {
      title: 'PLC 허용 공차 판정 (OK / NG)',
      desc: 'Vision PC에서 수신한 6축 변위를 공차 기준과 비교합니다. NG 초과 시 인터락을 걸고 타워램프 적색을 점등합니다.',
      io: { DI_START: 1, DI_PART_IN: 1, DO_SCAN_TRIG: 0, DI_SCAN_DONE: 1, DO_VISION_OK: 0, DO_VISION_NG: 0, DO_ROBOT_RUN: 0, DO_CYCLE_DONE: 0 },
      robotState: 'WAIT_JUDGE',
      icpState: '검증 완료'
    },
    {
      title: 'Robot 보정 주행 (UF6 적용)',
      desc: 'OK 판정 시 UF6 보정 좌표를 적용해 툴이 실링 경로를 추종합니다. NG 시 충돌 방지를 위해 HOME으로 안전 복귀합니다.',
      io: { DI_START: 1, DI_PART_IN: 1, DO_SCAN_TRIG: 0, DI_SCAN_DONE: 1, DO_VISION_OK: 0, DO_VISION_NG: 0, DO_ROBOT_RUN: 1, DO_CYCLE_DONE: 0 },
      robotState: 'MOVING',
      icpState: '적용 중'
    },
    {
      title: '사이클 완료',
      desc: '통합 공정 사이클이 마무리되었습니다. 변위 슬라이더를 바꾸거나 자동 실행으로 다음 사이클을 검증하세요.',
      io: { DI_START: 1, DI_PART_IN: 1, DO_SCAN_TRIG: 0, DI_SCAN_DONE: 1, DO_VISION_OK: 0, DO_VISION_NG: 0, DO_ROBOT_RUN: 0, DO_CYCLE_DONE: 1 },
      robotState: 'DONE',
      icpState: '완료'
    }
  ];

  // --- IO 정의 ---
  const IO_ITEMS = [
    { key: 'DI_START', label: 'DI00 PLC 작업 시작' },
    { key: 'DI_PART_IN', label: 'DI01 워크피스 투입 감지' },
    { key: 'DO_SCAN_TRIG', label: 'DO10 3D 스캔 트리거' },
    { key: 'DI_SCAN_DONE', label: 'DI11 스캔 완료 (Vision)' },
    { key: 'DO_VISION_OK', label: 'DO12 보정 공차 OK' },
    { key: 'DO_VISION_NG', label: 'DO13 공차 초과 NG ALARM' },
    { key: 'DO_ROBOT_RUN', label: 'DO14 Robot 보정 주행' },
    { key: 'DO_CYCLE_DONE', label: 'DO15 사이클 완료' }
  ];

  // --- 로그 유틸 ---
  let seqNo = 1;
  function ts() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  }
  function addLog(type, msg) {
    const box = document.getElementById('logBox');
    if (!box) return;
    const row = document.createElement('div');
    row.className = `log-row ${type}`;
    const s = String(seqNo++).padStart(3, '0');
    row.innerHTML = `<span class="t">[${ts()}]</span> <span class="tag">[${type} #${s}]</span> ${msg}`;
    box.appendChild(row);
    while (box.children.length > 100) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }

  // --- Three.js Scene ---
  let scene, camera, renderer, controls;
  let lineGroup, partGroup;
  let carMeshGroup, scanBeamMesh, partScanBeam;
  let towerRed, towerYellow, towerGreen;
  let robotArmBase, robotArmUpper, robotTool;
  let uf6BlockGroup, dispLine;
  let lineCurves = {};

  function buildAxis(len = 1.0) {
    const g = new THREE.Group();
    const mk = (dir, color) => {
      const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(0, 0, 0), len, color, len * 0.22, len * 0.12);
      g.add(arrow);
    };
    mk(new THREE.Vector3(1, 0, 0), 0xef4444); // X
    mk(new THREE.Vector3(0, 1, 0), 0x22c55e); // Y
    mk(new THREE.Vector3(0, 0, 1), 0x3b82f6); // Z
    return g;
  }

  function makeLabel(text, color = '#e2e8f0', bg = 'rgba(15,23,42,0.82)') {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(4, 8, 248, 48, 10) : ctx.rect(4, 8, 248, 48);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 33);
    const tex = new THREE.CanvasTexture(canvas);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
    const spr = new THREE.Sprite(mat);
    spr.scale.set(1.6, 0.4, 1);
    return spr;
  }

  function createCable(name, pts, color) {
    const curve = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(p[0], p[1], p[2])));
    const geo = new THREE.TubeGeometry(curve, 24, 0.035, 8, false);
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.3 });
    const mesh = new THREE.Mesh(geo, mat);
    lineGroup.add(mesh);
    lineCurves[name] = curve;
  }

  function emitSignal(cableName, colorHex = 0x38bdf8, speed = 0.022) {
    const curve = lineCurves[cableName];
    if (!curve) return;
    const sph = new THREE.Mesh(
      new THREE.SphereGeometry(0.095, 12, 12),
      new THREE.MeshBasicMaterial({ color: colorHex })
    );
    lineGroup.add(sph);
    wirePulses.push({ mesh: sph, curve, t: 0, speed });
  }

  function buildLineScene() {
    lineGroup = new THREE.Group();
    scene.add(lineGroup);

    // 바닥 그리드
    const grid = new THREE.GridHelper(18, 18, 0x334155, 0x1e293b);
    lineGroup.add(grid);

    // 지그 베이스 플레이트
    const jig = new THREE.Mesh(
      new THREE.BoxGeometry(5.6, 0.25, 3.2),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.4 })
    );
    jig.position.set(0, 0.125, 0);
    lineGroup.add(jig);

    // 차체 어셈블리 (변위가 반영될 그룹)
    carMeshGroup = new THREE.Group();
    carMeshGroup.position.set(0, 0.25, 0);
    lineGroup.add(carMeshGroup);

    const chassis = new THREE.Mesh(
      new THREE.BoxGeometry(4.2, 0.65, 2.0),
      new THREE.MeshStandardMaterial({ color: 0x2563eb, metalness: 0.4, roughness: 0.35 })
    );
    chassis.position.set(0, 0.45, 0);
    carMeshGroup.add(chassis);

    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(2.3, 0.55, 1.75),
      new THREE.MeshStandardMaterial({ color: 0x60a5fa, transparent: true, opacity: 0.72, metalness: 0.2, roughness: 0.2 })
    );
    cabin.position.set(-0.2, 1.02, 0);
    carMeshGroup.add(cabin);

    // 루프 실링 타겟 프레임
    const roofRim = new THREE.Mesh(
      new THREE.TorusGeometry(0.62, 0.045, 10, 24),
      new THREE.MeshStandardMaterial({ color: 0xa855f7, emissive: 0x581c87, emissiveIntensity: 0.35 })
    );
    roofRim.rotation.x = Math.PI / 2;
    roofRim.scale.set(1.4, 1.0, 1.0);
    roofRim.position.set(-0.2, 1.32, 0);
    carMeshGroup.add(roofRim);

    // 바퀴 4개
    const wheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.22, 16);
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.8 });
    [[-1.4, 0.32, 1.05], [1.4, 0.32, 1.05], [-1.4, 0.32, -1.05], [1.4, 0.32, -1.05]].forEach(([x, y, z]) => {
      const w = new THREE.Mesh(wheelGeo, wheelMat);
      w.rotation.x = Math.PI / 2;
      w.position.set(x, y, z);
      carMeshGroup.add(w);
    });

    carMeshGroup.add(buildAxis(1.1));
    const carLabel = makeLabel('WORKPIECE (UF6)', '#fde68a');
    carLabel.position.set(0, 1.9, 0);
    carMeshGroup.add(carLabel);

    // 겐트리 & 3D 스캐너
    const gantryMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.6, roughness: 0.35 });
    const legL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.8, 0.22), gantryMat);
    legL.position.set(0, 1.9, -2.1);
    const legR = legL.clone();
    legR.position.set(0, 1.9, 2.1);
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.26, 4.5), gantryMat);
    beam.position.set(0, 3.8, 0);
    lineGroup.add(legL, legR, beam);

    const scannerHead = new THREE.Mesh(
      new THREE.BoxGeometry(0.75, 0.35, 0.55),
      new THREE.MeshStandardMaterial({ color: 0xf97316, metalness: 0.3, roughness: 0.3 })
    );
    scannerHead.position.set(-0.2, 3.52, 0);
    lineGroup.add(scannerHead);

    const scanLbl = makeLabel('3D SCANNER', '#fdba74');
    scanLbl.position.set(-0.2, 4.25, 0);
    lineGroup.add(scanLbl);

    // 스캔 프린지 빔 콘
    scanBeamMesh = new THREE.Mesh(
      new THREE.ConeGeometry(1.45, 2.2, 4, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.24, side: THREE.DoubleSide, wireframe: false })
    );
    scanBeamMesh.position.set(-0.2, 2.4, 0);
    scanBeamMesh.rotation.y = Math.PI / 4;
    scanBeamMesh.visible = false;
    lineGroup.add(scanBeamMesh);

    // 로봇 암 (간략 관절형)
    const robotPed = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 0.55, 0.65, 16),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.3, roughness: 0.4 })
    );
    robotPed.position.set(-4.3, 0.325, 0.5);
    lineGroup.add(robotPed);

    robotArmBase = new THREE.Group();
    robotArmBase.position.set(-4.3, 0.72, 0.5);
    lineGroup.add(robotArmBase);

    const arm1 = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 1.9, 0.32),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.35, roughness: 0.35 })
    );
    arm1.position.set(0.35, 0.85, 0);
    arm1.rotation.z = -0.35;
    robotArmBase.add(arm1);

    robotArmUpper = new THREE.Group();
    robotArmUpper.position.set(0.75, 1.7, 0);
    robotArmBase.add(robotArmUpper);

    const arm2 = new THREE.Mesh(
      new THREE.BoxGeometry(2.5, 0.24, 0.24),
      new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.35, roughness: 0.35 })
    );
    arm2.position.set(1.15, 0, 0);
    robotArmUpper.add(arm2);

    robotTool = new THREE.Mesh(
      new THREE.ConeGeometry(0.14, 0.45, 12),
      new THREE.MeshStandardMaterial({ color: 0xa855f7, emissive: 0x581c87, emissiveIntensity: 0.4 })
    );
    robotTool.rotation.x = Math.PI;
    robotTool.position.set(2.35, -0.25, 0);
    robotArmUpper.add(robotTool);

    const robotLbl = makeLabel('ROBOT', '#fde68a');
    robotLbl.position.set(-4.3, 3.1, 0.5);
    lineGroup.add(robotLbl);

    // PLC 제어반 + 타워램프
    const plcCab = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 1.9, 0.9),
      new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.4, roughness: 0.5 })
    );
    plcCab.position.set(4.6, 0.95, -1.6);
    lineGroup.add(plcCab);

    const lampGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.14, 14);
    towerRed = new THREE.Mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x450a0a, emissive: 0x000000 }));
    towerYellow = new THREE.Mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x422006, emissive: 0x000000 }));
    towerGreen = new THREE.Mesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x052e16, emissive: 0x22c55e, emissiveIntensity: 0.8 }));
    towerGreen.position.set(4.6, 2.1, -1.6);
    towerYellow.position.set(4.6, 2.26, -1.6);
    towerRed.position.set(4.6, 2.42, -1.6);
    lineGroup.add(towerRed, towerYellow, towerGreen);

    const plcLbl = makeLabel('PLC PANEL', '#86efac');
    plcLbl.position.set(4.6, 2.9, -1.6);
    lineGroup.add(plcLbl);

    // Vision PC 모니터
    const vDesk = new THREE.Mesh(
      new THREE.BoxGeometry(1.3, 1.1, 0.8),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 })
    );
    vDesk.position.set(4.6, 0.55, 1.4);
    lineGroup.add(vDesk);

    const vScreen = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.72, 1.1),
      new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x0369a1, emissiveIntensity: 0.55 })
    );
    vScreen.position.set(4.5, 1.5, 1.4);
    lineGroup.add(vScreen);

    const visLbl = makeLabel('VISION PC', '#7dd3fc');
    visLbl.position.set(4.6, 2.25, 1.4);
    lineGroup.add(visLbl);

    // 통신 케이블 (PLC <-> Vision <-> Scanner <-> Robot)
    createCable('plc_scan', [[4.2, 0.5, -1.6], [2.2, 0.15, -2.0], [0.2, 3.6, -1.6], [-0.2, 3.55, -0.3]], 0xf59e0b);
    createCable('scan_vis', [[-0.2, 3.55, 0.3], [0.2, 3.6, 1.7], [2.5, 0.2, 1.8], [4.2, 0.8, 1.4]], 0x38bdf8);
    createCable('vis_plc', [[4.6, 0.6, 1.0], [4.9, 0.6, -0.1], [4.6, 0.6, -1.2]], 0x22c55e);
    createCable('plc_robot', [[4.1, 0.25, -1.6], [0, 0.08, -2.8], [-4.3, 0.25, -0.2]], 0xa855f7);
  }

  function buildPartScene() {
    partGroup = new THREE.Group();
    partGroup.visible = false;
    scene.add(partGroup);

    const grid = new THREE.GridHelper(10, 10, 0x334155, 0x1e293b);
    partGroup.add(grid);

    // UF5 마스터 기준 블록 (파란색 반투명)
    const uf5Geo = new THREE.BoxGeometry(3.2, 0.45, 2.2);
    const uf5Mesh = new THREE.Mesh(
      uf5Geo,
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.26, roughness: 0.3 })
    );
    uf5Mesh.position.set(0, 0.45, 0);
    partGroup.add(uf5Mesh);
    const uf5Edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(uf5Geo),
      new THREE.LineBasicMaterial({ color: 0x38bdf8 })
    );
    uf5Edges.position.copy(uf5Mesh.position);
    partGroup.add(uf5Edges);

    const uf5Axis = buildAxis(1.25);
    uf5Axis.position.set(-1.6, 0.68, 1.1);
    partGroup.add(uf5Axis);

    const uf5Lbl = makeLabel('UF5 MASTER', '#7dd3fc');
    uf5Lbl.position.set(-1.5, 1.55, 1.1);
    partGroup.add(uf5Lbl);

    // 마스터 실링 경로 (파란 선)
    const masterPath = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-1.1, 0.72, 0.5),
        new THREE.Vector3(1.1, 0.72, 0.5),
        new THREE.Vector3(1.1, 1.15, -0.45)
      ]),
      new THREE.LineBasicMaterial({ color: 0x38bdf8 })
    );
    partGroup.add(masterPath);

    // UF6 워크피스 블록 (실제 6-DOF 변위 반영)
    uf6BlockGroup = new THREE.Group();
    partGroup.add(uf6BlockGroup);

    const uf6Geo = new THREE.BoxGeometry(3.2, 0.45, 2.2);
    const uf6Mesh = new THREE.Mesh(
      uf6Geo,
      new THREE.MeshStandardMaterial({ color: 0xfb923c, transparent: true, opacity: 0.38, roughness: 0.35 })
    );
    uf6Mesh.position.set(0, 0.45, 0);
    uf6Mesh.name = 'uf6Fill';
    uf6BlockGroup.add(uf6Mesh);

    const uf6Edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(uf6Geo),
      new THREE.LineBasicMaterial({ color: 0xf97316 })
    );
    uf6Edges.position.copy(uf6Mesh.position);
    uf6Edges.name = 'uf6Wire';
    uf6BlockGroup.add(uf6Edges);

    const uf6Axis = buildAxis(1.25);
    uf6Axis.position.set(-1.6, 0.68, 1.1);
    uf6BlockGroup.add(uf6Axis);

    // 보정된 UF6 실링 튜브 (보라색)
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-1.1, 0.72, 0.5),
      new THREE.Vector3(1.1, 0.72, 0.5),
      new THREE.Vector3(1.1, 1.15, -0.45)
    ]);
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 24, 0.055, 10, false),
      new THREE.MeshStandardMaterial({ color: 0xa855f7, emissive: 0x581c87, emissiveIntensity: 0.45 })
    );
    uf6BlockGroup.add(tube);

    // UF5 원점 -> UF6 원점 변위 대시 라인
    const dGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.68, 0),
      new THREE.Vector3(0, 0.68, 0)
    ]);
    dispLine = new THREE.Line(dGeo, new THREE.LineBasicMaterial({ color: 0xfde047 }));
    partGroup.add(dispLine);

    // 상부 스캔 콘
    partScanBeam = new THREE.Mesh(
      new THREE.ConeGeometry(2.1, 2.2, 4, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.22, side: THREE.DoubleSide })
    );
    partScanBeam.position.set(0, 2.1, 0);
    partScanBeam.rotation.y = Math.PI / 4;
    partScanBeam.visible = false;
    partGroup.add(partScanBeam);

    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 0.35, 0.6),
      new THREE.MeshStandardMaterial({ color: 0xf97316 })
    );
    head.position.set(0, 3.25, 0);
    partGroup.add(head);
  }

  function init3D() {
    const container = document.getElementById('threeContainer');
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070d19);

    const w = container.clientWidth || 800;
    const h = container.clientHeight || 560;
    camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 100);
    camera.position.set(6.5, 6.2, 9.2);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 1.0, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 0.65));
    const dir = new THREE.DirectionalLight(0xffffff, 0.9);
    dir.position.set(8, 12, 7);
    scene.add(dir);

    buildLineScene();
    buildPartScene();

    window.addEventListener('resize', () => {
      const nw = container.clientWidth || 800;
      const nh = container.clientHeight || 560;
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh);
    });
  }

  // --- 변위 -> 3D 반영 ---
  function applyShiftTo3D() {
    const s = calibPkg.shift;
    const ng = calibPkg.tolerance.isOver;

    // 라인 모드 차체 반영 (스케일: 10mm ≈ 0.16 unit)
    const kLine = 0.016;
    if (carMeshGroup) {
      carMeshGroup.position.set(s.dx * kLine, 0.25 + s.dz * kLine, -s.dy * kLine);
      carMeshGroup.rotation.set(
        THREE.MathUtils.degToRad(s.rx),
        THREE.MathUtils.degToRad(s.rz),
        -THREE.MathUtils.degToRad(s.ry),
        'ZYX'
      );
    }

    // 부품 모드 UF6 블록 반영 (가독성을 위해 약간 과장 10mm ≈ 0.35 unit)
    const kPart = 0.035;
    if (uf6BlockGroup) {
      uf6BlockGroup.position.set(s.dx * kPart, s.dz * kPart, -s.dy * kPart);
      uf6BlockGroup.rotation.set(
        THREE.MathUtils.degToRad(s.rx * 1.4),
        THREE.MathUtils.degToRad(s.rz * 1.4),
        -THREE.MathUtils.degToRad(s.ry * 1.4),
        'ZYX'
      );
      const fill = uf6BlockGroup.getObjectByName('uf6Fill');
      const wire = uf6BlockGroup.getObjectByName('uf6Wire');
      if (fill) fill.material.color.setHex(ng ? 0xef4444 : 0xfb923c);
      if (wire) wire.material.color.setHex(ng ? 0xf87171 : 0xf97316);
    }

    if (dispLine) {
      const pos = dispLine.geometry.attributes.position;
      pos.setXYZ(0, 0, 0.68, 0);
      pos.setXYZ(1, s.dx * kPart, 0.68 + s.dz * kPart, -s.dy * kPart);
      pos.needsUpdate = true;
    }
  }

  // --- ICP 2D 투영 미니뷰 ---
  function drawIcpCanvas() {
    const canvas = document.getElementById('icpCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // 배경 그리드
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    for (let x = 30; x < w; x += 30) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 30; y < h; y += 30) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

    const proj = (p) => {
      const sx = w / 2 + (p.x - p.z * 0.42) * 76;
      const sy = h / 2 + (p.z * 0.55 - p.y * 0.95) * 62 + 6;
      return [sx, sy];
    };

    const drawPts = (pts, color, r) => {
      ctx.fillStyle = color;
      for (let i = 0; i < pts.length; i += 2) {
        const [x, y] = proj(pts[i]);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const icp = calibPkg.icp;
    drawPts(icp.masterPoints, 'rgba(56,189,248,0.85)', 2.0);
    drawPts(icp.sourcePoints, 'rgba(251,146,60,0.85)', 2.1);
    if (currentStep >= 4) {
      drawPts(icp.alignedPoints, 'rgba(74,222,128,0.9)', 2.0);
    }

    const meta = document.getElementById('icpMeta');
    if (meta) {
      meta.textContent = `RMSE: ${icp.rmseMm.toFixed(2)}mm (${icp.iterations}회)`;
    }
  }

  // --- UI 갱신 ---
  function updateCalibrationUI() {
    const s = calibPkg.shift;
    const tol = calibPkg.tolerance;

    const map = [
      ['dx', s.dx, 'mm', tol.flags.dx],
      ['dy', s.dy, 'mm', tol.flags.dy],
      ['dz', s.dz, 'mm', tol.flags.dz],
      ['rx', s.rx, '°',  tol.flags.rx],
      ['ry', s.ry, '°',  tol.flags.ry],
      ['rz', s.rz, '°',  tol.flags.rz]
    ];

    map.forEach(([k, val, unit, isNg]) => {
      const inp = document.getElementById(`s_${k}`);
      if (inp && Number(inp.value) !== val) inp.value = val;
      const tv = document.getElementById(`v_${k}`);
      if (tv) {
        tv.textContent = `${val >= 0 ? '+' : ''}${val.toFixed(1)}${unit}`;
        tv.className = isNg ? 'slider-val ng' : 'slider-val';
      }
      const led = document.getElementById(`led_${k}`);
      if (led) led.className = isNg ? 'led-dot ng' : 'led-dot';
    });

    const tolBadge = document.getElementById('tolBadge');
    const tolMsg = document.getElementById('tolMsg');
    const sumTol = document.getElementById('sumTolState');
    const hudDot = document.getElementById('hudDot');
    const rtBadge = document.getElementById('rtStatusBadge');

    if (tol.isOver) {
      tolBadge.textContent = 'NG (OVER)';
      tolBadge.style.color = '#f87171';
      tolMsg.textContent = tol.message;
      tolMsg.className = 'tol-msg ng';
      sumTol.textContent = 'NG (초과)';
      sumTol.style.color = '#f87171';
      hudDot.className = 'status-dot ng';
      rtBadge.textContent = 'TOL NG';
      rtBadge.style.color = '#f87171';
    } else {
      tolBadge.textContent = 'OK';
      tolBadge.style.color = '#86efac';
      tolMsg.textContent = tol.message;
      tolMsg.className = 'tol-msg';
      sumTol.textContent = 'OK';
      sumTol.style.color = '#86efac';
      hudDot.className = 'status-dot ok';
      rtBadge.textContent = currentStep >= 4 ? 'LOCKED ✓' : 'LIVE';
      rtBadge.style.color = '#86efac';
    }

    document.getElementById('hudShiftText').textContent =
      `dX:${s.dx >= 0 ? '+' : ''}${s.dx.toFixed(1)} dY:${s.dy >= 0 ? '+' : ''}${s.dy.toFixed(1)} dZ:${s.dz >= 0 ? '+' : ''}${s.dz.toFixed(1)} | Rz:${s.rz >= 0 ? '+' : ''}${s.rz.toFixed(1)}°`;

    // 4x4 RT 행렬 표
    const e = calibPkg.matrixElements;
    const fR = (v) => (Math.abs(v) < 1e-6 ? '0.000' : (v >= 0 ? '+' : '') + v.toFixed(3));
    const fT = (v) => (Math.abs(v) < 1e-6 ? '0.0' : (v >= 0 ? '+' : '') + v.toFixed(1));
    const tbody = document.getElementById('rtTableBody');
    if (tbody) {
      tbody.innerHTML = `
        <tr><td class="cell-r">${fR(e[0])}</td><td class="cell-r">${fR(e[4])}</td><td class="cell-r">${fR(e[8])}</td><td class="cell-t">${fT(e[12])}</td></tr>
        <tr><td class="cell-r">${fR(e[1])}</td><td class="cell-r">${fR(e[5])}</td><td class="cell-r">${fR(e[9])}</td><td class="cell-t">${fT(e[13])}</td></tr>
        <tr><td class="cell-r">${fR(e[2])}</td><td class="cell-r">${fR(e[6])}</td><td class="cell-r">${fR(e[10])}</td><td class="cell-t">${fT(e[14])}</td></tr>
        <tr><td class="cell-h">0</td><td class="cell-h">0</td><td class="cell-h">0</td><td class="cell-h">1</td></tr>
      `;
    }
    const rtSum = document.getElementById('rtSummaryText');
    if (rtSum) {
      rtSum.textContent = `T:[${fT(s.dx)}, ${fT(s.dy)}, ${fT(s.dz)}]mm · R:[${fT(s.rx)}°, ${fT(s.ry)}°, ${fT(s.rz)}°]`;
    }

    drawIcpCanvas();
    applyShiftTo3D();
  }

  function updateIoList(ioState) {
    const container = document.getElementById('ioListContainer');
    if (!container) return;
    container.innerHTML = IO_ITEMS.map(item => {
      const val = ioState[item.key] ? 1 : 0;
      const cls = val ? (item.key === 'DO_VISION_NG' ? 'io-light err' : 'io-light on') : 'io-light';
      return `<div class="io-item"><span>${item.label}</span><span class="${cls}"></span></div>`;
    }).join('');
  }

  function setTowerLamp(mode) {
    if (!towerRed) return;
    towerRed.material.emissive.setHex(mode === 'ng' ? 0xef4444 : 0x000000);
    towerRed.material.emissiveIntensity = mode === 'ng' ? 1.4 : 0;
    towerYellow.material.emissive.setHex(mode === 'busy' ? 0xf59e0b : 0x000000);
    towerYellow.material.emissiveIntensity = mode === 'busy' ? 1.2 : 0;
    towerGreen.material.emissive.setHex(mode === 'ok' ? 0x22c55e : 0x000000);
    towerGreen.material.emissiveIntensity = mode === 'ok' ? 1.1 : 0;
  }

  function showBanner(text, kind) {
    const b = document.getElementById('hudBanner');
    if (!b) return;
    if (!text) {
      b.className = 'hud-banner';
      b.textContent = '';
      return;
    }
    b.className = `hud-banner show ${kind}`;
    b.textContent = text;
  }

  function goToStep(idx) {
    currentStep = Math.max(0, Math.min(STEPS.length - 1, idx));
    const st = STEPS[currentStep];
    const ng = calibPkg.tolerance.isOver;

    // IO 복사 및 판정 반영
    const io = { ...st.io };
    if (currentStep >= 5) {
      io.DO_VISION_OK = ng ? 0 : 1;
      io.DO_VISION_NG = ng ? 1 : 0;
    }
    if (currentStep === 6 && ng) {
      io.DO_ROBOT_RUN = 0;
    }
    updateIoList(io);

    document.getElementById('stepCounter').textContent = `${currentStep} / ${STEPS.length - 1}`;
    document.getElementById('stepDescription').innerHTML =
      `<span class="step-num">[STEP ${currentStep}: ${st.title}]</span> ${st.desc}`;
    document.getElementById('sumIcpState').textContent = st.icpState;
    document.getElementById('sumRobotState').textContent = (currentStep === 6 && ng) ? 'HOME (INTERLOCK)' : st.robotState;

    // 스캔 빔 / 타워램프 / 와이어 신호 / 로그
    const isScanning = currentStep === 3;
    if (scanBeamMesh) scanBeamMesh.visible = isScanning;
    if (partScanBeam) partScanBeam.visible = isScanning;

    if (currentStep === 0) {
      setTowerLamp('ok');
      showBanner('', 'ok');
      robotProgress = 0;
      addLog('SYS', 'INIT_SYSTEM :: PLC / Vision / Scanner / Robot HOME Standby');
    } else if (currentStep === 1) {
      setTowerLamp('busy');
      showBanner(netOk ? '' : 'NETWORK INTERLOCK: IP 대역을 확인하세요', 'ng');
      emitSignal('plc_scan', 0x38bdf8);
      addLog('TX', netOk ? 'PLC -> ALL :: DI_START=1, Network OK' : 'PLC -> WARN :: IP 대역 불일치 감지!');
    } else if (currentStep === 2) {
      setTowerLamp('busy');
      showBanner('', 'ok');
      addLog('RX', `SENSOR -> PLC :: DI_PART_IN=1 [${calibPkg.payload}]`);
    } else if (currentStep === 3) {
      setTowerLamp('busy');
      emitSignal('plc_scan', 0xf97316, 0.025);
      addLog('TX', 'PLC -> SCANNER :: DO_SCAN_TRIG=1 (Structured Light 3D Scan)');
    } else if (currentStep === 4) {
      setTowerLamp('busy');
      emitSignal('scan_vis', 0x38bdf8, 0.025);
      addLog('RX', `VISION :: ICP Converged (${calibPkg.icp.iterations} iters, RMSE=${calibPkg.icp.rmseMm.toFixed(2)}mm) [R|T] Solved`);
    } else if (currentStep === 5) {
      emitSignal('vis_plc', ng ? 0xef4444 : 0x22c55e, 0.028);
      if (ng) {
        setTowerLamp('ng');
        showBanner('⚠ TOLERANCE NG — 인터락 작동 (보정 주행 차단)', 'ng');
        addLog('WARN', `PLC :: DO_VISION_NG=1! ${calibPkg.tolerance.ngCauses.join(', ')}`);
      } else {
        setTowerLamp('ok');
        showBanner('✓ TOLERANCE OK — UF6 보정 주행 승인', 'ok');
        addLog('TX', 'PLC :: DO_VISION_OK=1, Transferring UF6 [R|T] to Robot');
      }
    } else if (currentStep === 6) {
      emitSignal('plc_robot', ng ? 0xef4444 : 0xa855f7, 0.026);
      robotProgress = 0;
      if (ng) {
        setTowerLamp('ng');
        showBanner('⚠ NG 인터락: 로봇이 HOME으로 안전 복귀합니다', 'ng');
        addLog('WARN', 'ROBOT :: Interlock Active! Aborting Path -> Safe HOME');
      } else {
        setTowerLamp('ok');
        showBanner('▶ ROBOT :: UF6 6-DOF 보정 경로 실링 주행 중', 'ok');
        addLog('TX', `ROBOT :: MOVE L (UF6 Compensated) [${calibPkg.payload}]`);
      }
    } else if (currentStep === 7) {
      setTowerLamp(ng ? 'ng' : 'ok');
      showBanner(ng ? '사이클 종료 (NG 정지)' : '✓ 통합 공정 사이클 완료', ng ? 'ng' : 'ok');
      addLog(ng ? 'WARN' : 'SYS', ng ? 'CYCLE_END :: Terminated by Tolerance NG' : 'CYCLE_END :: Completed OK (DO_CYCLE_DONE=1)');
    }

    updateCalibrationUI();
  }

  // --- 모드 전환 ---
  function setViewMode(mode) {
    viewMode = mode;
    const isLine = mode === 'line';
    lineGroup.visible = isLine;
    partGroup.visible = !isLine;
    document.getElementById('btnModeLine').classList.toggle('active', isLine);
    document.getElementById('btnModePart').classList.toggle('active', !isLine);
    document.getElementById('hudModeLabel').textContent = isLine
      ? '라인 모드: PLC · Vision · Scanner · Robot 통합'
      : '부품 모드: UF5(마스터) ↔ UF6(워크피스) 정밀 좌표';

    if (isLine) setCameraPreset('iso');
    else setCameraPreset('focus');
  }

  function setCameraPreset(preset) {
    if (viewMode === 'line') {
      if (preset === 'iso')   { camera.position.set(6.5, 6.2, 9.2); controls.target.set(0, 1.0, 0); }
      if (preset === 'top')   { camera.position.set(0, 13.0, 0.01); controls.target.set(0, 0.4, 0); }
      if (preset === 'front') { camera.position.set(0, 2.8, 10.5); controls.target.set(0, 1.2, 0); }
      if (preset === 'focus') { camera.position.set(2.2, 3.0, 4.2); controls.target.set(0, 0.8, 0); }
    } else {
      if (preset === 'iso')   { camera.position.set(4.8, 4.0, 5.5); controls.target.set(0, 0.6, 0); }
      if (preset === 'top')   { camera.position.set(0, 7.2, 0.01); controls.target.set(0, 0.5, 0); }
      if (preset === 'front') { camera.position.set(0, 1.8, 6.0); controls.target.set(0, 0.7, 0); }
      if (preset === 'focus') { camera.position.set(3.8, 3.2, 4.4); controls.target.set(0, 0.6, 0); }
    }
    controls.update();
  }

  // --- IP 대역 검증 ---
  function parseIp(str) {
    const m = String(str).trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const nums = m.slice(1).map(Number);
    if (nums.some(n => n < 0 || n > 255)) return null;
    return nums;
  }

  function verifyNetworks() {
    const ids = ['ipPlc', 'ipVision', 'ipScanner', 'ipRobot'];
    const parsed = ids.map(id => {
      const el = document.getElementById(id);
      const p = parseIp(el.value);
      el.classList.toggle('valid', !!p);
      el.classList.toggle('invalid', !p);
      return p;
    });

    const stEl = document.getElementById('netStatus');
    const sumEl = document.getElementById('sumNetState');

    if (parsed.some(p => !p)) {
      netOk = false;
      stEl.className = 'net-status ng';
      stEl.textContent = '⚠ 잘못된 IPv4 형식이 포함되어 있습니다.';
      sumEl.textContent = 'NG (형식)';
      sumEl.style.color = '#f87171';
      return;
    }

    const subnet0 = `${parsed[0][0]}.${parsed[0][1]}.${parsed[0][2]}`;
    const sameSubnet = parsed.every(p => `${p[0]}.${p[1]}.${p[2]}` === subnet0);
    const fullStrs = parsed.map(p => p.join('.'));
    const unique = new Set(fullStrs).size === fullStrs.length;

    if (!sameSubnet || !unique) {
      netOk = false;
      stEl.className = 'net-status ng';
      stEl.textContent = !sameSubnet
        ? '⚠ 서브넷 불일치: 4대 기기가 모두 같은 /24 대역이어야 합니다.'
        : '⚠ 중복 IP 감지: 기기별 고유 주소를 입력하세요.';
      sumEl.textContent = 'NG (대역)';
      sumEl.style.color = '#f87171';
      addLog('WARN', stEl.textContent);
      return;
    }

    netOk = true;
    stEl.className = 'net-status ok';
    stEl.innerHTML = `✓ 4대 기기가 모두 <b>${subnet0}.x</b> 동일 서브넷에 정상 연결되어 있습니다.`;
    sumEl.textContent = 'OK';
    sumEl.style.color = '#86efac';
    addLog('SYS', `NET_CHECK OK :: Subnet ${subnet0}.0/24 verified`);
  }

  // --- 변위 재계산 ---
  function recomputeShift() {
    calibPkg = Core.computeCalibrationPackage(currentShift);
    updateCalibrationUI();
  }

  // --- 이벤트 바인딩 ---
  function bindUI() {
    document.getElementById('btnModeLine').onclick = () => setViewMode('line');
    document.getElementById('btnModePart').onclick = () => setViewMode('part');

    document.getElementById('btnPrevStep').onclick = () => { stopAuto(); goToStep(currentStep - 1); };
    document.getElementById('btnNextStep').onclick = () => { stopAuto(); goToStep(currentStep + 1); };
    document.getElementById('btnResetSeq').onclick = () => { stopAuto(); goToStep(0); };
    document.getElementById('btnClearLog').onclick = () => {
      document.getElementById('logBox').innerHTML = '';
      seqNo = 1;
      addLog('SYS', 'Log cleared by operator.');
    };

    document.getElementById('btnAutoRun').onclick = () => {
      if (autoTimer) {
        stopAuto();
      } else {
        const btn = document.getElementById('btnAutoRun');
        btn.classList.add('active-auto');
        btn.textContent = '⏸ 정지';
        if (currentStep >= STEPS.length - 1) goToStep(0);
        autoTimer = setInterval(() => {
          if (currentStep < STEPS.length - 1) goToStep(currentStep + 1);
          else stopAuto();
        }, 1700);
      }
    };

    // 슬라이더
    ['dx', 'dy', 'dz', 'rx', 'ry', 'rz'].forEach(k => {
      const el = document.getElementById(`s_${k}`);
      el.addEventListener('input', () => {
        currentShift[k] = Number(el.value);
        recomputeShift();
      });
    });

    document.getElementById('btnRandOk').onclick = () => {
      Object.assign(currentShift, Core.generateSampleShift('ok'));
      recomputeShift();
      addLog('SYS', `Random OK Shift injected [${calibPkg.payload}]`);
    };
    document.getElementById('btnRandNg').onclick = () => {
      Object.assign(currentShift, Core.generateSampleShift('ng'));
      recomputeShift();
      addLog('WARN', `Random NG Shift injected [${calibPkg.payload}]`);
    };
    document.getElementById('btnZeroShift').onclick = () => {
      Object.assign(currentShift, { dx: 0, dy: 0, dz: 0, rx: 0, ry: 0, rz: 0 });
      recomputeShift();
      addLog('SYS', 'Shift reset to zero (UF6 == UF5).');
    };

    // 카메라 프리셋
    document.getElementById('camIso').onclick = () => setCameraPreset('iso');
    document.getElementById('camTop').onclick = () => setCameraPreset('top');
    document.getElementById('camFront').onclick = () => setCameraPreset('front');
    document.getElementById('camFocus').onclick = () => setCameraPreset('focus');

    // 우측 탭 전환
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === `pane-${target}`));
        if (target === 'calib') drawIcpCanvas();
      });
    });

    // 네트워크 검증
    document.getElementById('btnVerifyNet').onclick = verifyNetworks;
    document.getElementById('btnFixNet').onclick = () => {
      document.getElementById('ipPlc').value = '192.168.10.10';
      document.getElementById('ipVision').value = '192.168.10.20';
      document.getElementById('ipScanner').value = '192.168.10.30';
      document.getElementById('ipRobot').value = '192.168.10.40';
      verifyNetworks();
    };
  }

  function stopAuto() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
    const btn = document.getElementById('btnAutoRun');
    if (btn) {
      btn.classList.remove('active-auto');
      btn.textContent = '▶ 자동';
    }
  }

  // --- 애니메이션 루프 ---
  function animate() {
    requestAnimationFrame(animate);
    controls.update();

    // 스캔 빔 깜빡임
    if (currentStep === 3) {
      scanPulse += 0.1;
      const op = 0.15 + Math.abs(Math.sin(scanPulse)) * 0.28;
      if (scanBeamMesh) scanBeamMesh.material.opacity = op;
      if (partScanBeam) partScanBeam.material.opacity = op;
    }

    // 로봇 보정 주행 애니메이션
    if (robotArmBase && robotArmUpper) {
      if (currentStep === 6 && !calibPkg.tolerance.isOver) {
        robotProgress += 0.025;
        const yaw = Math.sin(robotProgress) * 0.28 + THREE.MathUtils.degToRad(calibPkg.shift.rz * 0.5);
        const pitch = Math.sin(robotProgress * 2) * 0.12;
        robotArmBase.rotation.y = yaw;
        robotArmUpper.rotation.z = -0.18 + pitch;
      } else {
        robotArmBase.rotation.y += (0 - robotArmBase.rotation.y) * 0.08;
        robotArmUpper.rotation.z += (0.12 - robotArmUpper.rotation.z) * 0.08;
      }
    }

    // 통신 케이블 신호 펄스
    for (let i = wirePulses.length - 1; i >= 0; i--) {
      const p = wirePulses[i];
      p.t += p.speed;
      if (p.t >= 1) {
        lineGroup.remove(p.mesh);
        wirePulses.splice(i, 1);
      } else {
        p.mesh.position.copy(p.curve.getPointAt(p.t));
      }
    }

    renderer.render(scene, camera);
  }

  // --- 시작 ---
  window.addEventListener('DOMContentLoaded', () => {
    init3D();
    bindUI();
    updateCalibrationUI();
    updateIoList(STEPS[0].io);
    verifyNetworks();
    addLog('SYS', `ATM Total Simulator ${Core.VERSION} loaded (Beta).`);
    animate();
  });
})();
