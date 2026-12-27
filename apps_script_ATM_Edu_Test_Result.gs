/**
 * ATM 직무 기술 교육 시스템 - 형성평가 결과 자동 기록용 Google Apps Script
 * 대상 스프레드시트 파일명: ATM_Edu_Test_Result
 *
 * [설치 방법]
 * 1. Google Drive에서 새 Google Sheets를 만들고 파일 이름을 "ATM_Edu_Test_Result" 로 지정합니다.
 * 2. 상단 메뉴 [확장 프로그램] -> [Apps Script] 를 클릭합니다.
 * 3. 기본 코드를 모두 지우고 이 파일의 내용을 그대로 붙여넣은 뒤 저장(Ctrl+S / Cmd+S)합니다.
 * 4. 우측 상단 [배포] -> [새 배포] 클릭
 *    - 유형 선택: "웹 앱"
 *    - 실행 주체: "나"
 *    - 액세스 권한이 있는 사용자: "모든 사용자"
 * 5. [배포] 클릭 후 권한 승인(고급 -> 안전하지 않은 페이지로 이동 -> 허용)을 진행합니다.
 * 6. 생성된 "웹 앱 URL"을 복사하여 exam_engine.js 및 test_all.html 상단의 GAS_WEB_APP_URL 에 붙여넣습니다.
 */

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var data = JSON.parse(raw);

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var testType = String(data.testType || 'new').trim().toLowerCase();

    if (testType === 'all') {
      return handleCompetencyPost_(ss, data);
    }

    var sheetName = testType === 'old' ? '재교육_형성평가' : '신입사원_형성평가';
    var sheet = ss.getSheetByName(sheetName);

    var saqCount = testType === 'old' ? 4 : 10;

    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      var headers = [
        '제출일시',
        '응시유형',
        '소속',
        '성명',
        '소요시간',
        '객관식점수',
        '주관식점수(1차자동)',
        '총점(1차자동)',
        '교육관보정점수',
        '최종총점',
        '비고'
      ];
      for (var i = 1; i <= 10; i++) headers.push('객-' + i);
      for (var j = 1; j <= saqCount; j++) headers.push('주-' + j);

      sheet.appendRow(headers);
      var headerRange = sheet.getRange(1, 1, 1, headers.length);
      headerRange.setFontWeight('bold');
      headerRange.setBackground('#1e293b');
      headerRange.setFontColor('#ffffff');
      sheet.setFrozenRows(1);
    }

    var rowNum = sheet.getLastRow() + 1;
    var row = [
      data.submittedAt || Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'),
      data.testTitle || sheetName,
      data.affiliation || '',
      data.name || '',
      data.elapsedText || '',
      Number(data.mcqScore || 0),
      Number(data.saqScore || 0),
      Number(data.totalScore || 0),
      0, // 교육관 보정점수 (필요 시 직접 +/- 입력)
      '=H' + rowNum + '+I' + rowNum, // 최종총점 자동 계산
      data.note || ''
    ];

    var mcqAnswers = data.mcqAnswers || [];
    for (var m = 0; m < 10; m++) {
      row.push(mcqAnswers[m] !== undefined && mcqAnswers[m] !== null ? String(mcqAnswers[m]) : '');
    }

    var saqAnswers = data.saqAnswers || [];
    for (var s = 0; s < saqCount; s++) {
      row.push(saqAnswers[s] !== undefined && saqAnswers[s] !== null ? String(saqAnswers[s]) : '');
    }

    sheet.appendRow(row);

    return ContentService
      .createTextOutput(JSON.stringify({ status: 'ok', sheet: sheetName, row: rowNum }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ status: 'error', message: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function handleCompetencyPost_(ss, data) {
  var sheetName = '역량강화_검사지';
  var sheet = ss.getSheetByName(sheetName);
  var mcqAnswers = data.mcqAnswers || [];
  var saqAnswers = data.saqAnswers || [];
  var mcqCount = Math.max(17, mcqAnswers.length);
  var saqCount = Math.max(8, saqAnswers.length);

  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    var headers = [
      '제출일시',
      '응시유형',
      '소속',
      '성명',
      '응시방식',
      '소요시간',
      '핵심원리(/54)',
      '현장적용(/33)',
      '로그진단(/13)',
      '객관식점수(/60)',
      '주관식점수(/40)',
      '총점(1차자동)',
      '교육관보정점수',
      '최종총점',
      '비고'
    ];
    for (var i = 1; i <= mcqCount; i++) headers.push('객-' + i);
    for (var j = 1; j <= saqCount; j++) headers.push('주-' + (mcqCount + j));

    sheet.appendRow(headers);
    var headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#1e293b');
    headerRange.setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  }

  var rowNum = sheet.getLastRow() + 1;
  var area = data.areaScores || {};
  var row = [
    data.submittedAt || Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'),
    data.testTitle || 'ATM 직원 역량 강화 검사지',
    data.affiliation || '',
    data.name || '',
    data.examMode || '온라인',
    data.elapsedText || '',
    Number(area.core || 0),
    Number(area.field || 0),
    Number(area.diag || 0),
    Number(data.mcqScore || 0),
    Number(data.saqScore || 0),
    Number(data.totalScore || 0),
    0, // 교육관 보정점수 (필요 시 직접 +/- 입력)
    '=L' + rowNum + '+M' + rowNum, // 최종총점 자동 계산
    data.note || ''
  ];

  for (var m = 0; m < mcqCount; m++) {
    row.push(mcqAnswers[m] !== undefined && mcqAnswers[m] !== null ? String(mcqAnswers[m]) : '');
  }
  for (var s = 0; s < saqCount; s++) {
    row.push(saqAnswers[s] !== undefined && saqAnswers[s] !== null ? String(saqAnswers[s]) : '');
  }

  sheet.appendRow(row);

  return ContentService
    .createTextOutput(JSON.stringify({ status: 'ok', sheet: sheetName, row: rowNum }))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateGateSheet_(ss) {
  var sheetName = '평가설정';
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    var headers = ['시험유형', '시험명', '상태(OPEN/CLOSE)', '입장코드(PIN)', '안내메시지'];
    sheet.appendRow(headers);
    var headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#1e293b');
    headerRange.setFontColor('#ffffff');
    sheet.setFrozenRows(1);

    sheet.appendRow(['new', '신입사원 형성평가', 'OPEN', '8727', '교육관 안내 후 입장 코드를 입력하세요.']);
    sheet.appendRow(['old', '사원 재교육 형성평가', 'OPEN', '8727', '교육관 안내 후 입장 코드를 입력하세요.']);
    sheet.appendRow(['all', 'ATM 직원 역량 강화 검사지', 'OPEN', '8727', '교육관 안내 후 입장 코드를 입력하세요.']);
  } else {
    // 기존 시트에 'all' 행이 없으면 자동 추가
    var values = sheet.getDataRange().getValues();
    var hasAll = false;
    for (var i = 1; i < values.length; i++) {
      if (String(values[i][0] || '').trim().toLowerCase() === 'all') {
        hasAll = true;
        break;
      }
    }
    if (!hasAll) {
      sheet.appendRow(['all', 'ATM 직원 역량 강화 검사지', 'OPEN', '8727', '교육관 안내 후 입장 코드를 입력하세요.']);
    }
  }
  return sheet;
}

function findGateConfig_(testType) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = getOrCreateGateSheet_(ss);
  var values = sheet.getDataRange().getValues();
  var target = String(testType || 'new').trim().toLowerCase();

  for (var i = 1; i < values.length; i++) {
    var rowType = String(values[i][0] || '').trim().toLowerCase();
    if (rowType === target) {
      var rawStatus = String(values[i][2] || 'CLOSE').trim().toUpperCase();
      var status = rawStatus === 'OPEN' ? 'OPEN' : 'CLOSE';
      var pin = String(values[i][3] || '').trim();
      var notice = String(values[i][4] || '').trim();
      return {
        found: true,
        status: status,
        pin: pin,
        requirePin: pin.length > 0,
        notice: notice
      };
    }
  }

  return {
    found: false,
    status: 'CLOSE',
    pin: '',
    requirePin: false,
    notice: '평가 설정 정보를 찾을 수 없습니다.'
  };
}

function doGet(e) {
  try {
    var params = (e && e.parameter) ? e.parameter : {};
    var action = String(params.action || '').trim();
    var testType = String(params.testType || 'new').trim();

    if (action === 'gateStatus') {
      var cfg = findGateConfig_(testType);
      return ContentService
        .createTextOutput(JSON.stringify({
          gateSupported: true,
          status: cfg.status,
          requirePin: cfg.requirePin,
          notice: cfg.notice
        }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'verifyGate') {
      var cfgVerify = findGateConfig_(testType);
      var inputPin = String(params.pin || '').trim();

      if (cfgVerify.status !== 'OPEN') {
        return ContentService
          .createTextOutput(JSON.stringify({
            gateSupported: true,
            allowed: false,
            status: cfgVerify.status,
            message: '현재 평가가 종료되었거나 대기 상태(CLOSE)입니다.'
          }))
          .setMimeType(ContentService.MimeType.JSON);
      }

      if (!cfgVerify.requirePin || inputPin === cfgVerify.pin) {
        return ContentService
          .createTextOutput(JSON.stringify({
            gateSupported: true,
            allowed: true,
            status: 'OPEN',
            message: '입장이 확인되었습니다.'
          }))
          .setMimeType(ContentService.MimeType.JSON);
      }

      return ContentService
        .createTextOutput(JSON.stringify({
          gateSupported: true,
          allowed: false,
          status: 'OPEN',
          message: '입장 코드가 일치하지 않습니다. 다시 확인해 주세요.'
        }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService
      .createTextOutput(JSON.stringify({ status: 'ready', service: 'ATM_Edu_Test_Result' }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ status: 'error', message: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
