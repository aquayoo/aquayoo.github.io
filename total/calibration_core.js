/**
 * ATM / Robot Total Simulator - Calibration Core Engine
 * Version: V0.1 (Dec.20)
 *
 * uf6_pc.html 에서 추출한 순수 위치보정 수학 모듈:
 *  - Horn Quaternion SVD (solveRigidHorn)
 *  - ICP 포인트클라우드 정합 (runPointCloudICP)
 *  - UF5 -> UF6 4x4 동차 변환 행렬 [R|T] (computeUF5ToUF6Matrix)
 *  - 6축 허용 공차 판정 (checkTolerance)
 *  - PLC / Vision PC / Robot 공용 통합 보정 패키지 (computeCalibrationPackage)
 *
 * ※ file:// 로컬 실행 및 GitHub Pages 정적 호스팅 호환을 위해
 *    ES Module 대신 전역 네임스페이스(window.CalibrationCore)로 제공합니다.
 */
(function (global) {
  'use strict';

  // 라인(차체 mm) 기준 공차 한도 — UF6 공차 철학과 1:1 매칭
  const DEFAULT_TOLERANCE_MM = Object.freeze({
    dx_min: -15.0, dx_max: 15.0,
    dy_min: -15.0, dy_max: 15.0,
    dz_min: -4.0,  dz_max: 4.0,
    rx_min: -3.5,  rx_max: 3.5,
    ry_min: -3.5,  ry_max: 3.5,
    rz_min: -6.0,  rz_max: 6.0
  });

  // 기본 기준점 및 워크피스 형상 벡터 (부품 모드 UF5/UF6 시각화 기준)
  const DEFAULT_POINTS = Object.freeze({
    pta: { x: 0.25, y: 0.20, z: -0.25 },
    ptb: { x: 2.15, y: 0.20, z: -0.25 },
    ptc: { x: 2.15, y: 0.60, z: -0.25 }
  });

  function randRange(min, max) {
    return min + Math.random() * (max - min);
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  /**
   * 6축 허용 공차 검사 (mm / deg 기준)
   */
  function checkTolerance(shift, limits = DEFAULT_TOLERANCE_MM) {
    const { dx, dy, dz, rx, ry, rz } = shift;
    const flags = {
      dx: dx < limits.dx_min || dx > limits.dx_max,
      dy: dy < limits.dy_min || dy > limits.dy_max,
      dz: dz < limits.dz_min || dz > limits.dz_max,
      rx: rx < limits.rx_min || rx > limits.rx_max,
      ry: ry < limits.ry_min || ry > limits.ry_max,
      rz: rz < limits.rz_min || rz > limits.rz_max
    };

    const ngCauses = [];
    const fmt = (v, u) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}${u}`;
    if (flags.dx) ngCauses.push(`dX(${fmt(dx, 'mm')})`);
    if (flags.dy) ngCauses.push(`dY(${fmt(dy, 'mm')})`);
    if (flags.dz) ngCauses.push(`dZ(${fmt(dz, 'mm')})`);
    if (flags.rx) ngCauses.push(`dRx(${fmt(rx, '°')})`);
    if (flags.ry) ngCauses.push(`dRy(${fmt(ry, '°')})`);
    if (flags.rz) ngCauses.push(`dRz(${fmt(rz, '°')})`);

    const isOver = ngCauses.length > 0;
    return {
      isOver,
      status: isOver ? 'NG' : 'OK',
      flags,
      ngCauses,
      message: isOver
        ? `[TOL_NG] 한도 초과 축: ${ngCauses.join(', ')}`
        : '[SYSTEM] 6축 변위가 모두 허용 공차 이내입니다.'
    };
  }

  /**
   * uf6_pc.html 원본과 동일한 Horn Quaternion Rigid Transform 해법
   * @param {THREE.Vector3[]} source
   * @param {THREE.Vector3[]} target
   */
  function solveRigidHorn(source, target) {
    const THREE = global.THREE;
    const n = Math.min(source.length, target.length);
    if (n < 3) {
      return { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
    }

    const cs = new THREE.Vector3();
    const ct = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      cs.add(source[i]);
      ct.add(target[i]);
    }
    cs.multiplyScalar(1 / n);
    ct.multiplyScalar(1 / n);

    let Sxx = 0, Sxy = 0, Sxz = 0;
    let Syx = 0, Syy = 0, Syz = 0;
    let Szx = 0, Szy = 0, Szz = 0;
    for (let i = 0; i < n; i++) {
      const a = source[i].clone().sub(cs);
      const b = target[i].clone().sub(ct);
      Sxx += a.x * b.x; Sxy += a.x * b.y; Sxz += a.x * b.z;
      Syx += a.y * b.x; Syy += a.y * b.y; Syz += a.y * b.z;
      Szx += a.z * b.x; Szy += a.z * b.y; Szz += a.z * b.z;
    }

    const tr = Sxx + Syy + Szz;
    const N = [
      [tr,        Syz - Szy, Szx - Sxz, Sxy - Syx],
      [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
      [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
      [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz]
    ];

    let v = [1, 0, 0, 0];
    for (let k = 0; k < 60; k++) {
      const w = N.map(row => row.reduce((sum, val, j) => sum + val * v[j], 0));
      const norm = Math.hypot(w[0], w[1], w[2], w[3]);
      if (norm < 1e-12) break;
      v = w.map(x => x / norm);
    }

    const q = new THREE.Quaternion(v[1], v[2], v[3], v[0]).normalize();
    const pos = ct.clone().sub(cs.clone().applyQuaternion(q));
    return { position: pos, quaternion: q };
  }

  /**
   * 마스터 UF5 기준 포인트클라우드 (210점) 생성
   */
  function generateMasterPointCloud(pts = DEFAULT_POINTS) {
    const count = 210;
    const arr = new Float32Array(count * 3);
    const pta = pts.pta, ptb = pts.ptb, ptc = pts.ptc;
    const lerp = (a, b, t) => a + (b - a) * t;

    let idx = 0;
    // 외곽 직사각형 프레임 90점
    for (let i = 0; i < 90; i++) {
      const r = i / 90;
      let x = 0, z = 0;
      if (r < 0.25)      { x = -1.3 + (r * 4) * 2.6; z = -1.0; }
      else if (r < 0.50) { x = 1.3;  z = -1.0 + ((r - 0.25) * 4) * 2.0; }
      else if (r < 0.75) { x = 1.3 - ((r - 0.50) * 4) * 2.6; z = 1.0; }
      else               { x = -1.3; z = 1.0 - ((r - 0.75) * 4) * 2.0; }
      arr[idx * 3]     = x;
      arr[idx * 3 + 1] = Math.sin(i * 1.7) * 0.03;
      arr[idx * 3 + 2] = z;
      idx++;
    }
    // Pt_A -> Pt_B 실링 구간 70점
    for (let i = 0; i < 70; i++) {
      const s = i / 69;
      const spread = (i % 2 === 0 ? 1 : -1) * ((i % 5) * 0.04);
      arr[idx * 3]     = lerp(pta.x - 1.2, ptb.x - 1.2, s) + spread * 0.5;
      arr[idx * 3 + 1] = lerp(pta.y, ptb.y, s) * 0.4 + 0.07 * Math.sin(s * Math.PI);
      arr[idx * 3 + 2] = lerp(pta.z + 0.6, ptb.z + 0.6, s) + spread;
      idx++;
    }
    // Pt_B -> Pt_C 단차 구간 50점
    for (let i = 0; i < 50; i++) {
      const s = i / 49;
      const spread = (i % 2 === 0 ? 1 : -1) * 0.035;
      arr[idx * 3]     = lerp(ptb.x - 1.2, ptc.x - 1.2, s) + spread;
      arr[idx * 3 + 1] = lerp(ptb.y, ptc.y, s);
      arr[idx * 3 + 2] = lerp(ptb.z + 0.6, ptc.z + 0.6, s) + spread;
      idx++;
    }
    return { count, positions: arr };
  }

  /**
   * 실제 UF5 -> UF6 4x4 동차 변환 행렬 [R|T]
   * 평행이동(T) 단위는 mm, 회전(R) 오일러는 ZYX (deg)
   */
  function computeUF5ToUF6Matrix(shift) {
    const THREE = global.THREE;
    const rx = THREE.MathUtils.degToRad(shift.rx);
    const ry = THREE.MathUtils.degToRad(shift.ry);
    const rz = THREE.MathUtils.degToRad(shift.rz);
    const euler = new THREE.Euler(rx, ry, rz, 'ZYX');
    const m = new THREE.Matrix4().makeRotationFromEuler(euler);
    m.setPosition(shift.dx, shift.dy, shift.dz);
    return m;
  }

  /**
   * 3D 스캔 포인트클라우드 ICP 정합 수행 (Horn SVD 반복)
   * mm 변위를 정규화 스케일(10mm ≈ 0.15 unit)로 변환해 시각화·수렴 검증에 활용
   */
  function runPointCloudICP(shift, maxIterations = 24) {
    const THREE = global.THREE;
    const master = generateMasterPointCloud();
    const target = [];
    for (let i = 0; i < master.count; i++) {
      const j = i * 3;
      target.push(new THREE.Vector3(master.positions[j], master.positions[j + 1], master.positions[j + 2]));
    }

    const mmToUnit = 0.015; // 20mm -> 0.30 scene unit
    const shiftVec = new THREE.Vector3(
      shift.dx * mmToUnit,
      shift.dz * mmToUnit,
      -shift.dy * mmToUnit
    );
    const qMeasured = new THREE.Quaternion().setFromEuler(new THREE.Euler(
      THREE.MathUtils.degToRad(shift.rx),
      THREE.MathUtils.degToRad(shift.rz),
      -THREE.MathUtils.degToRad(shift.ry),
      'ZYX'
    ));

    // 측정된 포인트클라우드 (미세한 센서 노이즈 0.004 포함)
    const source = target.map((p, idx) => {
      const noise = new THREE.Vector3(
        Math.sin(idx * 12.9898) * 0.004,
        Math.cos(idx * 78.233) * 0.004,
        Math.sin(idx * 37.719) * 0.004
      );
      return p.clone().applyQuaternion(qMeasured).add(shiftVec).add(noise);
    });

    let aligned = source.map(p => p.clone());
    const estimate = {
      position: new THREE.Vector3(),
      quaternion: new THREE.Quaternion()
    };

    let prevRmse = Infinity;
    let rmse = Infinity;
    let iterations = 0;
    let converged = false;

    for (let iter = 0; iter < maxIterations; iter++) {
      iterations = iter + 1;
      const pairs = new Array(aligned.length);
      for (let i = 0; i < aligned.length; i++) {
        const p = aligned[i];
        let best = target[0];
        let bestD = p.distanceToSquared(best);
        for (let j = 1; j < target.length; j++) {
          const d = p.distanceToSquared(target[j]);
          if (d < bestD) { bestD = d; best = target[j]; }
        }
        pairs[i] = best;
      }

      const delta = solveRigidHorn(aligned, pairs);
      aligned = aligned.map(p => p.clone().applyQuaternion(delta.quaternion).add(delta.position));
      estimate.position.applyQuaternion(delta.quaternion).add(delta.position);
      estimate.quaternion.premultiply(delta.quaternion).normalize();

      let sum = 0;
      for (let i = 0; i < aligned.length; i++) {
        sum += aligned[i].distanceToSquared(pairs[i]);
      }
      rmse = Math.sqrt(sum / aligned.length);
      if (Math.abs(prevRmse - rmse) < 1e-5) {
        converged = true;
        break;
      }
      prevRmse = rmse;
    }

    return {
      masterPoints: target,
      sourcePoints: source,
      alignedPoints: aligned,
      estimate,
      rmseUnit: rmse,
      rmseMm: Number((rmse / mmToUnit).toFixed(3)),
      iterations,
      converged,
      shiftVec,
      qMeasured
    };
  }

  function formatShiftPayload(shift) {
    const f = (v) => (v >= 0 ? '+' : '') + v.toFixed(1);
    return `dX:${f(shift.dx)}mm, dY:${f(shift.dy)}mm, dZ:${f(shift.dz)}mm, dRx:${f(shift.rx)}°, dRy:${f(shift.ry)}°, dRz:${f(shift.rz)}°`;
  }

  /**
   * 현실적인 샘플 변위 생성 (OK 공차 이내 / NG 공차 초과)
   */
  function generateSampleShift(mode = 'ok') {
    if (mode === 'ng') {
      const sign = () => (Math.random() < 0.5 ? -1 : 1);
      return {
        dx: Number((sign() * randRange(17.5, 29.0)).toFixed(1)),
        dy: Number((sign() * randRange(16.0, 26.5)).toFixed(1)),
        dz: Number((sign() * randRange(1.5, 5.2)).toFixed(1)),
        rx: Number((sign() * randRange(0.8, 3.8)).toFixed(1)),
        ry: Number((sign() * randRange(4.2, 7.6)).toFixed(1)),
        rz: Number((sign() * randRange(7.5, 13.5)).toFixed(1))
      };
    }
    const sign = () => (Math.random() < 0.5 ? -1 : 1);
    return {
      dx: Number((sign() * randRange(2.0, 9.5)).toFixed(1)),
      dy: Number((sign() * randRange(2.0, 9.5)).toFixed(1)),
      dz: Number((sign() * randRange(0.2, 2.2)).toFixed(1)),
      rx: Number((sign() * randRange(0.1, 1.5)).toFixed(1)),
      ry: Number((sign() * randRange(0.1, 1.5)).toFixed(1)),
      rz: Number((sign() * randRange(1.2, 4.5)).toFixed(1))
    };
  }

  /**
   * 통합 보정 패키지 생성:
   *  - PLC(OK/NG 인터락)
   *  - Vision PC(ICP RMSE, 4x4 RT 행렬, 로그 payload)
   *  - Robot(Shift Data, UF6 보정 변환 행렬)
   *  모두 이 단일 반환값을 공유합니다.
   */
  function computeCalibrationPackage(shift, limits = DEFAULT_TOLERANCE_MM) {
    const clean = {
      dx: clamp(Number(shift.dx) || 0, -40, 40),
      dy: clamp(Number(shift.dy) || 0, -40, 40),
      dz: clamp(Number(shift.dz) || 0, -15, 15),
      rx: clamp(Number(shift.rx) || 0, -15, 15),
      ry: clamp(Number(shift.ry) || 0, -15, 15),
      rz: clamp(Number(shift.rz) || 0, -25, 25)
    };
    const tolerance = checkTolerance(clean, limits);
    const matrix = computeUF5ToUF6Matrix(clean);
    const icp = runPointCloudICP(clean);
    const payload = formatShiftPayload(clean);

    return {
      shift: clean,
      tolerance,
      matrix,
      matrixElements: Array.from(matrix.elements),
      icp,
      payload,
      valid: true,
      timestamp: new Date()
    };
  }

  global.CalibrationCore = {
    VERSION: 'V0.1 (Dec.20)',
    DEFAULT_TOLERANCE_MM,
    DEFAULT_POINTS,
    checkTolerance,
    solveRigidHorn,
    generateMasterPointCloud,
    computeUF5ToUF6Matrix,
    runPointCloudICP,
    formatShiftPayload,
    generateSampleShift,
    computeCalibrationPackage
  };
})(window);
