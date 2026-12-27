# aquayoo.github.io — ATM 직무 기술 교육 포털

ATM 3D 비전·스캐너·로봇 교육용 인터랙티브 웹 시뮬레이터 및 매뉴얼 포털입니다.

## 포털 구성
- `index.html` — 공개 교육 포털 (Hero 2종 + 2×2 Bento 대시보드, 전체 16종 · `log_diag` V2.0 정식 · `field_kit` BETA 2 공개)
- `aquayoo.html` — 교육관 전용 포털 (Hero 2종 + 학습 흐름형 5·4·3·2 커리큘럼, 전체 16종 · QR/링크 복사 도구 포함)

## 주요 모듈
### Season 1: 통합 & 3D 시뮬레이터 · 매뉴얼
- `total/total_fix.html` / `total/total_hand.html` / `total/plc_comm_addon.js` — ATM / 3D Vision 통합 시스템 시뮬레이터 2종 (V1.5 · 고정형 Eye-to-Hand & 로봇 탑재형 Eye-in-Hand, 팔 추종 드레스팩 케이블, 거리 비례 신호 릴레이, 고장 주입 훈련, 반응형 패널)
- `uf6_pc.html` / `uf6_mo.html` — UF5 & UF6 위치보정 3D 시뮬레이터 (PC / Mobile V4.0)
- `icp_pc.html` — 3D Vision ICP 정합 시뮬레이터 (V2.5)
- `eye_correct.html` — 3D Vision 원점보정(Eye Calibration) 시뮬레이터 (V2.0)
- `3D_scan.html` — 3D 구조광 스캔 시뮬레이터 (V2.5)
- `comm_uf.html` — 다중 로봇 공통좌표계(CC) 시뮬레이터 (V2.0)
- `net_comm.html` — 3D Vision - PLC - Robot 통신 시뮬레이터 (V3.0)
- `fov_mo.html` — FOV & WD 광학 시뮬레이터 (Mobile V3.0)
- `manual.html` / `manual_data.js` — ATM 사내 표준 매뉴얼 23종 포털 & 퀴즈 DB (시뮬레이터 연계 포함)

### Season 2: 진단 · 현장 유틸리티
- `log_analyzer.html` — 구조광 3D 스캐너 다중 로그 분석기
- `log_diag.html` — ATMC 로그·알람 진단 훈련 V2.0 (Dec.27 · 실무 에러 20종, AITZ 3DU 후면 4-LED, SVG 뷰포트 시각화, 공정 채점·A4 리포트)
- `field_kit.html` — ATM 현장 툴킷 (IP·시운전·LED·6-DOF, 공개 포털 BETA 2)

### Season 3: 직무 형성평가
- `test_new.html` — 신입사원 교육과정 형성평가
- `test_old.html` — 사원 재교육과정 형성평가
- `exam_engine.js` / `exam_styles.css` / `apps_script_ATM_Edu_Test_Result.gs` — 채점·PIN 게이트 연동
