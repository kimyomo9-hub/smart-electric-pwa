/*!
 * 스마트 전기안전관리 V3 (독립 PWA)
 * - 음성/문장 다중 항목 자동 파서
 * - 현장 카메라 스캔(OCR) 2단계 구조: Worker Vision OCR + 로컬 데모
 * - 기존 V2의 별지 1~15호 + 안전공사 참고 2종(총 17개 서식) 유지
 *
 * 이 파일의 위쪽(순수 파서 로직)은 브라우저와 Node 테스트에서 함께 씁니다.
 */
(function (globalScope) {
  'use strict';

  // 정적 호스팅(GitHub Pages 등)에서는 /api/health·/api/ocr 서버가 없으므로 호출하지 않고
  // 「웹 앱 모드」로 동작합니다. (Cloudflare Worker처럼 API가 있는 배포에서는 그대로 서버 OCR 사용)
  const IS_STATIC_HOST = typeof location !== 'undefined' && (
    location.protocol === 'file:' ||
    /(^|\.)github\.io$/i.test(location.hostname || '')
  );

  // ---------------------------------------------------------------------------
  // 1) 서식 정의 (V2와 동일: 별지 1~15호 + 안전공사 변압기·계전기 참고)
  // ---------------------------------------------------------------------------
  const FORMS = [
    ['전기설비 점검결과', '수전전압(V)', '발전전압(V)', '설비용량(kW)', 'R상 전류(A)', 'S상 전류(A)', 'T상 전류(A)'],
    ['저압 전기설비', '절연저항(MΩ)', '누설전류(mA)', '접지저항(Ω)'],
    ['고압 전기설비', '절연저항(MΩ)', '접지저항(Ω)', '절연내력(kV)'],
    ['변압기', '제조사', '제조번호', '용량(kVA)', '1차 전압(V)', '2차 전압(V)', '1차 대지 절연저항(MΩ)', '2차 대지 절연저항(MΩ)', '접지저항(Ω)'],
    ['계전기 및 차단기', '제조사', '형식', '제조번호', 'CT비', '최소동작치', '동작시간(s)'],
    ['발전설비', '정격용량(kW)', '출력전압(V)', '접지저항(Ω)'],
    ['적외선 열화상', 'Point 1(℃)', 'Point 2(℃)', 'Point 3(℃)'],
    ['전원품질', '역률(%)', '최대전력(kW)', '전류불평형률(%)'],
    ['태양광발전설비', '인버터 형식', '정격용량(kW)', '입력전압범위(V)', '출력전압(V)', '절연저항(MΩ)', '접지저항(Ω)'],
    ['ESS', '배터리 형식', '용량(kWh)', 'PCS 형식', 'SOC(%)'],
    ['풍력발전설비', '형식', '정격용량(kW)'],
    ['연료전지', '형식', '정격출력(kW)'],
    ['수력발전설비', '설비명', '점검사항'],
    ['전기자동차 충전시설', '충전기 형식', '설치용량(kW)', '접지저항(Ω)'],
    ['공동주택 세대', '세대 호수', '절연저항(MΩ)'],
    ['안전공사 · 변압기 참고', '제조사', '제조번호', '용량(kVA)', '1차 전압(V)', '2차 전압(V)', '1차 대지 절연저항(MΩ)', '2차 대지 절연저항(MΩ)', '접지저항(Ω)'],
    ['안전공사 · 계전기 참고', '제조사', '형식', '제조번호', 'CT비', '최소동작치', '동작시간(s)']
  ];
  const FORM_COUNT = 15;
  const REF_FORM_MAP = { 15: 3, 16: 4 };
  const formKey = n => (n === 15 ? 3 : n === 16 ? 4 : n);

  // ---------------------------------------------------------------------------
  // 2) 항목 이름 별칭 · 필드 유형
  // ---------------------------------------------------------------------------
  const TEXT_FIELDS = new Set([
    '제조사', '제조번호', '형식', '설비명', '점검사항', '세대 호수',
    '인버터 형식', '배터리 형식', 'PCS 형식', '충전기 형식'
  ]);
  const RATIO_FIELDS = new Set(['CT비']);
  const NUMBER_ONLY_FIELDS = new Set(['최소동작치']);

  function baseFieldName(name) {
    return String(name || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  }

  function fieldType(name) {
    const base = baseFieldName(name);
    if (RATIO_FIELDS.has(base)) return 'ratio';
    if (TEXT_FIELDS.has(base)) return 'text';
    if (String(name).length > base.length && String(name).includes('(')) return 'number';
    if (NUMBER_ONLY_FIELDS.has(base)) return 'number';
    return 'text';
  }

  // 말할 때/전사될 때 흔히 쓰는 표현을 추가로 등록
  const EXTRA_ALIASES = {
    '수전전압': ['수전 전압', '수전측 전압', '수전측전압', '수전'],
    '발전전압': ['발전 전압', '발전측 전압'],
    '설비용량': ['설비 용량'],
    'R상 전류': ['R상전류', 'R상', '알상', '아르상', '에르상', 'R 전류', 'L1'],
    'S상 전류': ['S상전류', 'S상', '에스상', '에쓰상', 'S 전류', 'L2'],
    'T상 전류': ['T상전류', 'T상', '티상', 'T 전류', 'L3'],
    '절연저항': ['절연 저항'],
    '누설전류': ['누설 전류'],
    '접지저항': ['접지 저항', '접지'],
    '절연내력': ['절연 내력', '내전압'],
    '제조사': ['제조 회사', '메이커', '회사명'],
    '제조번호': ['제조 번호', '시리얼 번호', '시리얼', '제조 넘버'],
    '1차 전압': ['일차 전압', '1차전압', '일차전압', '1차측 전압', '1차', '일차'],
    '2차 전압': ['이차 전압', '2차전압', '이차전압', '2차측 전압', '2차', '이차'],
    '1차 대지 절연저항': ['1차 대지절연저항', '1차대지절연저항', '일차 대지 절연저항', '1차 절연저항', '일차 절연저항', '1차측 절연저항', '1차 대지 저항'],
    '2차 대지 절연저항': ['2차 대지절연저항', '2차대지절연저항', '이차 대지 절연저항', '2차 절연저항', '이차 절연저항', '2차측 절연저항', '2차 대지 저항'],
    '형식': ['타입', '모델명', '모델'],
    'CT비': ['CT 비', '시티비', '씨티비', '변류기비', 'CT'],
    '최소동작치': ['최소 동작치', '최소동작 값', '최소 동작 값', '동작치'],
    '동작시간': ['동작 시간', '차단시간', '동작 초'],
    '정격용량': ['정격 용량'],
    '출력전압': ['출력 전압'],
    'Point 1': ['포인트 1', '포인트1', '포인트 원', '포인트 일', 'P1'],
    'Point 2': ['포인트 2', '포인트2', '포인트 이', 'P2'],
    'Point 3': ['포인트 3', '포인트3', '포인트 삼', 'P3'],
    '최대전력': ['최대 전력'],
    '전류불평형률': ['전류 불평형률', '불평형률', '불평형율'],
    '인버터 형식': ['인버터형식', '인버터'],
    '입력전압범위': ['입력 전압 범위', '입력전압 범위', '입력전압'],
    '배터리 형식': ['배터리형식', '배터리'],
    'PCS 형식': ['PCS형식', '피씨에스 형식', '피씨에스', 'PCS'],
    'SOC': ['에스오씨', '배터리 잔량', '충전율'],
    '정격출력': ['정격 출력'],
    '설비명': ['설비 명', '설비 이름'],
    '점검사항': ['점검 사항'],
    '충전기 형식': ['충전기형식', '충전기'],
    '설치용량': ['설치 용량'],
    '세대 호수': ['세대호수', '호수', '세대']
  };

  // 여러 항목이 공통으로 쓰는 줄임말 (현재 서식의 해당 항목에만 매핑)
  const GENERIC_ALIASES = [
    { alias: '용량', test: base => base === '용량' || base.endsWith('용량') },
    { alias: '절연저항', test: base => base.endsWith('절연저항') },
    { alias: '형식', test: base => base.endsWith('형식') },
    { alias: '전압', test: base => base.endsWith('전압') }
  ];

  function aliasToRegex(alias) {
    const raw = String(alias || '').trim();
    const chars = Array.from(raw.replace(/\s+/g, ''));
    if (!chars.length) return null;
    const escaped = chars.map(ch => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    let pattern = escaped.join('\\s*');
    if (/^[A-Za-z0-9]/.test(chars[0])) pattern = '(?<![A-Za-z0-9])' + pattern;
    // 모델명("PCS-500") 같은 값 안의 영문 약어를 항목명으로 오인하지 않도록
    if (/[A-Za-z0-9]$/.test(chars[chars.length - 1])) pattern = pattern + '(?![A-Za-z0-9]|[-_][0-9A-Za-z])';
    try {
      return new RegExp(pattern, 'gi');
    } catch (e) {
      return new RegExp(escaped.join('\\s*'), 'g');
    }
  }

  const aliasCache = new Map();

  function buildAliasTable(formFields) {
    const cacheKey = formFields.join('|');
    if (aliasCache.has(cacheKey)) return aliasCache.get(cacheKey);

    const bases = formFields.map(baseFieldName);
    const map = new Map();

    const add = (alias, targets) => {
      const a = String(alias || '').trim();
      if (!a) return;
      const key = a.toLowerCase().replace(/\s+/g, '');
      if (!key) return;
      let entry = map.get(key);
      if (!entry) {
        entry = { alias: a, key, targets: [] };
        map.set(key, entry);
      }
      for (const t of targets) {
        if (!entry.targets.includes(t)) entry.targets.push(t);
      }
    };

    bases.forEach((base, i) => {
      add(base, [i]);
      const extras = EXTRA_ALIASES[base] || [];
      extras.forEach(alias => add(alias, [i]));
    });

    for (const generic of GENERIC_ALIASES) {
      const targets = [];
      bases.forEach((b, i) => { if (generic.test(b)) targets.push(i); });
      if (targets.length) add(generic.alias, targets);
    }

    const table = [];
    for (const entry of map.values()) {
      const regex = aliasToRegex(entry.alias);
      if (!regex) continue;
      table.push({
        alias: entry.alias,
        key: entry.key,
        targets: entry.targets,
        regex,
        length: entry.alias.replace(/\s+/g, '').length
      });
    }
    // 긴 별칭을 먼저 스캔하도록 정렬(동점은 원래 순서 유지)
    table.sort((a, b) => b.length - a.length);
    aliasCache.set(cacheKey, table);
    return table;
  }

  function findAliasMatches(text, table) {
    const hits = [];
    for (const entry of table) {
      entry.regex.lastIndex = 0;
      let m;
      let guard = 0;
      while ((m = entry.regex.exec(text)) !== null) {
        if (guard++ > 500) break;
        if (!m[0] || !m[0].length) {
          entry.regex.lastIndex++;
          continue;
        }
        hits.push({ start: m.index, end: m.index + m[0].length, entry });
      }
    }
    hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    const chosen = [];
    let lastEnd = -1;
    for (const hit of hits) {
      if (hit.start < lastEnd) continue;
      chosen.push(hit);
      lastEnd = hit.end;
    }
    return chosen;
  }

  // ---------------------------------------------------------------------------
  // 3) 숫자(아라비아/한글) 추출
  // ---------------------------------------------------------------------------
  const KOREAN_DIGITS = { '영': 0, '공': 0, '일': 1, '이': 2, '삼': 3, '사': 4, '오': 5, '육': 6, '륙': 6, '칠': 7, '팔': 8, '구': 9 };
  const KOREAN_UNITS = { '십': 10, '백': 100, '천': 1000, '만': 10000, '억': 100000000 };
  const KOREAN_NUM_CHARS = '영공일이삼사오육륙칠팔구십백천만억점쩜';
  const ATTACHED_UNITS = ['옴', '볼트', '암페어', '암페아', '메가', '킬로', '밀리', '와트', '퍼센트', '프로', '도', '초', '배', '씨', '시', '분', '요'];

  function parseKoreanInt(str) {
    if (!str) return null;
    let result = 0;
    let section = 0;
    let number = 0;
    let sawAny = false;
    const chars = Array.from(str);
    let i = 0;
    while (i < chars.length) {
      const ch = chars[i];
      if (/[0-9]/.test(ch)) {
        let digits = '';
        while (i < chars.length && /[0-9]/.test(chars[i])) { digits += chars[i]; i++; }
        number = Number(digits);
        sawAny = true;
        continue;
      }
      if (KOREAN_DIGITS[ch] !== undefined) {
        number = number * 10 + KOREAN_DIGITS[ch];
        sawAny = true;
        i++;
        continue;
      }
      if (KOREAN_UNITS[ch] !== undefined) {
        const unit = KOREAN_UNITS[ch];
        sawAny = true;
        if (unit >= 10000) {
          section += number;
          number = 0;
          if (section === 0) section = 1;
          result += section * unit;
          section = 0;
        } else {
          section += (number === 0 ? 1 : number) * unit;
          number = 0;
        }
        i++;
        continue;
      }
      return null;
    }
    if (!sawAny) return null;
    return result + section + number;
  }

  function koreanToNumber(input) {
    const raw = String(input === null || input === undefined ? '' : input).trim();
    if (!raw) return null;
    const s = raw.replace(/\s+/g, '').replace(/쩜/g, '점');
    if (!s) return null;
    const parts = s.split('점');
    if (parts.length > 2) return null;
    const intVal = parseKoreanInt(parts[0] === '' ? '영' : parts[0]);
    if (intVal === null) return null;
    if (parts.length === 1) return intVal;
    const decPart = parts[1];
    if (!decPart) return intVal;
    let decDigits = '';
    for (const ch of Array.from(decPart)) {
      if (/[0-9]/.test(ch)) decDigits += ch;
      else if (KOREAN_DIGITS[ch] !== undefined) decDigits += String(KOREAN_DIGITS[ch]);
      else return null;
    }
    if (!decDigits) return intVal;
    const out = Number(intVal + '.' + decDigits);
    return Number.isFinite(out) ? out : null;
  }

  function cleanSegment(segment) {
    let s = String(segment === null || segment === undefined ? '' : segment);
    s = s.replace(/^[\s,:;=\-·]+/, '');
    for (let k = 0; k < 3; k++) {
      const before = s;
      s = s.replace(/^(?:은|는|이|가|요|값은|값이|값|수치는|수치가|수치|결과는|결과가|결과|그리고|또)\s*[:=]?\s+/u, '');
      s = s.replace(/^[,:=]\s*/, '');
      if (s === before) break;
    }
    s = s.replace(/\s*(?:입니다|이에요|예요|이야|이다|이죠|죠)$/u, '');
    s = s.replace(/\s+요$/u, '');
    s = s.replace(/^[\s\]\)\}·,;]+/, '');
    s = s.replace(/[\s,;\]\)\}]+$/u, '');
    return s.trim();
  }

  function extractKoreanNumberValue(s) {
    const numSet = '[' + KOREAN_NUM_CHARS + ']';
    const idx = s.search(new RegExp(numSet));
    if (idx < 0) return null;
    const sub = s.slice(idx);
    const m = sub.match(new RegExp(numSet + '+(?:\\s*' + numSet + '+)*'));
    if (!m) return null;
    const phrase = m[0];
    const after = sub.slice(phrase.length);
    if (after) {
      const nextChar = Array.from(after)[0];
      if (/[가-힣]/.test(nextChar)) {
        if (!ATTACHED_UNITS.some(unit => after.startsWith(unit))) return null;
      }
    }
    const num = koreanToNumber(phrase);
    return Number.isFinite(num) ? num : null;
  }

  function extractNumberValue(segment) {
    let s = cleanSegment(segment);
    if (!s) return null;
    // "5점2" 같은 전사 보정
    s = s.replace(/(\d+)\s*[점쩜]\s*(\d+)/g, '$1.$2');
    const arabic = s.match(/-?\d[\d,]*(?:\.\d+)?(?:\s*[/:]\s*\d[\d,]*(?:\.\d+)?)?/);
    if (arabic) {
      return arabic[0].replace(/,/g, '').replace(/\s*[/:]\s*/g, '/');
    }
    const kor = extractKoreanNumberValue(s);
    if (kor !== null) return String(kor);
    return null;
  }

  function extractRatioValue(segment) {
    const s = cleanSegment(segment);
    if (!s) return null;
    const ratio = s.match(/\d[\d,]*(?:\.\d+)?\s*[/:]\s*\d[\d,]*(?:\.\d+)?/);
    if (ratio) return ratio[0].replace(/,/g, '').replace(/\s*[/:]\s*/g, '/');
    const dae = s.match(/([0-9]+|[영공일이삼사오육륙칠팔구십백천만]+)\s*(?:대|분의|over|슬래시)\s*([0-9]+|[영공일이삼사오육륙칠팔구십백천만]+)/i);
    if (dae) {
      const a = /[0-9]/.test(dae[1]) ? dae[1] : koreanToNumber(dae[1]);
      const b = /[0-9]/.test(dae[2]) ? dae[2] : koreanToNumber(dae[2]);
      if (a !== null && b !== null) return String(a) + '/' + String(b);
    }
    return extractNumberValue(s);
  }

  function extractTextValue(segment, fieldName) {
    let s = cleanSegment(segment);
    if (!s) return '';
    s = s.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
    if (!s) return '';
    const isCodeField = /제조번호|번호|호수/.test(fieldName);
    if (isCodeField) {
      if (/^[영공일이삼사오육륙칠팔구십백천만억점쩜\s]+$/.test(s)) {
        const num = koreanToNumber(s.replace(/\s+/g, ''));
        if (num !== null) return String(num);
      }
      const hm = s.match(/^([영공일이삼사오육륙칠팔구십백천만]+)\s*호$/);
      if (hm) {
        const num = koreanToNumber(hm[1]);
        if (num !== null) return String(num) + '호';
      }
    }
    return s.replace(/\s+/g, ' ').trim();
  }

  function chooseTargetField(entry, formFields, values, usedFields) {
    const candidates = entry.targets.filter(i => !usedFields.has(formFields[i]));
    const pool = candidates.length ? candidates : entry.targets;
    if (!pool.length) return null;
    const normAlias = entry.alias.toLowerCase().replace(/\s+/g, '');
    for (const i of pool) {
      const b = baseFieldName(formFields[i]).toLowerCase().replace(/\s+/g, '');
      if (b === normAlias) return formFields[i];
    }
    for (const i of pool) {
      const f = formFields[i];
      if (!String((values && values[f]) || '').trim()) return f;
    }
    return formFields[pool[0]];
  }

  // ---------------------------------------------------------------------------
  // 4) 문장(음성 전사/OCR 텍스트) → 여러 항목 매핑
  // ---------------------------------------------------------------------------
  function parseFieldValues(rawText, formFields, options) {
    const opts = options || {};
    const text = String(rawText === null || rawText === undefined ? '' : rawText);
    const table = buildAliasTable(formFields);
    const chosen = findAliasMatches(text, table);
    const updates = [];
    const updateIndex = new Map();
    const usedFields = new Set();
    const values = opts.values || {};

    const putUpdate = (update) => {
      if (updateIndex.has(update.field)) {
        updates[updateIndex.get(update.field)] = update;
      } else {
        updateIndex.set(update.field, updates.length);
        updates.push(update);
      }
      usedFields.add(update.field);
    };

    chosen.forEach((hit, i) => {
      const end = i + 1 < chosen.length ? chosen[i + 1].start : text.length;
      const segment = text.slice(hit.end, end);
      const field = chooseTargetField(hit.entry, formFields, values, usedFields);
      if (!field) return;
      const type = fieldType(field);
      let value;
      if (type === 'text') value = extractTextValue(segment, field);
      else if (type === 'ratio') value = extractRatioValue(segment);
      else value = extractNumberValue(segment);
      if (value === null || value === undefined) return;
      const str = String(value).trim();
      if (!str) return;
      // 글자 항목은 한글/영문/숫자가 하나라도 있어야 값으로 인정(괄호, 기호만 있는 오인식 방지)
      if (type === 'text' && !/[가-힣A-Za-z0-9]/.test(str)) return;
      putUpdate({ field, value: str, raw: segment.trim(), matched: hit.entry.alias });
    });

    // 항목 이름 없이 숫자/값만 말한 경우: 현재 선택(포커스) 칸에 입력
    if (updates.length === 0 && typeof opts.activeField === 'number' && opts.activeField >= 0 && opts.activeField < formFields.length) {
      const field = formFields[opts.activeField];
      const type = fieldType(field);
      let value;
      if (type === 'text') value = extractTextValue(text, field);
      else if (type === 'ratio') value = extractRatioValue(text);
      else value = extractNumberValue(text);
      if (value !== null && value !== undefined && String(value).trim() !== '') {
        updates.push({ field, value: String(value).trim(), raw: text.trim(), fallback: true });
      }
    }
    return updates;
  }

  // ---------------------------------------------------------------------------
  // 4-2) 전 서식 자동 라우팅 (Auto-Route)
  //   서식을 미리 고르지 않아도 항목 이름·맥락 키워드로 알맞은 서식(들)을 찾아
  //   해당 서식별로 나누어 입력합니다. (여러 서식 혼합 입력도 지원)
  // ---------------------------------------------------------------------------
  // 실측/시험 항목 판별: 제조사·형식·용량 같은 명판/사양 항목을 뺀 나머지가 현장 실측·시험값 칸
  const NON_MEASURED_BASES = new Set([
    '제조사', '제조번호', '형식', '설비명', '점검사항', '세대 호수', 'CT비',
    '인버터 형식', '배터리 형식', 'PCS 형식', '충전기 형식',
    '용량', '정격용량', '설비용량', '설치용량', '정격출력', '입력전압범위'
  ]);

  function isMeasuredField(name) {
    const base = baseFieldName(name);
    if (NON_MEASURED_BASES.has(base)) return false;
    return true;
  }

  // 서식별 맥락 키워드 — 항목명에 없는 현장 용어까지 서식 선택에 활용
  const FORM_KEYWORDS = {
    0: ['전기설비 점검결과', '전기설비점검결과', '수전', '수전전압', '수전 전압', 'R상', 'S상', 'T상'],
    1: ['저압 전기설비', '저압전기설비', '저압', '누설전류', '누설 전류'],
    2: ['고압 전기설비', '고압전기설비', '고압', '절연내력', '내전압'],
    3: ['변압기', '1차 전압', '2차 전압', '일차 전압', '이차 전압', '대지 절연저항', '유온', '탭', '권선'],
    4: ['계전기 및 차단기', '계전기및차단기', '계전기', '차단기', '보호계전기', 'CT비', '최소동작치', '동작시간'],
    5: ['발전설비', '발전기', '비상발전', '비상 발전', '엔진', '축전지'],
    6: ['적외선 열화상', '적외선', '열화상', '포인트', 'Point'],
    7: ['전원품질', '전원 품질', '역률', '최대전력', '전류불평형률', '불평형률'],
    8: ['태양광발전설비', '태양광 발전설비', '태양광', '어레이', '모듈', '인버터', '스트링', '일사', '일사량'],
    9: ['ESS', '에너지저장장치', '에너지 저장장치', '배터리', 'PCS', 'SOC', 'BMS', 'UPS', '무정전'],
    10: ['풍력발전설비', '풍력 발전설비', '풍력', '풍력발전기', '풍력 발전기', '블레이드'],
    11: ['연료전지', '연료 전지', '정격출력', '스택'],
    12: ['수력발전설비', '수력 발전설비', '수력', '수차', '댐'],
    13: ['전기자동차 충전시설', '전기자동차충전시설', '전기자동차', '전기 자동차', '충전시설', '충전기', '급속충전', '완속충전', 'EV'],
    14: ['공동주택 세대', '공동주택세대', '공동주택', '세대 호수', '세대호수', '아파트', '세대']
  };

  let globalAliasTableCache = null;
  function buildGlobalAliasTable() {
    if (globalAliasTableCache) return globalAliasTableCache;
    const map = new Map();
    const add = (alias, fk, field) => {
      const a = String(alias || '').trim();
      if (!a) return;
      const key = a.toLowerCase().replace(/\s+/g, '');
      if (!key) return;
      let entry = map.get(key);
      if (!entry) {
        const regex = aliasToRegex(a);
        if (!regex) return;
        entry = { alias: a, key, targets: [], regex, length: a.replace(/\s+/g, '').length };
        map.set(key, entry);
      }
      if (!entry.targets.some(t => t.fk === fk && t.field === field)) entry.targets.push({ fk, field });
    };
    for (let fk = 0; fk < FORM_COUNT; fk++) {
      const fields = FORMS[fk].slice(1);
      const bases = fields.map(baseFieldName);
      bases.forEach((base, i) => {
        const field = fields[i];
        add(base, fk, field);
        (EXTRA_ALIASES[base] || []).forEach(al => add(al, fk, field));
      });
      for (const generic of GENERIC_ALIASES) {
        bases.forEach((b, i) => { if (generic.test(b)) add(generic.alias, fk, fields[i]); });
      }
    }
    const table = Array.from(map.values());
    table.forEach(entry => { entry.forms = Array.from(new Set(entry.targets.map(t => t.fk))); });
    table.sort((a, b) => b.length - a.length);
    globalAliasTableCache = table;
    return table;
  }

  let keywordTableCache = null;
  function buildKeywordTable() {
    if (keywordTableCache) return keywordTableCache;
    const table = [];
    Object.keys(FORM_KEYWORDS).forEach(fk => {
      FORM_KEYWORDS[fk].forEach(kw => {
        const regex = aliasToRegex(kw);
        if (!regex) return;
        const length = kw.replace(/\s+/g, '').length;
        table.push({ fk: Number(fk), keyword: kw, regex, length, weight: 3 + Math.min(6, length * 0.6) });
      });
    });
    table.sort((a, b) => b.length - a.length);
    keywordTableCache = table;
    return table;
  }

  function findKeywordMatches(text) {
    const table = buildKeywordTable();
    const hits = [];
    for (const entry of table) {
      entry.regex.lastIndex = 0;
      let m;
      let guard = 0;
      while ((m = entry.regex.exec(text)) !== null) {
        if (guard++ > 300) break;
        if (!m[0] || !m[0].length) { entry.regex.lastIndex++; continue; }
        hits.push({ start: m.index, end: m.index + m[0].length, fk: entry.fk, keyword: entry.keyword, weight: entry.weight });
      }
    }
    hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    const chosen = [];
    let lastEnd = -1;
    for (const hit of hits) {
      if (hit.start < lastEnd) continue;
      chosen.push(hit);
      lastEnd = hit.end;
    }
    return chosen;
  }

  function spanDistance(aStart, aEnd, bStart, bEnd) {
    if (bStart >= aEnd) return bStart - aEnd;
    if (aStart >= bEnd) return aStart - bEnd;
    return 0;
  }

  function computeSentenceRanges(text) {
    const ranges = [];
    const sep = /\n+|(?:[.!?](?=\s|$))|(?:그리고|그런데|또)\s+/g;
    let start = 0;
    let m;
    while ((m = sep.exec(text)) !== null) {
      const end = m.index + m[0].length;
      if (m.index > start) ranges.push([start, m.index]);
      start = end;
    }
    if (start < text.length) ranges.push([start, text.length]);
    if (!ranges.length) ranges.push([0, text.length]);
    return ranges;
  }

  function sentenceIndexAt(ranges, pos) {
    for (let i = 0; i < ranges.length; i++) {
      if (pos >= ranges[i][0] && pos < ranges[i][1]) return i;
    }
    return ranges.length - 1;
  }

  function chooseRoutedField(fields, aliasKey, mergedValues, usedSet) {
    if (!fields.length) return null;
    const candidates = fields.filter(f => !usedSet.has(f));
    const pool = candidates.length ? candidates : fields;
    for (const f of pool) {
      const b = baseFieldName(f).toLowerCase().replace(/\s+/g, '');
      if (b === aliasKey) return f;
    }
    for (const f of pool) {
      if (!String((mergedValues && mergedValues[f]) || '').trim()) return f;
    }
    return pool[0];
  }

  function parseRoutedValues(rawText, options) {
    const opts = options || {};
    const text = String(rawText === null || rawText === undefined ? '' : rawText);
    const currentFk = Number.isInteger(opts.currentFk) ? opts.currentFk : -1;
    const valuesByForm = opts.valuesByForm || {};
    const result = [];
    if (!text.trim()) return result;

    const table = buildGlobalAliasTable();
    const chosen = findAliasMatches(text, table);

    // 항목명이 없으면 현재 서식의 선택 칸(activeField)에만 숫자 입력 (기존 동작 유지)
    if (!chosen.length) {
      if (currentFk >= 0 && currentFk < FORM_COUNT && typeof opts.activeField === 'number' && opts.activeField >= 0) {
        const formFields = FORMS[currentFk].slice(1);
        if (opts.activeField < formFields.length) {
          const field = formFields[opts.activeField];
          const type = fieldType(field);
          let value;
          if (type === 'text') value = extractTextValue(text, field);
          else if (type === 'ratio') value = extractRatioValue(text);
          else value = extractNumberValue(text);
          if (value !== null && value !== undefined && String(value).trim() !== '') {
            const str = String(value).trim();
            if (!(type === 'text' && !/[가-힣A-Za-z0-9]/.test(str))) {
              result.push({ fk: currentFk, updates: [{ field, value: str, raw: text.trim(), fallback: true }] });
            }
          }
        }
      }
      return result;
    }

    const kwHits = findKeywordMatches(text);
    const uniqueHits = [];
    chosen.forEach(h => { if (h.entry.forms.length === 1) uniqueHits.push({ start: h.start, end: h.end, fk: h.entry.forms[0] }); });

    // 같은 문장 안의 맥락을 우선하고, 다른 문장의 맥락은 약하게(0.3) 반영
    const ranges = computeSentenceRanges(text);
    const hitSentence = chosen.map(h => sentenceIndexAt(ranges, h.start));
    const kwSentence = kwHits.map(k => sentenceIndexAt(ranges, k.start));
    const uniqueSentence = uniqueHits.map(u => sentenceIndexAt(ranges, u.start));

    const updatesByForm = new Map();
    const usedByForm = new Map();
    const getUpdates = fk => { if (!updatesByForm.has(fk)) updatesByForm.set(fk, []); return updatesByForm.get(fk); };
    const getUsed = fk => { if (!usedByForm.has(fk)) usedByForm.set(fk, new Set()); return usedByForm.get(fk); };

    const contextScore = (fk, hit, hitIdx) => {
      let score = 0;
      for (let i = 0; i < kwHits.length; i++) {
        const kw = kwHits[i];
        if (kw.fk !== fk) continue;
        const d = spanDistance(hit.start, hit.end, kw.start, kw.end);
        if (d > 160) continue;
        const w = kwSentence[i] === hitSentence[hitIdx] ? 1 : 0.3;
        score += w * kw.weight / (1 + d / 8);
      }
      for (let i = 0; i < uniqueHits.length; i++) {
        const uh = uniqueHits[i];
        if (uh.start === hit.start || uh.fk !== fk) continue;
        const d = spanDistance(hit.start, hit.end, uh.start, uh.end);
        if (d > 160) continue;
        const w = uniqueSentence[i] === hitSentence[hitIdx] ? 1 : 0.3;
        score += w * 3.0 / (1 + d / 8);
      }
      return score;
    };

    chosen.forEach((hit, i) => {
      // 1) 서식(fk)별 점수: 항목명 일치 + 맥락 키워드 + 단서 항목 + 현재 서식 가산
      const formScores = new Map();
      for (const t of hit.entry.targets) {
        const base = baseFieldName(t.field).toLowerCase().replace(/\s+/g, '');
        let s = contextScore(t.fk, hit, i);
        if (base === hit.entry.key) s += 1.5;
        if (t.fk === currentFk) s += 1.0;
        if (hit.entry.forms.length === 1) s += 2.0; // 별칭 자체가 한 서식에만 있는 항목
        if (!formScores.has(t.fk) || s > formScores.get(t.fk) + 1e-9) formScores.set(t.fk, s);
      }
      let bestFk = null;
      let bestScore = -Infinity;
      for (const [fk, s] of formScores.entries()) {
        if (s > bestScore + 1e-9) { bestFk = fk; bestScore = s; }
        else if (Math.abs(s - bestScore) <= 1e-9) {
          // 동점이면 현재 서식 → 낮은 별지 번호
          if (fk === currentFk && bestFk !== currentFk) bestFk = fk;
          else if (bestFk !== currentFk && fk < bestFk) bestFk = fk;
        }
      }
      if (bestFk === null) return;

      // 2) 그 서식 안에서 항목 선택 (별칭 일치 → 비어 있는 항목 → 첫 항목)
      const fieldsInForm = hit.entry.targets.filter(t => t.fk === bestFk).map(t => t.field);
      const merged = Object.assign({}, valuesByForm[bestFk] || {});
      getUpdates(bestFk).forEach(u => { merged[u.field] = u.value; });
      const used = getUsed(bestFk);
      const field = chooseRoutedField(fieldsInForm, hit.entry.key, merged, used);
      if (!field) return;

      // 3) 값 추출
      const end = i + 1 < chosen.length ? chosen[i + 1].start : text.length;
      const segment = text.slice(hit.end, end);
      const type = fieldType(field);
      let value;
      if (type === 'text') value = extractTextValue(segment, field);
      else if (type === 'ratio') value = extractRatioValue(segment);
      else value = extractNumberValue(segment);
      if (value === null || value === undefined) return;
      const str = String(value).trim();
      if (!str) return;
      if (type === 'text' && !/[가-힣A-Za-z0-9]/.test(str)) return;
      // 같은 문장에서 같은 항목을 다시 말하면 나중 값을 최종값으로 (기존 파서와 동일)
      const existing = used.has(field) ? getUpdates(bestFk).find(u => u.field === field) : null;
      if (existing) {
        existing.value = str;
        existing.raw = segment.trim();
      } else {
        getUpdates(bestFk).push({ field, value: str, raw: segment.trim(), matched: hit.entry.alias });
        used.add(field);
      }
    });

    Array.from(updatesByForm.keys()).sort((a, b) => a - b).forEach(fk => {
      const ups = updatesByForm.get(fk);
      if (ups.length) result.push({ fk, updates: ups });
    });
    return result;
  }

  function formDisplayName(fk) {
    return `별지 ${fk + 1}호 ${FORMS[fk][0]}`;
  }

  // ---------------------------------------------------------------------------
  // 5) 음성/문장 명령 파서 ("별지 9호 이동", "저장", "누락 확인" 등)
  // ---------------------------------------------------------------------------
  function parseSmallNumber(token) {
    if (/^[0-9]+$/.test(token)) return Number(token);
    return koreanToNumber(token);
  }

  function parseCommands(rawText) {
    let text = String(rawText === null || rawText === undefined ? '' : rawText).trim();
    const commands = [];
    if (!text) return { commands, remainder: '' };

    const consume = (regex, handler) => {
      text = text.replace(regex, function () {
        const args = Array.prototype.slice.call(arguments);
        const whole = args[0];
        const groups = args.slice(1, -2);
        try { handler(whole, groups); } catch (e) { /* ignore malformed command */ }
        return ' ';
      });
    };

    // 1) "별지 9호 이동" / "별지 구호" / "9호 서식 이동"
    consume(/별지\s*([0-9]+|[영공일이삼사오육륙칠팔구십]+)\s*호(?:\s*(?:서식|양식))?(?:\s*(?:로|으로))?(?:\s*(?:이동|열어\s*줘|열어|열기|가\s*줘|가|보여\s*줘|보여|해\s*줘))?/g, (m, g) => {
      const n = parseSmallNumber(g[0]);
      if (n !== null && n >= 1 && n <= FORM_COUNT) commands.push({ type: 'move', formNumber: n, index: n - 1 });
    });
    consume(/([0-9]+)\s*호\s*(?:서식|양식)\s*(?:로|으로)?\s*(?:이동|열어\s*줘|열어|열기|가\s*줘|보여\s*줘)/g, (m, g) => {
      const n = Number(g[0]);
      if (n >= 1 && n <= FORM_COUNT) commands.push({ type: 'move', formNumber: n, index: n - 1 });
    });

    // 2) 이전/다음 서식
    consume(/(?:다음|차례)\s*(?:서식|별지|페이지)(?:으로)?(?:\s*(?:이동|열어|가|보여\s*줘|보여))?/g, () => {
      commands.push({ type: 'next_form' });
    });
    consume(/(?:이전|이번\s*전|앞)\s*(?:서식|별지|페이지)(?:으로)?(?:\s*(?:이동|열어|가|보여\s*줘|보여))?/g, () => {
      commands.push({ type: 'prev_form' });
    });

    // 3) 전체 현황 / 누락 확인
    consume(/(?:전체)\s*(?:현황|누락|보기|요약)(?:\s*(?:확인|보기|보여\s*줘|보여))?(?:\s*(?:해\s*줘|해))?/g, () => {
      commands.push({ type: 'summary_all' });
    });
    consume(/(?:누락\s*(?:확인|보기|검사|점검)?|빈칸\s*확인|빠진\s*항목\s*확인)(?:\s*(?:해\s*줘|해))?/g, () => {
      commands.push({ type: 'summary_current' });
    });

    // 4) 다음 항목(포커스 이동)
    consume(/다음\s*항목(?:으로)?(?:\s*(?:이동|가|넘어\s*가|보여\s*줘))?/g, () => {
      commands.push({ type: 'next_field' });
    });

    // 5) 저장
    consume(/저장(?:해\s*줘|해주세요|해|하기)?/g, () => {
      commands.push({ type: 'save' });
    });

    // 6) 카메라 스캔 / 앨범
    consume(/(?:스캔|촬영|카메라|사진\s*스캔|사진\s*찍\s*(?:어|어\s*줘|자)|찍어\s*줘)(?:\s*(?:해\s*줘|해|해주세요|시작))?/g, () => {
      commands.push({ type: 'camera' });
    });
    consume(/사진\s*(?:첨부|선택|불러오기)(?:\s*(?:해\s*줘|해))?/g, () => {
      commands.push({ type: 'gallery' });
    });

    // 7) 되돌리기
    consume(/(?:되돌리기|되돌려\s*줘|되돌려|실행\s*취소|언두|취소)/g, () => {
      commands.push({ type: 'undo' });
    });

    text = text.replace(/\s+/g, ' ').replace(/^[\s,.;:!?]+|[\s,.;:!?]+$/g, '').trim();
    return { commands, remainder: text };
  }

  // ---------------------------------------------------------------------------
  // 6) 데모 OCR 샘플 텍스트
  // ---------------------------------------------------------------------------
  const DEMO_SAMPLES = {
    '수전전압': '22900', '발전전압': '380', '설비용량': '500',
    'R상 전류': '45', 'S상 전류': '47', 'T상 전류': '46',
    '절연저항': '120', '누설전류': '0.4', '접지저항': '5.2', '절연내력': '28',
    '제조사': '현대일렉트릭', '제조번호': 'HE-2021-8871', '용량': '500',
    '1차 전압': '22900', '2차 전압': '380',
    '1차 대지 절연저항': '120', '2차 대지 절연저항': '85',
    '형식': 'Vacuum', 'CT비': '100/5', '최소동작치': '0.5', '동작시간': '0.08',
    '정격용량': '50', '출력전압': '380',
    'Point 1': '35.2', 'Point 2': '38.7', 'Point 3': '41.5',
    '역률': '95', '최대전력': '450', '전류불평형률': '2.8',
    '인버터 형식': 'SMA', '입력전압범위': '1000',
    '배터리 형식': 'LFP', 'PCS 형식': 'PCS-500', 'SOC': '78',
    '정격출력': '100', '설비명': '수력 1호', '점검사항': '외관 양호',
    '충전기 형식': '급속', '설치용량': '50', '세대 호수': '101호'
  };

  function buildDemoOcrText(formIndex) {
    const def = FORMS[formIndex] || FORMS[0];
    const fields = def.slice(1);
    const lines = ['[데모 OCR 샘플 · ' + def[0] + ']'];
    fields.forEach(name => {
      const base = baseFieldName(name);
      const value = Object.prototype.hasOwnProperty.call(DEMO_SAMPLES, base) ? DEMO_SAMPLES[base] : '1';
      lines.push(base + ' ' + value);
    });
    return lines.join('\n');
  }

  // ===========================================================================
  // 7) 브라우저 앱 (DOM 초기화) — Node 테스트에서는 실행되지 않음
  // ===========================================================================
  const api = {
    FORMS,
    FORM_COUNT,
    REF_FORM_MAP,
    formKey,
    baseFieldName,
    fieldType,
    buildAliasTable,
    findAliasMatches,
    parseFieldValues,
    parseSentence: parseFieldValues,
    parseRoutedValues,
    isMeasuredField,
    FORM_KEYWORDS,
    buildGlobalAliasTable,
    buildKeywordTable,
    formDisplayName,
    parseCommands,
    koreanToNumber,
    parseKoreanInt,
    extractNumberValue,
    extractRatioValue,
    extractTextValue,
    buildDemoOcrText,
    DEMO_SAMPLES
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof globalScope !== 'undefined') globalScope.SmartSafetyParser = api;

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return; // Node 테스트 환경
  }

  // ---------------------------------------------------------------------------
  // DOM 유틸
  // ---------------------------------------------------------------------------
  const $ = id => document.getElementById(id);
  const STORAGE_PREFIX = 'safety-v3';
  const INDEX_KEY = STORAGE_PREFIX + ':index';
  const LAST_KEY = STORAGE_PREFIX + ':last';

  let idx = 0;
  let activeField = 0;
  let cache = {};
  let autoSaveTimer = null;
  let undoStack = [];
  let undoBannerTimer = null;
  let fieldFlashTimers = new Map();

  // 음성 인식 상태
  let recognition = null;
  let wantListening = false;
  let isListening = false;
  let restartTimer = null;
  let sessionSummary = [];
  let interimText = '';
  let voiceErrorFlag = false;

  // PWA 설치 배너
  let deferredInstallPrompt = null;

  // ---------------------------------------------------------------------------
  // 저장/레코드
  // ---------------------------------------------------------------------------
  function emptyRec() {
    return { values: {}, note: '', review: '미검토', photos: [] };
  }

  function normalizeRec(parsed) {
    return {
      values: (parsed && parsed.values && typeof parsed.values === 'object') ? parsed.values : {},
      note: (parsed && parsed.note) || '',
      review: (parsed && parsed.review) || '미검토',
      photos: (parsed && Array.isArray(parsed.photos)) ? parsed.photos : []
    };
  }

  function siteDatePrefix() {
    const s = $('site').value.trim();
    const d = $('date').value;
    if (!s || !d) return null;
    return STORAGE_PREFIX + ':' + s + ':' + d;
  }

  function recStorageKey(fk) {
    const prefix = siteDatePrefix();
    return prefix ? prefix + ':f' + fk : null;
  }

  function getRec(fk) {
    if (!cache[fk]) {
      const sk = recStorageKey(fk);
      if (sk) {
        try {
          const raw = localStorage.getItem(sk);
          if (raw) cache[fk] = normalizeRec(JSON.parse(raw));
        } catch (e) { /* ignore broken storage */ }
      }
      if (!cache[fk]) cache[fk] = emptyRec();
    }
    return cache[fk];
  }

  function setStatus(text, tone) {
    const el = $('status');
    if (el) {
      el.textContent = text;
      el.className = 'status-box' + (tone ? ' ' + tone : '');
    }
    // 미리보기가 열려 있으면 상단 슬림 바에도 같은 안내를 보여 줍니다.
    if (isPreviewOpen() && $('preview-status')) {
      const pv = $('preview-status');
      pv.textContent = text || '';
      pv.className = 'preview-status' + (tone ? ' ' + tone : '');
      pv.hidden = !text;
    }
  }

  function loadIndex() {
    try {
      const arr = JSON.parse(localStorage.getItem(INDEX_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function saveIndexEntry(site, date) {
    const arr = loadIndex().filter(item => !(item.site === site && item.date === date));
    arr.unshift({ site, date, savedAt: new Date().toISOString() });
    try {
      localStorage.setItem(INDEX_KEY, JSON.stringify(arr.slice(0, 30)));
    } catch (e) { /* storage full */ }
  }

  function renderSavedList() {
    const arr = loadIndex();
    const wrap = $('saved-wrap');
    const list = $('saved-list');
    if (!wrap || !list) return;
    list.replaceChildren();
    if (!arr.length) {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = 'block';
    arr.slice(0, 6).forEach(item => {
      const row = document.createElement('div');
      row.className = 'saved-item';
      const info = document.createElement('div');
      info.className = 'info';
      const title = document.createElement('strong');
      title.textContent = item.site;
      const sm = document.createElement('small');
      sm.textContent = item.date;
      info.append(title, sm);

      const acts = document.createElement('div');
      acts.className = 'acts';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'alt small';
      btn.textContent = '열기';
      btn.onclick = () => {
        $('site').value = item.site;
        $('date').value = item.date;
        persistLastSiteDate();
        loadSite(false);
        const card = $('active-form-card');
        if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setStatus(`${item.site} (${item.date}) 저장 기록을 불러왔습니다!`, 'ok');
      };

      // 삭제: 브라우저 확인창(confirm) 없이 4초 안에 두 번 누르는 2단계 확인
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'danger small';
      del.textContent = '삭제';
      let delTimer = null;
      del.onclick = () => {
        if (del.dataset.armed !== '1') {
          del.dataset.armed = '1';
          del.textContent = '한 번 더 누르면 삭제';
          setStatus(`${item.site} (${item.date}) 저장 기록을 삭제하려면 4초 안에 버튼을 한 번 더 눌러 주세요.`, 'warn');
          clearTimeout(delTimer);
          delTimer = setTimeout(() => {
            if (del.dataset.armed === '1') {
              delete del.dataset.armed;
              del.textContent = '삭제';
            }
          }, 4000);
          return;
        }
        clearTimeout(delTimer);
        deleteSavedRecord(item.site, item.date);
      };
      acts.append(btn, del);
      row.append(info, acts);
      list.append(row);
    });
  }

  function deleteSavedRecord(site, date) {
    for (let fk = 0; fk < FORM_COUNT; fk++) {
      try {
        localStorage.removeItem(`${STORAGE_PREFIX}:${site}:${date}:f${fk}`);
        localStorage.removeItem(`safety-v2:${site}:${date}:f${fk}`);
      } catch (e) { /* ignore */ }
    }
    const arr = loadIndex().filter(item => !(item.site === site && item.date === date));
    try { localStorage.setItem(INDEX_KEY, JSON.stringify(arr)); } catch (e) { /* ignore */ }
    const curSite = $('site') ? $('site').value.trim() : '';
    const curDate = $('date') ? $('date').value : '';
    if (curSite === site && curDate === date) {
      cache = {};
      render();
    }
    renderSavedList();
    updateOverallBadge();
    setStatus(`${site} (${date}) 저장 기록을 삭제했습니다.`, 'ok');
  }

  function countFilled(fk) {
    const r = getRec(fk);
    const names = FORMS[fk].slice(1);
    const filled = names.filter(n => String(r.values[n] || '').trim() !== '').length;
    return { filled, total: names.length };
  }

  // 서식별 자동 입력 / 남은 실측·미입력 통계
  function formStats(fk) {
    const rec = getRec(fk);
    const fields = FORMS[fk].slice(1);
    const filledFields = [];
    const missingAll = [];
    const missingMeasured = [];
    fields.forEach(name => {
      const filled = String(rec.values[name] || '').trim() !== '';
      if (filled) filledFields.push(name);
      else {
        missingAll.push(name);
        if (isMeasuredField(name)) missingMeasured.push(name);
      }
    });
    return { filled: filledFields.length, total: fields.length, filledFields, missingAll, missingMeasured };
  }

  function updateOverallBadge() {
    let doneForms = 0;
    for (let fk = 0; fk < FORM_COUNT; fk++) {
      const { filled } = countFilled(fk);
      if (filled > 0) doneForms++;
    }
    const badge = $('overall-badge');
    if (badge) badge.textContent = `작성 서식 ${doneForms} / ${FORM_COUNT}`;
    const sp = $('summary-panel');
    if (sp && !sp.hidden) renderSummaryPanel();
  }

  function saveFormRec(fk, silent) {
    const s = $('site').value.trim();
    const d = $('date').value;
    if (!s || !d) {
      if (!silent) setStatus('먼저 사업장명과 점검일을 입력하세요.', 'warn');
      return false;
    }
    const sk = recStorageKey(fk);
    try {
      localStorage.setItem(sk, JSON.stringify(getRec(fk)));
      saveIndexEntry(s, d);
      renderSavedList();
      updateOverallBadge();
      return true;
    } catch (e) {
      if (!silent) setStatus('저장 공간이 부족합니다. 사진 수를 줄이거나 JSON으로 내보내세요.', 'warn');
      return false;
    }
  }

  function saveCurrentForm(silent) {
    const fk = formKey(idx);
    const ok = saveFormRec(fk, true);
    if (!ok) {
      if (!silent) {
        const s = $('site').value.trim();
        const d = $('date').value;
        setStatus(s && d ? '저장 공간이 부족합니다. 사진 수를 줄이거나 JSON으로 내보내세요.' : '먼저 사업장명과 점검일을 입력하세요.', 'warn');
      }
      return false;
    }
    if (!silent) setStatus(`[${FORMS[idx][0]}] 저장했습니다.`, 'ok');
    return true;
  }

  function scheduleAutoSave() {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
      if ($('site').value.trim() && $('date').value) saveCurrentForm(true);
    }, 450);
  }

  function persistLastSiteDate() {
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify({ site: $('site').value.trim(), date: $('date').value }));
    } catch (e) { /* ignore */ }
  }

  function readSiteRecords(s, d) {
    const records = {};
    let found = 0;
    for (let fk = 0; fk < FORM_COUNT; fk++) {
      let raw = null;
      try {
        raw = localStorage.getItem(`${STORAGE_PREFIX}:${s}:${d}:f${fk}`);
        if (!raw) raw = localStorage.getItem(`safety-v2:${s}:${d}:f${fk}`); // V2 기록 호환
      } catch (e) { /* ignore */ }
      if (raw) {
        try {
          records[fk] = normalizeRec(JSON.parse(raw));
          found++;
        } catch (e) { /* ignore */ }
      }
    }
    return { records, found };
  }

  function hasAnyData(cacheObj) {
    return Object.keys(cacheObj || {}).some(fk => {
      const r = cacheObj[fk];
      if (!r) return false;
      if (r.note && String(r.note).trim()) return true;
      if (r.photos && r.photos.length) return true;
      const vals = r.values || {};
      return Object.keys(vals).some(k => String(vals[k] || '').trim() !== '');
    });
  }

  function loadSite(silent) {
    const s = $('site').value.trim();
    const d = $('date').value;
    if (!s || !d) {
      if (!silent) setStatus('사업장명과 점검일을 입력하세요.', 'warn');
      return;
    }
    const { records, found } = readSiteRecords(s, d);
    cache = records;
    render();
    if (!silent) {
      setStatus(found > 0
        ? `${s} (${d}) 기록 ${found}개 서식을 불러왔습니다.`
        : `${s} (${d}) 저장된 기록이 없습니다. 새로 입력할 수 있습니다.`, found > 0 ? 'ok' : '');
    }
  }

  // ---------------------------------------------------------------------------
  // 렌더링
  // ---------------------------------------------------------------------------
  function updateFormProgress() {
    const fk = formKey(idx);
    const st = countFilled(fk);
    const pct = st.total ? Math.round((st.filled / st.total) * 100) : 0;
    const pill = $('form-pill');
    if (pill) {
      pill.textContent = `${st.filled} / ${st.total}`;
      pill.classList.toggle('done', st.filled === st.total && st.total > 0);
    }
    if ($('form-pct')) $('form-pct').textContent = `${pct}% 입력`;
    if ($('form-bar')) $('form-bar').style.width = `${pct}%`;
    const rem = $('form-remaining');
    if (rem) {
      const fs = formStats(fk);
      rem.textContent = fs.missingMeasured.length
        ? `실측 미입력 ${fs.missingMeasured.length}개`
        : (fs.missingAll.length ? `일반 항목 미입력 ${fs.missingAll.length}개` : '실측 완료');
      rem.classList.toggle('warn-text', fs.missingMeasured.length > 0);
    }
  }

  function initSelectors() {
    const sel = $('form-select');
    const chips = $('chip-row');
    FORMS.forEach((f, n) => {
      const optionLabel = n < FORM_COUNT ? `별지 ${n + 1}호 · ${f[0]}` : f[0];
      sel.add(new Option(optionLabel, String(n)));
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.textContent = n < FORM_COUNT ? `${n + 1}호 ${f[0]}` : f[0].replace('안전공사 · ', '');
      chip.dataset.idx = String(n);
      chip.onclick = () => { idx = n; activeField = 0; render(); };
      chips.append(chip);
    });
  }

  function renderCalc(fk) {
    const area = $('calc-area');
    if (!area) return;
    area.replaceChildren();
    if (fk !== 6) return;
    const r = getRec(fk);
    const vals = FORMS[6].slice(1).map(n => parseFloat(r.values[n]));
    if (vals.every(v => Number.isFinite(v))) {
      const diff = Math.max(...vals) - Math.min(...vals);
      const box = document.createElement('div');
      let cls = 'calc-box';
      let verdict = '정상 범위 참고';
      if (diff >= 10) { cls += ' danger'; verdict = '온도차 10℃ 이상 · 정밀 점검 필요'; }
      else if (diff >= 5) { cls += ' warn'; verdict = '온도차 5℃ 이상 · 주의 관찰'; }
      box.className = cls;
      box.textContent = `3상 온도차: ${diff.toFixed(1)}℃ (${verdict})`;
      area.append(box);
    }
  }

  function render() {
    const fk = formKey(idx);
    const r = getRec(fk);
    const names = FORMS[idx].slice(1);

    if ($('form-select')) $('form-select').value = String(idx);
    if ($('heading')) $('heading').textContent = FORMS[idx][0];
    if ($('form-sub')) {
      $('form-sub').textContent = idx < FORM_COUNT
        ? `별지 ${idx + 1}호`
        : `안전공사 참고 (별지 ${fk + 1}호와 데이터 공유)`;
    }
    document.querySelectorAll('.chip').forEach(c => {
      c.classList.toggle('active', Number(c.dataset.idx) === idx);
    });

    updateFormProgress();

    const fieldsEl = $('fields');
    fieldsEl.replaceChildren();
    fieldFlashTimers.forEach(t => clearTimeout(t));
    fieldFlashTimers.clear();

    names.forEach((name, j) => {
      const wrap = document.createElement('div');
      const filled = String(r.values[name] || '').trim() !== '';
      wrap.className = 'field-item' + (filled ? ' is-filled' : '');
      wrap.dataset.index = String(j);
      wrap.dataset.field = name;

      const lb = document.createElement('label');
      lb.textContent = name;
      lb.htmlFor = 'field-' + j;
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.id = 'field-' + j;
      inp.value = r.values[name] || '';
      inp.placeholder = '미입력';
      inp.autocomplete = 'off';
      if (fieldType(name) === 'number' || fieldType(name) === 'ratio') inp.inputMode = 'decimal';
      inp.onfocus = () => { activeField = j; };
      inp.oninput = () => {
        r.values[name] = inp.value;
        r.review = '미검토';
        if ($('review')) $('review').value = r.review;
        wrap.classList.toggle('is-filled', inp.value.trim() !== '');
        updateFormProgress();
        renderCalc(fk);
        updateOverallBadge();
        scheduleAutoSave();
      };
      wrap.append(lb, inp);
      fieldsEl.append(wrap);
    });

    renderCalc(fk);
    if ($('note')) $('note').value = r.note || '';
    if ($('review')) $('review').value = r.review || '미검토';

    const photosEl = $('photos');
    photosEl.replaceChildren();
    (r.photos || []).forEach((src, pIdx) => {
      const card = document.createElement('div');
      card.className = 'photo-card';
      const im = document.createElement('img');
      im.src = src;
      im.alt = `첨부 사진 ${pIdx + 1}`;
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.title = '사진 삭제';
      del.setAttribute('aria-label', '사진 삭제');
      del.onclick = () => {
        r.photos.splice(pIdx, 1);
        saveCurrentForm(true);
        render();
        setStatus('사진을 삭제했습니다.');
      };
      card.append(im, del);
      photosEl.append(card);
    });

    updateOverallBadge();
  }

  function move(d) {
    const next = Math.max(0, Math.min(FORMS.length - 1, idx + d));
    idx = next;
    activeField = 0;
    render();
    return `[${FORMS[idx][0]}] 서식으로 이동했습니다.`;
  }

  // ---------------------------------------------------------------------------
  // 하이라이트 · 되돌리기 배너
  // ---------------------------------------------------------------------------
  function flashFields(fieldNames, cls, ms) {
    const klass = cls || 'just-filled';
    const hold = typeof ms === 'number' ? ms : 2000;
    fieldNames.forEach(name => {
      const item = Array.from(document.querySelectorAll('#fields .field-item')).find(el => el.dataset.field === name);
      if (!item) return;
      item.classList.remove('just-filled', 'just-undone', 'finish-target');
      // reflow로 애니메이션 재시작
      void item.offsetWidth;
      item.classList.add(klass);
      const key = item.dataset.index + ':' + klass;
      const oldTimer = fieldFlashTimers.get(key);
      if (oldTimer) clearTimeout(oldTimer);
      const timer = setTimeout(() => {
        item.classList.remove(klass);
        fieldFlashTimers.delete(key);
      }, hold);
      fieldFlashTimers.set(key, timer);
    });
  }

  function showUndoBanner(labelText, changedFields, opts) {
    const options = opts || {};
    const banner = $('undo-banner');
    const textEl = $('undo-text');
    if (!banner || !textEl) return;
    if ($('undo-title')) $('undo-title').textContent = options.title || '방금 입력됨';
    textEl.textContent = labelText;
    banner.hidden = false;
    banner.dataset.fields = JSON.stringify(changedFields || []);

    const jumps = $('undo-jumps');
    if (jumps) {
      jumps.replaceChildren();
      const list = options.jumps || [];
      jumps.hidden = list.length === 0;
      list.forEach(j => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'undo-jump';
        b.textContent = j.label;
        b.dataset.fk = String(j.fk);
        b.onclick = () => jumpToForm(j.fk);
        jumps.append(b);
      });
    }
    const fin = $('undo-finish');
    if (fin) {
      if (options.finishFk !== null && options.finishFk !== undefined) {
        fin.hidden = false;
        fin.dataset.fk = String(options.finishFk);
        fin.onclick = () => openFinish(options.finishFk);
      } else {
        fin.hidden = true;
        delete fin.dataset.fk;
        fin.onclick = null;
      }
    }
    clearTimeout(undoBannerTimer);
    // 25초 뒤 배너만 숨김(되돌리기 스택은 유지, 음성 "되돌리기"로 가능)
    undoBannerTimer = setTimeout(() => { hideUndoBanner(); }, 25000);
  }

  function hideUndoBanner() {
    const banner = $('undo-banner');
    if (banner) banner.hidden = true;
    clearTimeout(undoBannerTimer);
  }

  function jumpToForm(fk) {
    if (!(fk >= 0 && fk < FORM_COUNT)) return;
    idx = fk;
    activeField = 0;
    render();
    const card = $('active-form-card');
    if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setStatus(`[${formDisplayName(fk)}] 서식으로 이동했습니다.`, 'ok');
  }

  // 실측 마무리: 해당 서식으로 이동해 첫 빈 실측 칸(없으면 첫 빈 칸)으로 스크롤 + 포커스 + 하이라이트
  function openFinish(fk) {
    if (!(fk >= 0 && fk < FORM_COUNT)) return null;
    const fs = formStats(fk);
    const names = FORMS[fk].slice(1);
    const targetField = fs.missingMeasured[0] || fs.missingAll[0] || null;
    idx = fk;
    activeField = targetField ? Math.max(0, names.indexOf(targetField)) : 0;
    render();
    const card = $('active-form-card');
    if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!targetField) {
      setStatus(`[${formDisplayName(fk)}] 비어 있는 칸이 없습니다. 모든 항목이 입력되었습니다.`, 'ok');
      return null;
    }
    const items = document.querySelectorAll('#fields .field-item');
    const item = Array.from(items).find(el => el.dataset.field === targetField);
    if (item) {
      if (typeof item.scrollIntoView === 'function') item.scrollIntoView({ behavior: 'smooth', block: 'center' });
      flashFields([targetField], 'finish-target', 3200);
    }
    const inputs = $('fields').querySelectorAll('input');
    const input = inputs[activeField];
    if (input && typeof input.focus === 'function') {
      try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
    }
    const kind = fs.missingMeasured.length ? '실측 칸' : '빈 칸';
    setStatus(`[${formDisplayName(fk)}] 실측 마무리 — 첫 ${kind} "${baseFieldName(targetField)}"을(를) 입력하세요. 남은 실측 ${fs.missingMeasured.length}개`, 'ok');
    return targetField;
  }

  function renderSummaryPanel() {
    const list = $('summary-list');
    if (!list) return;
    list.replaceChildren();
    const all = [];
    for (let fk = 0; fk < FORM_COUNT; fk++) all.push({ fk, st: formStats(fk) });
    const started = all.filter(x => x.st.filled > 0).length;
    const needFinish = all.filter(x => x.st.filled > 0 && x.st.missingMeasured.length > 0).length;
    // 자동 입력이 있는 서식 먼저, 나머지는 별지 순서
    const ordered = all.filter(x => x.st.filled > 0).concat(all.filter(x => x.st.filled === 0));
    ordered.forEach(({ fk, st }) => {
      const row = document.createElement('div');
      row.className = 'summary-row' + (st.filled > 0 ? ' is-started' : '');
      row.dataset.fk = String(fk);

      const info = document.createElement('div');
      info.className = 'summary-info';
      const title = document.createElement('strong');
      title.textContent = formDisplayName(fk);
      const badges = document.createElement('div');
      badges.className = 'summary-badges';

      const bAuto = document.createElement('span');
      bAuto.className = 'pill' + (st.filled > 0 ? ' done' : '');
      bAuto.textContent = `자동 입력됨 ${st.filled}/${st.total}`;
      badges.append(bAuto);

      const bRem = document.createElement('span');
      bRem.className = 'pill' + (st.missingMeasured.length ? ' warn' : ' done');
      bRem.textContent = `남은 실측·미입력 ${st.missingMeasured.length}개`;
      badges.append(bRem);
      if (!st.missingMeasured.length && st.missingAll.length) {
        const bSpec = document.createElement('span');
        bSpec.className = 'pill';
        bSpec.textContent = `일반 항목 미입력 ${st.missingAll.length}개`;
        badges.append(bSpec);
      }
      if (!st.missingAll.length) {
        const bDone = document.createElement('span');
        bDone.className = 'pill done';
        bDone.textContent = '전 항목 입력 완료';
        badges.append(bDone);
      }
      info.append(title, badges);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'alt small summary-finish';
      btn.textContent = '실측 마무리 열기';
      btn.onclick = () => openFinish(fk);

      row.append(info, btn);
      list.append(row);
    });
    if ($('summary-panel-pill')) $('summary-panel-pill').textContent = `${started} / ${FORM_COUNT}`;
    if ($('summary-lead')) {
      $('summary-lead').textContent = `작성 시작 ${started}/${FORM_COUNT}개 서식 · 실측 마무리가 필요한 서식 ${needFinish}개. '실측 마무리 열기'를 누르면 그 서식의 첫 빈 실측 칸으로 이동합니다.`;
    }
  }

  function openSummaryPanel() {
    const panel = $('summary-panel');
    if (!panel) return;
    panel.hidden = false;
    renderSummaryPanel();
    if (typeof panel.scrollIntoView === 'function') panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function undoLast() {
    const snap = undoStack.pop();
    if (!snap) {
      setStatus('되돌릴 입력이 없습니다.', 'warn');
      return '되돌릴 입력이 없습니다.';
    }
    const forms = Array.isArray(snap.forms) ? snap.forms : [{
      fk: snap.fk,
      values: snap.values,
      review: snap.review,
      note: snap.note,
      photosLen: snap.photosLen,
      changedFields: snap.changedFields || []
    }];
    idx = snap.idx;
    const allChanged = [];
    forms.forEach(f => {
      const rec = getRec(f.fk);
      rec.values = Object.assign({}, f.values);
      rec.note = f.note || '';
      rec.review = f.review || '미검토';
      if (Array.isArray(rec.photos) && rec.photos.length > f.photosLen) {
        rec.photos = rec.photos.slice(0, f.photosLen);
      }
      saveFormRec(f.fk, true);
      (f.changedFields || []).forEach(n => { if (!allChanged.includes(n)) allChanged.push(n); });
    });
    render();
    const curSnap = forms.find(f => f.fk === formKey(idx));
    if (curSnap) flashFields(curSnap.changedFields, 'just-undone');
    if (isPreviewOpen()) renderPreview();
    hideUndoBanner();
    const msg = `되돌렸습니다: ${allChanged.map(baseFieldName).join(', ')}`;
    setStatus(msg, 'ok');
    return msg;
  }

  // ---------------------------------------------------------------------------
  // 다중 항목 즉시 적용 (confirm 없음) — 전 서식 자동 라우팅 + 통합 되돌리기
  // ---------------------------------------------------------------------------
  function applyUpdates(updates, opts) {
    return applyRouted([{ fk: formKey(idx), updates }], opts).applied;
  }

  function applyRouted(routes, opts) {
    const options = opts || {};
    const prevIdx = idx;
    const cleanRoutes = [];
    for (const route of (routes || [])) {
      const fk = route && route.fk;
      if (!(Number.isInteger(fk) && fk >= 0 && fk < FORM_COUNT)) continue;
      const validFields = new Set(FORMS[fk].slice(1));
      const updates = [];
      for (const u of (route.updates || [])) {
        if (!u || !validFields.has(u.field)) continue;
        const val = String(u.value === null || u.value === undefined ? '' : u.value).trim();
        if (!val) continue;
        updates.push({ field: u.field, value: val });
      }
      if (updates.length) cleanRoutes.push({ fk, updates });
    }
    if (!cleanRoutes.length) return { applied: [], routes: [], moved: false };

    const snapForms = [];
    const appliedAll = [];
    for (const route of cleanRoutes) {
      const fk = route.fk;
      const rec = getRec(fk);
      const snapshot = {
        fk,
        values: Object.assign({}, rec.values),
        review: rec.review,
        note: rec.note || '',
        photosLen: (rec.photos || []).length,
        changedFields: []
      };
      for (const u of route.updates) {
        rec.values[u.field] = u.value;
        rec.review = '미검토';
        if (!snapshot.changedFields.includes(u.field)) snapshot.changedFields.push(u.field);
        appliedAll.push({ fk, field: u.field, value: u.value, prev: snapshot.values[u.field] || '' });
      }
      snapForms.push(snapshot);
    }

    undoStack.push({
      idx: prevIdx,
      forms: snapForms,
      changedFields: snapForms.reduce((acc, f) => acc.concat(f.changedFields), [])
    });
    if (undoStack.length > 10) undoStack.shift();

    let allSaved = true;
    for (const f of snapForms) {
      if (!saveFormRec(f.fk, true)) allSaved = false;
    }

    const single = snapForms.length === 1;
    const moved = single && formKey(prevIdx) !== snapForms[0].fk;
    if (moved) {
      idx = snapForms[0].fk;
      activeField = 0;
    }
    render();
    // 통짜 미리보기가 열려 있으면 표를 다시 그리고, 자동 입력된 칸으로 스크롤 + 초록 하이라이트
    if (isPreviewOpen()) {
      renderPreview();
      highlightPreviewFields(appliedAll, 'just-auto');
    }
    const curFk = formKey(idx);
    const curSnap = snapForms.find(f => f.fk === curFk);
    if (curSnap) flashFields(curSnap.changedFields, 'just-filled', 2200);

    const label = options.label || '입력';
    const shortLine = appliedAll.map(a => `${baseFieldName(a.field)} ${a.value}`).join(' · ');
    let bannerText;
    let finishFk = null;
    const jumps = [];
    if (single) {
      const fk = snapForms[0].fk;
      const fs = formStats(fk);
      bannerText = `${label} · ${formDisplayName(fk)}에 ${snapForms[0].changedFields.length}개 자동 입력됨`;
      if (fs.missingMeasured.length) {
        bannerText += ` · 남은 실측/미입력 ${fs.missingMeasured.length}개`;
        finishFk = fk;
      }
      bannerText += ` · ${shortLine}`;
    } else {
      const primaryFk = snapForms.some(f => f.fk === curFk) ? curFk : snapForms[0].fk;
      const parts = snapForms.map(f => `별지 ${f.fk + 1}호 ${f.changedFields.length}개`).join(' · ');
      const fs = formStats(primaryFk);
      bannerText = `${label} · ${parts} 자동 입력됨`;
      if (fs.missingMeasured.length) {
        bannerText += ` · 남은 실측/미입력 ${fs.missingMeasured.length}개`;
        finishFk = primaryFk;
      }
      snapForms.forEach(f => jumps.push({ fk: f.fk, label: `별지 ${f.fk + 1}호 보기` }));
    }
    showUndoBanner(bannerText, snapForms.reduce((acc, f) => acc.concat(f.changedFields), []), {
      title: label,
      jumps,
      finishFk
    });

    let msg;
    if (single) {
      const fullLine = appliedAll.map(a => `${a.field} = ${a.value}`).join(' · ');
      msg = moved
        ? `${label}: ${formDisplayName(snapForms[0].fk)}(으)로 자동 이동 — ${fullLine}`
        : `${label}: ${fullLine}`;
    } else {
      msg = `${label}: ` + snapForms.map(f => `[별지 ${f.fk + 1}호 ${FORMS[f.fk][0]}] ` + f.changedFields.map(fd => `${fd} = ${getRec(f.fk).values[fd]}`).join(', ')).join(' / ');
    }
    if (!allSaved) msg += ' (사업장명을 입력하면 기기에 자동 저장됩니다)';
    setStatus(msg, 'ok');

    return {
      applied: appliedAll,
      routes: snapForms.map(f => ({ fk: f.fk, count: f.changedFields.length, fields: f.changedFields })),
      moved
    };
  }

  // ---------------------------------------------------------------------------
  // 명령 실행 · 문장 처리
  // ---------------------------------------------------------------------------
  function showSummaryCurrent() {
    const fk = formKey(idx);
    const r = getRec(fk);
    const missing = FORMS[idx].slice(1).filter(n => !String(r.values[n] || '').trim());
    if (!missing.length) {
      setStatus(`[${FORMS[idx][0]}] 모든 입력칸이 채워졌습니다. 적합 판정은 별도입니다.`, 'ok');
    } else {
      setStatus(`[${FORMS[idx][0]}] 미입력 (${missing.length}건):\n${missing.join(', ')}`, 'warn');
    }
  }

  function showSummaryAll() {
    const lines = [];
    let started = 0;
    for (let fk = 0; fk < FORM_COUNT; fk++) {
      const { filled, total } = countFilled(fk);
      if (filled > 0) started++;
      lines.push(`별지 ${fk + 1}호 ${FORMS[fk][0]}: ${filled}/${total}`);
    }
    setStatus(`전체 작성 현황 (시작 ${started}/${FORM_COUNT}개 서식)\n` + lines.join('\n'));
    openSummaryPanel();
  }

  function executeCommand(cmd, source) {
    if (!cmd) return '';
    switch (cmd.type) {
      case 'move': {
        idx = cmd.index;
        activeField = 0;
        render();
        const msg = `별지 ${cmd.formNumber}호 · ${FORMS[idx][0]}(으)로 이동했습니다.`;
        setStatus(msg, 'ok');
        if (isPreviewOpen()) renderPreview();
        scrollPreviewToForm(formKey(cmd.index));
        return msg;
      }
      case 'next_form': {
        const msg = move(1);
        setStatus(msg, 'ok');
        return msg;
      }
      case 'prev_form': {
        const msg = move(-1);
        setStatus(msg, 'ok');
        return msg;
      }
      case 'summary_current':
        showSummaryCurrent();
        return '';
      case 'summary_all':
        showSummaryAll();
        return '';
      case 'next_field': {
        const count = FORMS[idx].length - 1;
        activeField = (activeField + 1) % count;
        const inputs = $('fields').querySelectorAll('input');
        if (inputs[activeField]) inputs[activeField].focus();
        const msg = `선택 항목: ${FORMS[idx][activeField + 1]}`;
        setStatus(msg);
        return msg;
      }
      case 'save': {
        saveCurrentForm(false);
        return '저장했습니다.';
      }
      case 'camera': {
        if (source === 'voice' || source === 'ocr') {
          if (source === 'voice') setStatus('“스캔” 명령을 들었습니다 — 화면의 📷 현장 스캔 버튼을 눌러 카메라를 열어 주세요.', 'warn');
          return '';
        }
        setStatus('카메라를 여는 중… 촬영하면 사진 첨부 후 OCR을 시도합니다.');
        if ($('camera-input')) $('camera-input').click();
        return '';
      }
      case 'gallery': {
        if (source === 'voice' || source === 'ocr') {
          if (source === 'voice') setStatus('화면의 🖼 앨범에서 선택 버튼을 눌러 사진을 골라 주세요.', 'warn');
          return '';
        }
        setStatus('앨범에서 사진을 선택하세요.');
        if ($('gallery-input')) $('gallery-input').click();
        return '';
      }
      case 'undo': {
        return undoLast();
      }
      default:
        return '';
    }
  }

  function handleUtterance(raw, source) {
    const text = String(raw === null || raw === undefined ? '' : raw).trim();
    const out = { applied: [], commands: [], summaryText: '', routes: [] };
    if (!text) return out;

    const parsed = parseCommands(text);
    out.commands = parsed.commands;
    for (const cmd of parsed.commands) executeCommand(cmd, source);

    const remainder = parsed.remainder;
    if (remainder) {
      // 현재 서식에 갇히지 않고 전 서식(별지 1~15호)을 탐색해 알맞은 서식(들)에 자동 입력
      const currentFk = formKey(idx);
      const valuesByForm = {};
      for (let fk = 0; fk < FORM_COUNT; fk++) valuesByForm[fk] = getRec(fk).values;
      // AI 사진 읽기(ocr)는 항목명이 없는 원문을 현재 선택 칸에 억지로 넣지 않는다(오인식 방지)
      const routedOpts = { currentFk, valuesByForm };
      if (source !== 'ocr') routedOpts.activeField = activeField;
      const routes = parseRoutedValues(remainder, routedOpts);
      if (routes.length) {
        const label = source === 'voice' ? '음성 입력' : source === 'ocr' ? 'AI 사진 읽기' : '문장 입력';
        const res = applyRouted(routes, { label, source });
        out.applied = res.applied;
        out.routes = res.routes;
        out.summaryText = res.applied.map(a => `${baseFieldName(a.field)} ${a.value}`).join(' · ');
      } else if (!parsed.commands.length) {
        setStatus(`"${remainder}"에서 항목을 찾지 못했습니다. 항목 이름과 값을 함께 말해 보세요. 예: "절연저항 120 접지저항 5.2 누설전류 0.4", "태양광 인버터 형식 SMA 정격용량 50"`, 'warn');
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // 음성 인식 (Web Speech API · 연속 듣기)
  // ---------------------------------------------------------------------------
  function updateVoiceUI() {
    const btn = $('btn-voice');
    const live = $('live-transcript');
    if (btn) {
      btn.classList.toggle('listening', isListening || wantListening);
      btn.textContent = (isListening || wantListening) ? '⏹ 음성 입력 중지' : '🎙 음성으로 입력';
      btn.setAttribute('aria-pressed', (isListening || wantListening) ? 'true' : 'false');
    }
    // 미리보기 상단 음성 버튼도 같은 상태로
    const pvBtn = $('preview-voice');
    if (pvBtn) {
      pvBtn.classList.toggle('listening', isListening || wantListening);
      pvBtn.textContent = (isListening || wantListening) ? '⏹ 중지' : '🎙 음성';
      pvBtn.setAttribute('aria-pressed', (isListening || wantListening) ? 'true' : 'false');
    }
    if (isPreviewOpen() && (isListening || wantListening) && $('preview-status')) {
      const pvStatus = $('preview-status');
      pvStatus.textContent = interimText ? '듣는 중… ' + interimText : '🎙 듣는 중… 말씀하세요.';
      pvStatus.className = 'preview-status';
      pvStatus.hidden = false;
    }
    if (live) {
      if (isListening || wantListening) {
        live.hidden = false;
        live.textContent = interimText ? '듣는 중… ' + interimText : '🎙 듣는 중… 말씀하세요.';
        live.classList.add('active');
      } else {
        live.classList.remove('active');
        live.hidden = true;
      }
    }
  }

  function setupRecognition() {
    const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognitionCtor) return false;
    try {
      recognition = new SpeechRecognitionCtor();
      recognition.lang = 'ko-KR';
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        isListening = true;
        interimText = '';
        updateVoiceUI();
      };

      recognition.onresult = event => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const transcript = result[0] && result[0].transcript ? result[0].transcript.trim() : '';
          if (!transcript) continue;
          if (result.isFinal) {
            interimText = '';
            processVoiceFinal(transcript);
          } else {
            interim += transcript + ' ';
          }
        }
        if (interim) {
          interimText = interim.trim();
          updateVoiceUI();
        }
      };

      recognition.onerror = event => {
        if (event.error === 'no-speech' || event.error === 'aborted') return;
        voiceErrorFlag = true;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          wantListening = false;
          isListening = false;
          updateVoiceUI();
          setStatus('마이크 권한이 필요합니다. 브라우저 주소창의 사이트 설정에서 마이크를 허용해 주세요. (또는 입력칸에서 삼성 키보드 마이크를 사용하세요.)', 'warn');
          return;
        }
        if (event.error === 'network') {
          setStatus('음성 인식 서버에 연결하지 못했습니다. 잠시 후 다시 시도하거나 키보드 마이크를 이용해 주세요.', 'warn');
        } else {
          setStatus('음성 인식 오류: ' + event.error + ' — 입력칸에서 삼성 키보드 마이크를 이용할 수도 있습니다.', 'warn');
        }
      };

      recognition.onend = () => {
        isListening = false;
        updateVoiceUI();
        if (wantListening) {
          // 브라우저가 침묵 후 인식을 스스로 종료하면 다시 시작
          clearTimeout(restartTimer);
          restartTimer = setTimeout(() => {
            if (!wantListening) return;
            try { recognition.start(); } catch (e) { /* already started */ }
          }, 250);
        } else {
          finalizeVoiceSession();
        }
      };
      return true;
    } catch (e) {
      recognition = null;
      return false;
    }
  }

  function processVoiceFinal(transcript) {
    const res = handleUtterance(transcript, 'voice');
    if (res.summaryText) {
      sessionSummary.push(res.summaryText);
    } else if (res.applied.length) {
      sessionSummary.push(res.applied.map(a => `${baseFieldName(a.field)} ${a.value}`).join(' · '));
    }
  }

  function finalizeVoiceSession() {
    if (!sessionSummary.length) {
      if (!voiceErrorFlag) setStatus('음성 인식을 멈췄습니다. 인식된 항목이 없습니다.');
      voiceErrorFlag = false;
      return;
    }
    // 중복 제거(같은 요약이 이어서 반복된 경우)
    const compact = sessionSummary.filter((item, i, arr) => i === 0 || item !== arr[i - 1]);
    setStatus(`음성 인식 종료 — 방금 입력: ${compact.join(' · ')}`, 'ok');
    sessionSummary = [];
    voiceErrorFlag = false;
  }

  function toggleVoice() {
    if (!recognition) {
      const ok = setupRecognition();
      if (!ok) {
        setStatus('이 브라우저는 직접 음성인식을 지원하지 않습니다. 아래 문장 입력칸을 탭한 뒤 삼성 키보드의 마이크 버튼을 눌러 말씀하세요.', 'warn');
        const target = (isPreviewOpen() && $('preview-spoken')) ? $('preview-spoken') : $('spoken');
        if (target) target.focus();
        return;
      }
    }
    if (wantListening) {
      wantListening = false;
      try { recognition.stop(); } catch (e) { /* ignore */ }
      setStatus('음성 인식을 멈추는 중…');
      updateVoiceUI();
      return;
    }
    wantListening = true;
    sessionSummary = [];
    interimText = '';
    voiceErrorFlag = false;
    try {
      recognition.start();
    } catch (e) {
      // 이미 시작된 경우
      if (String(e && e.message || '').includes('already')) {
        isListening = true;
      } else {
        wantListening = false;
        setStatus('마이크를 시작할 수 없습니다. 브라우저 마이크 권한을 확인하거나 키보드 마이크를 사용해 주세요.', 'warn');
        updateVoiceUI();
        return;
      }
    }
    updateVoiceUI();
    setStatus('🎙 듣는 중… (한 번에 여러 항목을 말해도 됩니다. 예: "절연저항 120 접지저항 5.2 누설전류 0.4")');
  }

  // ---------------------------------------------------------------------------
  // 사진 압축 · OCR
  // ---------------------------------------------------------------------------
  function compressImage(file, maxSide, quality) {
    const limitSide = maxSide || 900;
    const q = quality || 0.72;
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
      reader.onload = () => {
        const im = new Image();
        im.onerror = () => reject(new Error('이미지를 열지 못했습니다.'));
        im.onload = () => {
          const scale = Math.min(1, limitSide / Math.max(im.width, im.height));
          const w = Math.max(1, Math.round(im.width * scale));
          const h = Math.max(1, Math.round(im.height * scale));
          const cv = document.createElement('canvas');
          cv.width = w;
          cv.height = h;
          const ctx = cv.getContext('2d');
          ctx.drawImage(im, 0, 0, w, h);
          resolve(cv.toDataURL('image/jpeg', q));
        };
        im.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function setOcrStatus(text, tone) {
    const el = $('ocr-status');
    if (!el) return;
    el.textContent = text;
    el.className = 'status-box' + (tone ? ' ' + tone : '');
  }

  function showOcrPreview(dataUrl) {
    const img = $('ocr-preview');
    const wrap = $('ocr-preview-wrap');
    if (!img || !wrap) return;
    if (dataUrl) {
      img.src = dataUrl;
      wrap.hidden = false;
    } else {
      img.removeAttribute('src');
      wrap.hidden = true;
    }
  }

  function showOcrRaw(rawText) {
    const pre = $('ocr-raw');
    const wrap = $('ocr-raw-wrap');
    if (!pre || !wrap) return;
    if (rawText) {
      pre.textContent = rawText;
      wrap.hidden = false;
    } else {
      pre.textContent = '';
      wrap.hidden = true;
    }
  }

  async function handleImageFile(file) {
    if (!file) return;
    if (file.type && !file.type.startsWith('image/')) {
      setOcrStatus('이미지 파일만 사용할 수 있습니다.', 'warn');
      return;
    }
    setOcrStatus('사진을 처리하는 중…');
    try {
      // 썸네일 첨부용(900px, 0.72 — 기존 유지)과 AI 읽기용(1280px, 0.85 — 글씨 선명하게) 별도 준비
      const compressed = await Promise.all([
        compressImage(file, 900, 0.72),
        compressImage(file, 1280, 0.85)
      ]);
      const dataUrl = compressed[0];
      const ocrDataUrl = compressed[1];
      showOcrPreview(dataUrl);
      showOcrRaw('');
      const rec = getRec(formKey(idx));
      rec.photos = rec.photos || [];
      rec.photos.push(dataUrl);
      saveCurrentForm(true);
      render();
      if (isPreviewOpen()) renderPreview();
      if (IS_STATIC_HOST) {
        if (!getAiKey()) {
          const msg = '사진을 첨부했습니다. 글자를 자동 입력하려면 [⚙ AI 사진 설정]에 무료 Gemini 키를 넣어 주세요.';
          setStatus(msg, 'warn');
          setOcrStatus(msg, 'warn');
          return;
        }
        await runGeminiOcr(ocrDataUrl);
        return;
      }
      setStatus('사진을 900px 이하로 압축해 현재 서식에 첨부했습니다. 서버 OCR로 수치를 읽는 중…');
      setOcrStatus('서버 OCR 분석 중…');
      await runServerOcr(dataUrl);
    } catch (err) {
      setOcrStatus('사진 처리에 실패했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'), 'warn');
      setStatus('사진 처리에 실패했습니다. 다른 사진으로 다시 시도해 주세요.', 'warn');
    }
  }

  async function runServerOcr(dataUrl) {
    if (IS_STATIC_HOST) {
      setOcrStatus('웹 앱 모드에서는 사진 첨부만 지원합니다(서버 OCR 없음). 수치는 음성·문장 입력으로 넣고, 자동 매핑은 🧪 데모 OCR 테스트로 체험해 보세요.');
      setStatus('사진은 현재 서식에 첨부했습니다. 서버 OCR은 연결되어 있지 않습니다.');
      return;
    }
    const notConfiguredMsg = '서버 OCR 미연결 — 배포 후 API 키 연결 시 자동 입력 작동';
    if (location.protocol === 'file:') {
      setOcrStatus(notConfiguredMsg + ' (지금은 사진 첨부 + 데모 OCR 테스트로 흐름을 체험할 수 있습니다)', 'warn');
      setStatus(notConfiguredMsg + '. 사진은 현재 서식에 첨부했습니다.', 'warn');
      return;
    }
    const fields = FORMS[idx].slice(1);
    const formTitle = FORMS[idx][0];
    let res = null;
    let data = null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30000);
      res = await fetch('/api/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: dataUrl, formTitle, fields }),
        signal: ctrl.signal
      });
      clearTimeout(timer);
      const rawBody = await res.text();
      try { data = JSON.parse(rawBody); } catch (e) { data = null; }
    } catch (err) {
      setOcrStatus(notConfiguredMsg + ' (지금은 사진 첨부 + 데모 OCR 테스트로 흐름을 체험할 수 있습니다)', 'warn');
      setStatus(notConfiguredMsg + '. 사진은 현재 서식에 첨부했습니다.', 'warn');
      return;
    }

    if (data && data.ok) {
      applyOcrResult(data, '서버 OCR');
      return;
    }
    if (data && data.code === 'ocr_not_configured') {
      setOcrStatus(notConfiguredMsg + ' — 서버에 Gemini API 키가 아직 설정되지 않았습니다.', 'warn');
      setStatus(notConfiguredMsg + '. 사진은 현재 서식에 첨부했습니다.', 'warn');
      return;
    }
    const msg = (data && data.message) ? data.message : (res ? `HTTP ${res.status}` : '알 수 없는 오류');
    setOcrStatus('OCR 실패: ' + msg, 'warn');
    setStatus('OCR 실패: ' + msg, 'warn');
  }

  function applyOcrResult(data, label) {
    const tag = label || 'OCR';
    const rawText = data && typeof data.raw_text === 'string' ? data.raw_text : '';
    showOcrRaw(rawText);

    const currentFk = formKey(idx);
    const valuesByForm = {};
    for (let fk = 0; fk < FORM_COUNT; fk++) valuesByForm[fk] = getRec(fk).values;
    const updatesByFk = new Map();
    const seenByFk = new Map();
    const addUpdate = (fk, u) => {
      if (!seenByFk.has(fk)) seenByFk.set(fk, new Set());
      const seen = seenByFk.get(fk);
      if (seen.has(u.field)) return;
      seen.add(u.field);
      if (!updatesByFk.has(fk)) updatesByFk.set(fk, []);
      updatesByFk.get(fk).push(u);
    };

    // 1) 서버 OCR이 서식 항목명으로 바로 준 값 (현재 서식 기준)
    const valuesObj = data && data.values && typeof data.values === 'object' ? data.values : {};
    FORMS[idx].slice(1).forEach(field => {
      if (!Object.prototype.hasOwnProperty.call(valuesObj, field)) return;
      const v = valuesObj[field];
      if (v === null || v === undefined) return;
      let s = String(v).trim();
      if (!s) return;
      // 서버가 단위를 붙여 보내도 숫자 항목은 숫자만 남김 (예: "120 MΩ" → "120")
      const type = fieldType(field);
      if (type === 'number' || type === 'ratio') {
        const normalized = type === 'ratio' ? extractRatioValue(s) : extractNumberValue(s);
        if (normalized !== null && normalized !== undefined && String(normalized).trim() !== '') s = String(normalized).trim();
      }
      addUpdate(currentFk, { field, value: s, source: 'vision' });
    });

    // 2) OCR 원문(raw_text)은 전 서식 자동 라우팅으로 보완 (서식 선택 없이도 알맞은 서식에 입력)
    if (rawText) {
      const routed = parseRoutedValues(rawText, { currentFk, valuesByForm });
      routed.forEach(r => r.updates.forEach(u => addUpdate(r.fk, u)));
    }

    const routes = [];
    Array.from(updatesByFk.keys()).sort((a, b) => a - b).forEach(fk => {
      const ups = updatesByFk.get(fk);
      if (ups.length) routes.push({ fk, updates: ups });
    });

    if (!routes.length) {
      const msg = rawText
        ? '사진에서 서식 항목을 찾지 못했습니다. 직접 입력하거나 다시 촬영해 주세요.'
        : '사진에서 수치를 읽지 못했습니다. 직접 입력하거나 다시 촬영해 주세요.';
      setOcrStatus(msg, 'warn');
      setStatus('OCR 결과에서 입력할 항목을 찾지 못했습니다.', 'warn');
      return false;
    }

    const res = applyRouted(routes, { label: tag === '데모 OCR' ? '데모 OCR' : 'OCR 스캔', source: 'ocr' });
    if (!res.applied.length) {
      setOcrStatus('OCR 결과가 현재 서식 항목과 맞지 않습니다.', 'warn');
      return false;
    }
    setOcrStatus(`${tag} 성공 — ${res.applied.length}개 항목 자동 입력: ${res.applied.map(a => `${baseFieldName(a.field)} ${a.value}`).join(', ')}`, 'ok');
    return true;
  }

  function runDemoOcr() {
    const demoText = buildDemoOcrText(idx);
    setOcrStatus('데모 OCR 실행 — 샘플 텍스트를 전 서식 자동 라우팅으로 매핑합니다.');
    showOcrPreview('');
    showOcrRaw(demoText);
    if (!applyOcrResult({ ok: true, raw_text: demoText, values: {} }, '데모 OCR')) {
      setOcrStatus('데모 매핑에 실패했습니다.', 'warn');
    }
  }

  async function checkOcrServer() {
    const badge = $('ocr-server-badge');
    if (!badge) return;
    if (IS_STATIC_HOST) {
      updateAiStatusUI();
      return;
    }
    badge.textContent = '서버 OCR 확인 중…';
    badge.className = 'pill';
    if (location.protocol === 'file:') {
      badge.textContent = '서버 OCR: 미연결';
      return;
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const res = await fetch('/api/health', { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data && data.ok && data.ocrConfigured) {
        badge.textContent = '서버 OCR: 연결됨';
        badge.className = 'pill done';
      } else if (data && data.ok) {
        badge.textContent = '서버 OCR: 키 미설정';
        badge.className = 'pill warn';
      } else {
        throw new Error('bad response');
      }
    } catch (e) {
      badge.textContent = '서버 OCR: 미연결';
      badge.className = 'pill';
    }
  }

  // ---------------------------------------------------------------------------
  // 무료 Gemini 실사진 AI 읽기 — 브라우저에서 직접 호출, 키는 이 기기 localStorage에만
  // (절대 코드·저장소·커밋에 넣지 않음. 공개 저장소로도, 외부 서버로도 전달하지 않음)
  // ---------------------------------------------------------------------------
  const AI_KEY_STORAGE = STORAGE_PREFIX + ':gemini-api-key';
  const AI_MODEL_STORAGE = STORAGE_PREFIX + ':gemini-model';
  const AI_DEFAULT_MODEL = 'gemini-2.5-flash';
  const AI_MODEL_OPTIONS = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  const AI_OCR_PROMPT = [
    '전기안전관리 현장 사진(명판, 태양광 모듈/인버터 라벨, 변압기, 차단기, 계측기 화면, 점검표)입니다.',
    '사진에서 실제로 보이는 텍스트와 수치만 추출하세요. 보이지 않거나 반사광으로 흐린 값은 절대 추측하지 마세요.',
    '다음 형식으로만 응답하세요: 1줄에 `항목명 값` (예: `인버터 형식 SMA`, `정격용량 50`, `입력전압범위 1000`, `출력전압 380`, `절연저항 120`, `접지저항 5.2`, `누설전류 0.4`, `R상 45`, `S상 47`, `T상 46`, `1차 전압 22900`, `2차 전압 380`, `용량 500`, `제조사 ...`, `제조번호 ...`, `유온 65`, `탭 3`, `모듈 용량 ...`).',
    '읽은 글자가 전혀 없으면 NO_TEXT만 답하세요.',
    '설명이나 마크다운 없이 그 줄들만 답하세요.'
  ].join('\n');

  function getAiKey() {
    try { return String(localStorage.getItem(AI_KEY_STORAGE) || '').trim(); } catch (e) { return ''; }
  }
  function saveAiKey(key) {
    try { localStorage.setItem(AI_KEY_STORAGE, key); return true; } catch (e) { return false; }
  }
  function removeAiKey() {
    try { localStorage.removeItem(AI_KEY_STORAGE); } catch (e) { /* ignore */ }
  }
  function getAiModel() {
    try {
      const m = String(localStorage.getItem(AI_MODEL_STORAGE) || '').trim();
      return AI_MODEL_OPTIONS.indexOf(m) >= 0 ? m : AI_DEFAULT_MODEL;
    } catch (e) { return AI_DEFAULT_MODEL; }
  }
  function saveAiModel(model) {
    try { localStorage.setItem(AI_MODEL_STORAGE, model); } catch (e) { /* ignore */ }
  }
  function isAiConfigured() { return !!getAiKey(); }

  // 헤더 배지 · 모드 스트립 · OCR 카드 배지를 키 유무에 맞게 정직하게 갱신
  function updateAiStatusUI() {
    const on = isAiConfigured();
    const badge = $('ai-status-badge');
    if (badge) {
      badge.textContent = on ? 'AI 사진 켜짐' : 'AI 사진 꺼짐';
      badge.classList.toggle('on', on);
    }
    const strip = $('mode-strip');
    if (strip) {
      strip.textContent = on
        ? '🌐 웹 앱 모드 · AI 사진 읽기 켜짐 — 사진을 찍거나 올리면 Gemini가 명판·계측기 글자를 읽어 알맞은 서식에 자동 입력합니다. 키는 이 기기(브라우저)에만 저장됩니다.'
        : '🌐 웹 앱 모드 · 실사진 AI 꺼짐 (⚙ AI 사진 설정) — 무료 Gemini 키를 넣으면 사진 속 명판·계측기 글자를 읽어 자동 입력합니다. 입력한 내용은 이 기기 브라우저에만 저장되며, 홈 화면에 추가하면 앱처럼 열립니다.';
    }
    if (IS_STATIC_HOST) {
      const pill = $('ocr-server-badge');
      if (pill) {
        pill.textContent = on ? '웹 앱 모드 · AI 사진 읽기 켜짐' : '웹 앱 모드 · 실사진 AI 꺼짐';
        pill.className = on ? 'pill done' : 'pill local';
      }
    }
  }

  let aiDeleteArmTimer = null;
  function disarmAiDelete() {
    const btn = $('ai-key-delete');
    if (btn) btn.textContent = '키 삭제';
    clearTimeout(aiDeleteArmTimer);
    aiDeleteArmTimer = null;
  }

  function openAiSettings() {
    const modal = $('ai-key-modal');
    if (!modal) return;
    const input = $('ai-key-input');
    if (input) { input.value = getAiKey(); input.type = 'password'; }
    const toggle = $('ai-key-toggle');
    if (toggle) { toggle.textContent = '👁 보기'; toggle.setAttribute('aria-pressed', 'false'); }
    const sel = $('ai-model-select');
    if (sel) sel.value = getAiModel();
    const st = $('ai-key-status');
    if (st) {
      st.textContent = isAiConfigured()
        ? '현재: AI 사진 켜짐 — 키가 이 기기(브라우저)에만 저장되어 있습니다.'
        : '현재: AI 사진 꺼짐 — 무료 Gemini 키를 넣고 저장하면 사진 속 글자를 읽습니다.';
      st.className = 'status-box';
    }
    disarmAiDelete();
    modal.hidden = false;
    document.body.classList.add('modal-open');
    if (input && typeof input.focus === 'function') {
      try { input.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  function closeAiSettings() {
    const modal = $('ai-key-modal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.body.classList.remove('modal-open');
    disarmAiDelete();
    const input = $('ai-key-input');
    if (input) { input.value = ''; input.type = 'password'; }
    const toggle = $('ai-key-toggle');
    if (toggle) { toggle.textContent = '👁 보기'; toggle.setAttribute('aria-pressed', 'false'); }
  }

  function toggleAiKeyVisibility() {
    const input = $('ai-key-input');
    const btn = $('ai-key-toggle');
    if (!input || !btn) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.textContent = show ? '🙈 숨기기' : '👁 보기';
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
  }

  function saveAiSettings() {
    const input = $('ai-key-input');
    const sel = $('ai-model-select');
    const st = $('ai-key-status');
    const key = input ? String(input.value || '').trim() : '';
    const model = sel && AI_MODEL_OPTIONS.indexOf(sel.value) >= 0 ? sel.value : AI_DEFAULT_MODEL;
    if (!key) {
      if (st) {
        st.textContent = 'API 키를 입력해 주세요. 무료 키는 aistudio.google.com/apikey 에서 발급받을 수 있습니다.';
        st.className = 'status-box warn';
      }
      setStatus('API 키를 입력해 주세요. 무료 키는 ⚙ AI 사진 설정의 aistudio.google.com/apikey 링크에서 발급받을 수 있습니다.', 'warn');
      if (input && typeof input.focus === 'function') { try { input.focus(); } catch (e) { /* ignore */ } }
      return false;
    }
    if (/\s/.test(key)) {
      if (st) {
        st.textContent = 'API 키에 공백이나 줄바꿈이 들어 있습니다. 복사한 키를 다시 확인해 주세요.';
        st.className = 'status-box warn';
      }
      return false;
    }
    const ok = saveAiKey(key);
    saveAiModel(model);
    if (!ok) {
      if (st) {
        st.textContent = '이 브라우저에 저장하지 못했습니다(저장 공간 부족 또는 시크릿 모드).';
        st.className = 'status-box warn';
      }
      return false;
    }
    updateAiStatusUI();
    setOcrStatus('AI 사진 설정을 저장했습니다 — 이 기기(브라우저)에만 저장되며 공개 저장소·외부 서버로 보내지 않습니다. 이제 사진을 찍거나 올리면 글자를 읽습니다.', 'ok');
    setStatus('AI 사진 읽기가 켜졌습니다. 이제 사진을 찍거나 올리면 Gemini가 글자를 읽어 서식 칸에 자동 입력합니다.', 'ok');
    closeAiSettings();
    return true;
  }

  function handleAiDeleteClick() {
    const btn = $('ai-key-delete');
    const st = $('ai-key-status');
    if (!btn) return;
    // 브라우저 확인창(confirm) 금지 — 4초 안에 한 번 더 누르는 2단계 확인
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.textContent = '한 번 더 누르면 키를 삭제합니다';
      if (st) {
        st.textContent = '4초 안에 버튼을 한 번 더 누르면 이 기기에 저장된 Gemini 키를 삭제합니다.';
        st.className = 'status-box warn';
      }
      clearTimeout(aiDeleteArmTimer);
      aiDeleteArmTimer = setTimeout(disarmAiDelete, 4000);
      return;
    }
    disarmAiDelete();
    removeAiKey();
    try { localStorage.removeItem(AI_MODEL_STORAGE); } catch (e) { /* ignore */ }
    const input = $('ai-key-input');
    if (input) input.value = '';
    updateAiStatusUI();
    if (st) {
      st.textContent = '키를 삭제했습니다. 이 기기에서 AI 사진 읽기가 꺼졌습니다.';
      st.className = 'status-box ok';
    }
    const msg = 'AI 키를 삭제했습니다. 사진을 첨부하면 첨부만 되고, 글자를 자동 입력하려면 ⚙ AI 사진 설정에 무료 Gemini 키를 다시 넣어 주세요.';
    setOcrStatus(msg, 'warn');
    setStatus(msg, 'warn');
  }

  function geminiErrorMessage(status, detail) {
    const tail = detail ? ` (${String(detail).slice(0, 120)})` : '';
    switch (status) {
      case 400:
        return 'Gemini 요청이 거부되었습니다(HTTP 400). ⚙ AI 사진 설정에서 API 키와 모델을 확인해 주세요.' + tail;
      case 401:
        return 'Gemini API 키가 올바르지 않습니다(HTTP 401). ⚙ AI 사진 설정에서 무료 키를 다시 확인해 주세요.';
      case 403:
        return 'Gemini API 키에 권한이 없습니다(HTTP 403). 키가 사용 중지되었거나 권한이 없는지 확인해 주세요.';
      case 404:
        return '선택한 모델을 찾을 수 없습니다(HTTP 404). ⚙ AI 사진 설정에서 모델을 gemini-2.5-flash로 다시 선택해 주세요.';
      case 429:
        return '무료 Gemini 사용 한도를 넘었습니다(HTTP 429). 잠시(1분) 뒤 다시 시도해 주세요.';
      default:
        if (status >= 500) return `Gemini 서버가 일시적으로 응답하지 않습니다(HTTP ${status}). 잠시 후 다시 시도해 주세요.`;
        return `AI 사진 읽기 요청이 실패했습니다(HTTP ${status}). 잠시 후 다시 시도해 주세요.`;
    }
  }

  function extractGeminiText(data) {
    if (!data || typeof data !== 'object') return '';
    const cands = Array.isArray(data.candidates) ? data.candidates : [];
    for (const c of cands) {
      const parts = c && c.content && Array.isArray(c.content.parts) ? c.content.parts : [];
      const txt = parts.map(p => (p && typeof p.text === 'string') ? p.text : '').join('').trim();
      if (txt) return txt;
    }
    return '';
  }

  function cleanGeminiOcrText(text) {
    let t = String(text || '').trim();
    t = t.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
    return t;
  }

  async function callGeminiOcr(ocrDataUrl, key, model) {
    const m = AI_MODEL_OPTIONS.indexOf(model) >= 0 ? model : AI_DEFAULT_MODEL;
    const base64 = String(ocrDataUrl || '').replace(/^data:[^;]+;base64,/, '');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(key)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: AI_OCR_PROMPT },
              { inline_data: { mime_type: 'image/jpeg', data: base64 } }
            ]
          }],
          generationConfig: { temperature: 0, maxOutputTokens: 1024 }
        }),
        signal: ctrl.signal
      });
      clearTimeout(timer);
      const raw = await res.text();
      let data = null;
      try { data = JSON.parse(raw); } catch (e) { data = null; }
      if (!res.ok) {
        const detail = data && data.error && data.error.message ? String(data.error.message) : '';
        return { ok: false, status: res.status, message: geminiErrorMessage(res.status, detail) };
      }
      const text = extractGeminiText(data);
      if (!text) {
        return { ok: false, status: 0, message: '사진에서 읽을 수 있는 글자·숫자가 보이지 않습니다. 정면으로 가까이 다시 찍어 주세요.' };
      }
      return { ok: true, status: res.status, text };
    } catch (err) {
      clearTimeout(timer);
      const aborted = err && err.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        network: true,
        message: aborted
          ? 'AI 응답 시간이 초과되었습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.'
          : '네트워크 오류로 AI 사진 읽기에 실패했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.'
      };
    }
  }

  // 진행 중 상태 표시 — 스피너/상태줄 (메인 · 미리보기 둘 다)
  function setAiLoadingUI(on, text) {
    const msg = text || 'AI가 사진 속 글자를 읽는 중...';
    if (on) {
      setStatus(msg);
      setOcrStatus(msg);
      const st = $('status');
      if (st) st.classList.add('ai-loading');
      const ocr = $('ocr-status');
      if (ocr) ocr.classList.add('ai-loading');
      if (isPreviewOpen() && $('preview-status')) {
        $('preview-status').classList.add('ai-loading');
        $('preview-status').hidden = false;
      }
    } else {
      ['status', 'ocr-status', 'preview-status'].forEach(id => {
        const el = $(id);
        if (el) el.classList.remove('ai-loading');
      });
    }
  }

  async function runGeminiOcr(ocrDataUrl) {
    const key = getAiKey();
    if (!key) {
      const msg = '사진을 첨부했습니다. 글자를 자동 입력하려면 [⚙ AI 사진 설정]에 무료 Gemini 키를 넣어 주세요.';
      setStatus(msg, 'warn');
      setOcrStatus(msg, 'warn');
      return false;
    }
    setAiLoadingUI(true);
    let result;
    try {
      result = await callGeminiOcr(ocrDataUrl, key, getAiModel());
    } catch (err) {
      result = { ok: false, status: 0, message: '네트워크 오류로 AI 사진 읽기에 실패했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.' };
    }
    setAiLoadingUI(false);
    if (!result.ok) {
      setOcrStatus(result.message, 'warn');
      setStatus(result.message, 'warn');
      return false;
    }
    const rawText = cleanGeminiOcrText(result.text);
    showOcrRaw(rawText);
    const squeezed = rawText.replace(/[`"'.\s]/g, '').toUpperCase();
    if (/^NO[_ ]?TEXT/g.test(rawText.toUpperCase()) || squeezed === 'NOTEXT') {
      const msg = '사진에서 읽을 수 있는 글자·숫자가 보이지 않습니다. 정면으로 가까이 다시 찍어 주세요.';
      setOcrStatus(msg, 'warn');
      setStatus(msg, 'warn');
      return false;
    }
    // 응답 텍스트를 기존 handleUtterance(text, 'ocr') → parseRoutedValues → applyRouted로 넘겨
    // 전 서식 자동 라우팅 + 미리보기 초록 하이라이트 + 스크롤 + 통합 되돌리기
    let out = null;
    try {
      out = handleUtterance(rawText, 'ocr');
    } catch (err) {
      out = null;
    }
    if (out && out.applied && out.applied.length) {
      const line = out.applied.map(a => `${baseFieldName(a.field)} ${a.value}`).join(', ');
      setOcrStatus(`AI 사진 읽기 성공 — ${out.applied.length}개 항목 자동 입력: ${line}`, 'ok');
      return true;
    }
    const nm = '사진에서 글자는 읽었지만 서식 항목과 맞는 값을 찾지 못했습니다. 아래 "OCR이 읽은 원문"을 참고해 직접 입력하거나 다시 찍어 주세요.';
    setOcrStatus(nm, 'warn');
    setStatus(nm, 'warn');
    return false;
  }

  // ---------------------------------------------------------------------------
  // 통짜 서식 미리보기 — 종이 점검표(표) 양식 그대로 보며 바로 입력·자동 입력 확인
  // ---------------------------------------------------------------------------
  let previewMode = 'all';
  let previewSite = '';
  let previewDate = '';
  let previewRows = new Map();     // "fk::field" → { tr, input, fk, name, meta }
  let previewSheets = new Map();   // fk → article
  let previewFlashTimers = new Map();
  let previewSaveTimer = null;
  let previewSaveFk = null;

  function isPreviewOpen() {
    const sheet = $('preview-sheet');
    return !!(sheet && !sheet.hidden);
  }

  function previewFormsList(mode) {
    const list = [];
    for (let fk = 0; fk < FORM_COUNT; fk++) {
      const { filled } = countFilled(fk);
      if (mode === 'filled' && filled === 0) continue;
      list.push(fk);
    }
    // 안전공사 참고 2종은 값이 있을 때만 함께 표시
    for (let fk = FORM_COUNT; fk < FORMS.length; fk++) {
      const { filled } = countFilled(fk);
      if (filled > 0) list.push(fk);
    }
    return list;
  }

  function previewMetaText(fk) {
    const st = countFilled(fk);
    return `${previewSite} · ${previewDate} · 입력 완료 ${st.filled}/${st.total}`;
  }

  function applyPreviewRowState(entry) {
    const tr = entry.tr;
    const input = entry.input;
    const filled = String(input.value || '').trim() !== '';
    const measured = isMeasuredField(entry.name);
    tr.classList.toggle('is-filled', filled);
    tr.classList.toggle('is-missing', !filled);
    tr.classList.toggle('is-missing-measured', !filled && measured);
    input.classList.toggle('miss-measured', !filled && measured);
    input.classList.toggle('miss-plain', !filled && !measured);
  }

  // 미리보기 표에서 고친 값을 현재 서식 화면(같은 서식일 때)에도 바로 반영
  function syncMainField(fk, name, value) {
    const fieldsEl = $('fields');
    if (!fieldsEl || formKey(idx) !== fk) return;
    const item = Array.from(fieldsEl.children).find(it => it.dataset && it.dataset.field === name);
    if (item) {
      const mi = item.children[1];
      if (mi && mi.value !== value) mi.value = value;
      item.classList.toggle('is-filled', String(value || '').trim() !== '');
    }
    updateFormProgress();
    renderCalc(fk);
  }

  function schedulePreviewSave(fk) {
    previewSaveFk = fk;
    clearTimeout(previewSaveTimer);
    previewSaveTimer = setTimeout(() => {
      previewSaveTimer = null;
      if (previewSaveFk !== null) saveFormRec(previewSaveFk, true);
    }, 450);
  }

  function flushPreviewSave() {
    if (previewSaveTimer) {
      clearTimeout(previewSaveTimer);
      previewSaveTimer = null;
    }
    if (previewSaveFk !== null) {
      saveFormRec(previewSaveFk, true);
      previewSaveFk = null;
    }
  }

  function buildPreviewSheet(fk) {
    const rec = getRec(fk);
    const names = FORMS[fk].slice(1);
    const isRef = fk >= FORM_COUNT;
    const article = document.createElement('article');
    article.className = 'preview-form';
    article.dataset.fk = String(fk);

    const head = document.createElement('header');
    head.className = 'preview-form-head';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'preview-form-title';
    const h3 = document.createElement('h3');
    h3.textContent = isRef ? `${FORMS[fk][0]} (참고 · 별지 ${formKey(fk) + 1}호 공유)` : `별지 ${fk + 1}호 · ${FORMS[fk][0]}`;
    const meta = document.createElement('div');
    meta.className = 'preview-form-meta';
    meta.textContent = previewMetaText(fk);
    titleWrap.append(h3, meta);

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'alt small preview-edit';
    edit.textContent = '수정하기';
    edit.dataset.fk = String(fk);
    edit.onclick = () => editFromPreview(fk);
    head.append(titleWrap, edit);
    article.append(head);

    const table = document.createElement('table');
    table.className = 'preview-table';
    const thead = document.createElement('thead');
    const hrow = document.createElement('tr');
    const h0 = document.createElement('th'); h0.textContent = '항목명';
    const h1 = document.createElement('th'); h1.textContent = '값 / 결과';
    hrow.append(h0, h1);
    thead.append(hrow);
    table.append(thead);

    const tbody = document.createElement('tbody');
    names.forEach(name => {
      const measured = isMeasuredField(name);
      const tr = document.createElement('tr');
      tr.className = 'preview-row';
      tr.dataset.fk = String(fk);
      tr.dataset.field = name;

      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = name;

      const td = document.createElement('td');
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'preview-input';
      inp.value = String(rec.values[name] || '');
      inp.autocomplete = 'off';
      inp.dataset.fk = String(fk);
      inp.dataset.field = name;
      inp.placeholder = measured ? '실측 미입력' : '미입력';
      inp.setAttribute('aria-label', `${name} 값`);
      if (fieldType(name) === 'number' || fieldType(name) === 'ratio') inp.inputMode = 'decimal';

      const entry = { tr, input: inp, fk, name, meta };
      applyPreviewRowState(entry);
      inp.oninput = () => {
        const r = getRec(fk);
        r.values[name] = inp.value;
        r.review = '미검토';
        applyPreviewRowState(entry);
        meta.textContent = previewMetaText(fk);
        if ($('review') && formKey(idx) === fk) $('review').value = r.review;
        syncMainField(fk, name, inp.value);
        updateOverallBadge();
        schedulePreviewSave(fk);
      };
      inp.onfocus = () => { activeField = Math.max(0, names.indexOf(name)); };
      td.append(inp);
      tr.append(th, td);
      tbody.append(tr);
      previewRows.set(fk + '::' + name, entry);
    });
    if (rec.note && String(rec.note).trim()) {
      const tr = document.createElement('tr');
      tr.className = 'preview-row preview-note-row';
      const th = document.createElement('th'); th.scope = 'row'; th.textContent = '점검 의견';
      const td = document.createElement('td'); td.className = 'preview-value preview-note'; td.textContent = rec.note;
      tr.append(th, td);
      tbody.append(tr);
    }
    table.append(tbody);
    article.append(table);

    if (rec.review && rec.review !== '미검토') {
      const rv = document.createElement('div');
      rv.className = 'preview-review';
      rv.textContent = `검토 상태: ${rec.review}`;
      article.append(rv);
    }

    if ((rec.photos || []).length) {
      const pg = document.createElement('div');
      pg.className = 'preview-photos';
      rec.photos.forEach((src, i) => {
        const im = document.createElement('img');
        im.src = src;
        im.alt = `${FORMS[fk][0]} 첨부 사진 ${i + 1}`;
        pg.append(im);
      });
      article.append(pg);
    }
    return article;
  }

  function renderPreview() {
    const body = $('preview-body');
    if (!body) return;
    body.replaceChildren();
    previewRows = new Map();
    previewSheets = new Map();
    previewFlashTimers.forEach(t => clearTimeout(t));
    previewFlashTimers = new Map();

    previewSite = $('site').value.trim() || '(사업장 미입력)';
    previewDate = $('date').value || '(점검일 미입력)';
    if ($('preview-sub')) $('preview-sub').textContent = `${previewSite} · ${previewDate}`;

    [['all', 'preview-tab-all'], ['filled', 'preview-tab-filled']].forEach(pair => {
      const b = $(pair[1]);
      if (!b) return;
      const active = previewMode === pair[0];
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const legend = document.createElement('div');
    legend.className = 'preview-legend';
    const guide = document.createElement('span');
    guide.className = 'preview-guide';
    guide.textContent = '칸을 바로 탭해 입력·수정 · 위 입력줄에 말하면 알맞은 서식이 자동으로 채워집니다';
    const lgMeasured = document.createElement('span');
    lgMeasured.className = 'preview-legend-item';
    const bMeasured = document.createElement('span');
    bMeasured.className = 'missing-badge warn';
    bMeasured.textContent = '실측 미입력';
    lgMeasured.append(bMeasured, ' 실측·시험 칸');
    const lgPlain = document.createElement('span');
    lgPlain.className = 'preview-legend-item';
    const bPlain = document.createElement('span');
    bPlain.className = 'missing-badge';
    bPlain.textContent = '미입력';
    lgPlain.append(bPlain, ' 일반 항목');
    legend.append(guide, lgMeasured, lgPlain);

    const fks = previewFormsList(previewMode);
    if (!fks.length) {
      body.append(legend);
      const empty = document.createElement('div');
      empty.className = 'preview-empty';
      empty.textContent = '아직 작성된 서식이 없습니다. 위 입력줄에 말하거나 각 서식 칸에 직접 입력하면 여기에 모아 보여 줍니다.';
      body.append(empty);
      return;
    }

    body.append(legend);
    fks.forEach(fk => {
      const article = buildPreviewSheet(fk);
      previewSheets.set(fk, article);
      body.append(article);
    });
    if (previewMode === 'all' && !fks.some(fk => fk >= FORM_COUNT)) {
      const fn = document.createElement('div');
      fn.className = 'preview-footnote';
      fn.textContent = '안전공사 참고 2종(변압기·계전기)은 입력값이 있을 때 이 목록 끝에 함께 표시됩니다.';
      body.append(fn);
    }
  }

  // 자동 입력된 칸: 부드럽게 스크롤 + 초록 하이라이트
  function highlightPreviewFields(applied, cls) {
    if (!applied || !applied.length) return;
    const klass = cls || 'just-auto';
    let first = null;
    applied.forEach(a => {
      const entry = previewRows.get(a.fk + '::' + a.field);
      if (!entry) return;
      const tr = entry.tr;
      tr.classList.remove('just-auto', 'just-undone');
      void tr.offsetWidth;
      tr.classList.add(klass);
      const key = a.fk + '::' + a.field;
      const old = previewFlashTimers.get(key);
      if (old) clearTimeout(old);
      const timer = setTimeout(() => {
        tr.classList.remove(klass);
        previewFlashTimers.delete(key);
      }, 3200);
      previewFlashTimers.set(key, timer);
      if (!first) first = entry;
    });
    if (first && typeof first.tr.scrollIntoView === 'function') {
      first.tr.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function scrollPreviewToForm(fk) {
    if (!isPreviewOpen()) return;
    const el = previewSheets.get(fk);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function openPreview(mode) {
    if (mode === 'all' || mode === 'filled') previewMode = mode;
    const sheet = $('preview-sheet');
    if (!sheet) return;
    sheet.hidden = false;
    document.body.classList.add('preview-open');
    renderPreview();
    if (typeof sheet.scrollTo === 'function') sheet.scrollTo(0, 0); else sheet.scrollTop = 0;
    if ($('preview-status')) { $('preview-status').hidden = true; $('preview-status').textContent = ''; }
    const focusEl = $('preview-close');
    if (focusEl && typeof focusEl.focus === 'function') {
      try { focusEl.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  function closePreview() {
    const sheet = $('preview-sheet');
    if (!sheet || sheet.hidden) return;
    flushPreviewSave();
    sheet.hidden = true;
    document.body.classList.remove('preview-open', 'printing-preview');
    if ($('preview-status')) $('preview-status').hidden = true;
    render();
  }

  // 미리보기의 [수정하기]: 미리보기를 닫고 해당 서식의 첫 빈 실측 칸(없으면 서식 상단)으로 이동
  function editFromPreview(fk) {
    const target = (fk >= 0 && fk < FORM_COUNT) ? fk : formKey(fk);
    closePreview();
    openFinish(target);
  }

  function printPreview() {
    if (!isPreviewOpen()) return;
    document.body.classList.add('printing-preview');
    window.print();
    setTimeout(() => document.body.classList.remove('printing-preview'), 600);
  }

  // ---------------------------------------------------------------------------
  // 인쇄 · JSON 내보내기
  // ---------------------------------------------------------------------------
  function buildPrintAll() {
    const root = $('print-all');
    root.replaceChildren();
    const s = $('site').value.trim() || '(사업장 미입력)';
    const d = $('date').value || '';
    const head = document.createElement('h1');
    head.textContent = `스마트 전기안전관리 점검표 · ${s} (${d})`;
    head.style.fontSize = '20px';
    root.append(head);

    let any = false;
    for (let fk = 0; fk < FORM_COUNT; fk++) {
      const r = getRec(fk);
      const { filled } = countFilled(fk);
      if (!filled && !r.note && !(r.photos || []).length) continue;
      any = true;
      const sheet = document.createElement('div');
      sheet.className = 'print-sheet';
      const h2 = document.createElement('h2');
      h2.textContent = `별지 ${fk + 1}호 · ${FORMS[fk][0]} (${r.review})`;
      sheet.append(h2);

      const tb = document.createElement('table');
      tb.className = 'print-table';
      FORMS[fk].slice(1).forEach(name => {
        const tr = document.createElement('tr');
        const th = document.createElement('th');
        th.textContent = name;
        const td = document.createElement('td');
        td.textContent = r.values[name] || '미입력';
        tr.append(th, td);
        tb.append(tr);
      });
      if (r.note) {
        const tr = document.createElement('tr');
        const th = document.createElement('th');
        th.textContent = '점검 의견';
        const td = document.createElement('td');
        td.textContent = r.note;
        tr.append(th, td);
        tb.append(tr);
      }
      sheet.append(tb);

      if ((r.photos || []).length) {
        const pg = document.createElement('div');
        pg.className = 'print-photos';
        r.photos.forEach(src => {
          const im = document.createElement('img');
          im.src = src;
          pg.append(im);
        });
        sheet.append(pg);
      }
      root.append(sheet);
    }
    if (!any) {
      const p = document.createElement('p');
      p.textContent = '작성된 서식이 없습니다.';
      root.append(p);
    }
  }

  function buildExportUrl() {
    const payload = {
      version: 'v3',
      site: $('site').value.trim(),
      date: $('date').value,
      exportedAt: new Date().toISOString(),
      forms: {}
    };
    for (let fk = 0; fk < FORM_COUNT; fk++) {
      const r = getRec(fk);
      const { filled } = countFilled(fk);
      if (filled || r.note || (r.photos || []).length) {
        payload.forms[`별지 ${fk + 1}호 · ${FORMS[fk][0]}`] = r;
      }
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    return URL.createObjectURL(blob);
  }

  // ---------------------------------------------------------------------------
  // 초기화 · 이벤트 바인딩
  // ---------------------------------------------------------------------------
  function todayString() {
    return new Date().toLocaleDateString('en-CA');
  }

  function onSiteDateChanged() {
    persistLastSiteDate();
    const s = $('site').value.trim();
    const d = $('date').value;
    if (!s || !d) { render(); return; }
    const { records, found } = readSiteRecords(s, d);
    if (found > 0) {
      cache = records;
    } else if (hasAnyData(cache)) {
      // 사업장명을 나중에 입력하거나 고쳐도 방금 입력한 내용이 사라지지 않게 새 사업장 키로 저장
      for (const fk of Object.keys(cache)) {
        const key = recStorageKey(Number(fk));
        if (key) {
          try { localStorage.setItem(key, JSON.stringify(cache[fk])); } catch (e) { /* storage full */ }
        }
      }
      saveIndexEntry(s, d);
    } else {
      cache = records;
    }
    render();
    renderSavedList();
    updateOverallBadge();
  }

  function initApp() {
    // 날짜 기본값/마지막 사업장 복원
    let last = null;
    try { last = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch (e) { last = null; }
    $('date').value = (last && last.date) ? last.date : todayString();
    if (last && last.site) $('site').value = last.site;

    initSelectors();
    renderSavedList();

    if ($('site').value.trim() && $('date').value) {
      loadSite(true);
    } else {
      render();
    }

    // 서식/사업장
    $('form-select').onchange = () => { idx = Number($('form-select').value); activeField = 0; render(); };
    $('btn-prev').onclick = () => { setStatus(move(-1), 'ok'); };
    $('btn-next').onclick = () => { setStatus(move(1), 'ok'); };
    $('btn-save').onclick = () => saveCurrentForm(false);
    $('btn-save-main').onclick = () => saveCurrentForm(false);
    $('btn-load').onclick = () => { persistLastSiteDate(); loadSite(false); };
    $('site').addEventListener('change', onSiteDateChanged);
    $('date').addEventListener('change', onSiteDateChanged);

    // 요약/인쇄/내보내기
    $('btn-summary').onclick = showSummaryCurrent;
    const printAll = () => {
      buildPrintAll();
      document.body.classList.add('printing-all');
      window.print();
      setTimeout(() => document.body.classList.remove('printing-all'), 600);
    };
    $('btn-summary-all').onclick = showSummaryAll;
    $('btn-print-one').onclick = () => {
      document.body.classList.remove('printing-all');
      window.print();
    };
    $('btn-print-all').onclick = printAll;

    // 상단 바로가기: 작성 현황 · 전체 인쇄
    if ($('btn-top-summary')) $('btn-top-summary').onclick = openSummaryPanel;
    if ($('btn-top-print')) $('btn-top-print').onclick = printAll;

    // 통짜 서식 미리보기 (상단 바로가기 · 점검/내보내기 카드 · 내부 도구)
    if ($('btn-top-preview')) $('btn-top-preview').onclick = () => openPreview('all');
    if ($('btn-preview')) $('btn-preview').onclick = () => openPreview('all');
    if ($('preview-close')) $('preview-close').onclick = closePreview;
    if ($('preview-print')) $('preview-print').onclick = printPreview;
    if ($('preview-tab-all')) $('preview-tab-all').onclick = () => { previewMode = 'all'; renderPreview(); };
    if ($('preview-tab-filled')) $('preview-tab-filled').onclick = () => { previewMode = 'filled'; renderPreview(); };
    if ($('preview-voice')) $('preview-voice').onclick = toggleVoice;
    if ($('preview-apply')) $('preview-apply').onclick = () => {
      const pvInput = $('preview-spoken');
      const text = pvInput ? pvInput.value.trim() : '';
      if (!text) { setStatus('입력할 문장을 적어 주세요. 예: "절연저항 120 접지저항 5.2"', 'warn'); return; }
      const res = handleUtterance(text, 'text');
      if (res.applied.length || res.commands.length) { if (pvInput) pvInput.value = ''; }
    };
    if ($('preview-spoken')) $('preview-spoken').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); if ($('preview-apply')) $('preview-apply').click(); }
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' || e.key === 'Esc') {
        const aiModal = $('ai-key-modal');
        if (aiModal && !aiModal.hidden) { closeAiSettings(); return; }
        if (isPreviewOpen()) closePreview();
      }
    });

    // AI 사진 설정(무료 Gemini 키 — 이 기기 localStorage에만 저장)
    const bindAiClick = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
    bindAiClick('btn-ai-settings', openAiSettings);
    bindAiClick('btn-ai-settings-ocr', openAiSettings);
    bindAiClick('preview-ai-settings', openAiSettings);
    bindAiClick('ai-key-close', closeAiSettings);
    bindAiClick('ai-key-close-x', closeAiSettings);
    bindAiClick('ai-key-save', saveAiSettings);
    bindAiClick('ai-key-delete', handleAiDeleteClick);
    bindAiClick('ai-key-toggle', toggleAiKeyVisibility);
    const aiModalEl = $('ai-key-modal');
    if (aiModalEl) aiModalEl.addEventListener('click', e => { if (e.target === aiModalEl) closeAiSettings(); });
    const aiKeyInputEl = $('ai-key-input');
    if (aiKeyInputEl) aiKeyInputEl.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); saveAiSettings(); }
    });
    if ($('summary-close')) $('summary-close').onclick = () => { if ($('summary-panel')) $('summary-panel').hidden = true; };
    $('btn-export').onclick = e => {
      const s = $('site').value.trim() || '점검자료';
      const d = $('date').value || '';
      e.currentTarget.download = `${s}_${d}.json`.replace(/\s+/g, '_');
      e.currentTarget.href = buildExportUrl();
    };

    // 음성/문장 입력
    $('btn-voice').onclick = toggleVoice;
    $('btn-apply').onclick = () => {
      const text = $('spoken').value.trim();
      if (!text) { setStatus('입력할 문장을 적어 주세요. 예: "절연저항 120 접지저항 5.2"', 'warn'); return; }
      const res = handleUtterance(text, 'text');
      if (res.applied.length || res.commands.length) $('spoken').value = '';
    };
    $('spoken').addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('btn-apply').click();
      }
    });

    // 되돌리기 배너
    $('undo-btn').onclick = undoLast;
    $('undo-close').onclick = hideUndoBanner;

    // 메모/검토 상태
    $('note').oninput = () => { getRec(formKey(idx)).note = $('note').value; scheduleAutoSave(); };
    $('review').onchange = () => {
      getRec(formKey(idx)).review = $('review').value;
      saveCurrentForm(true);
    };

    // 실수 방지: 브라우저 확인창(confirm) 대신 「한 번 더 누르기」 2단계 확인 (4초 안에 다시 누르면 비움)
    let clearArmTimer = null;
    const clearBtn = $('btn-clear-form');
    const disarmClear = () => {
      delete clearBtn.dataset.armed;
      clearBtn.textContent = '현재 서식 비우기';
      clearTimeout(clearArmTimer);
    };
    clearBtn.onclick = () => {
      const fk = formKey(idx);
      if (clearBtn.dataset.armed !== String(idx)) {
        clearBtn.dataset.armed = String(idx);
        clearBtn.textContent = '한 번 더 누르면 비웁니다';
        setStatus(`[${FORMS[idx][0]}] 입력값과 사진을 모두 비우려면 4초 안에 버튼을 한 번 더 눌러 주세요.`, 'warn');
        clearTimeout(clearArmTimer);
        clearArmTimer = setTimeout(disarmClear, 4000);
        return;
      }
      disarmClear();
      cache[fk] = emptyRec();
      const sk = recStorageKey(fk);
      if (sk) { try { localStorage.removeItem(sk); } catch (e) { /* ignore */ } }
      render();
      setStatus(`[${FORMS[idx][0]}] 내용을 비웠습니다.`);
    };

    // 카메라·앨범·데모 OCR
    const cameraInput = $('camera-input');
    const galleryInput = $('gallery-input');
    const previewPhotoInput = $('preview-photo-input');
    const openCamera = () => {
      setStatus('후면 카메라를 여는 중… 촬영하면 사진 첨부 후 OCR을 시도합니다.');
      cameraInput.click();
    };
    $('btn-scan').onclick = openCamera;
    if ($('btn-scan-ocr')) $('btn-scan-ocr').onclick = openCamera;
    $('btn-gallery').onclick = () => galleryInput.click();
    $('btn-demo-ocr').onclick = runDemoOcr;
    cameraInput.onchange = () => {
      const f = cameraInput.files && cameraInput.files[0];
      cameraInput.value = '';
      handleImageFile(f);
    };
    galleryInput.onchange = () => {
      const f = galleryInput.files && galleryInput.files[0];
      galleryInput.value = '';
      handleImageFile(f);
    };
    // 미리보기 상단 바의 📷 사진: 표를 보면서 바로 사진을 찍거나 올려 칸이 채워지는 걸 봅니다
    if ($('preview-photo') && previewPhotoInput) {
      $('preview-photo').onclick = () => previewPhotoInput.click();
      previewPhotoInput.onchange = () => {
        const f = previewPhotoInput.files && previewPhotoInput.files[0];
        previewPhotoInput.value = '';
        handleImageFile(f);
      };
    }

    // PWA 설치 안내
    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      deferredInstallPrompt = e;
      const btn = $('install-btn');
      if (btn) btn.hidden = false;
    });
    const installBtn = $('install-btn');
    if (installBtn) {
      installBtn.onclick = async () => {
        if (!deferredInstallPrompt) {
          setStatus('삼성 브라우저 메뉴(☰) → "현재 페이지 추가" 또는 "홈 화면에 추가"를 눌러 설치할 수 있습니다.');
          return;
        }
        deferredInstallPrompt.prompt();
        try { await deferredInstallPrompt.userChoice; } catch (e) { /* ignore */ }
        deferredInstallPrompt = null;
        installBtn.hidden = true;
      };
    }
    window.addEventListener('appinstalled', () => {
      const btn = $('install-btn');
      if (btn) btn.hidden = true;
    });

    // 온라인/오프라인 표시
    const updateOnline = () => {
      const badge = $('online-badge');
      if (!badge) return;
      const online = navigator.onLine !== false;
      badge.textContent = online ? '온라인' : '오프라인';
      badge.classList.toggle('offline', !online);
    };
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    updateOnline();

    // 서버 OCR 상태 점검 (정적 호스팅에서는 AI 사진 설정 상태 배지로 표시)
    updateAiStatusUI();
    checkOcrServer();

    // 서비스 워커 등록 (HTTPS/localhost에서만)
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => { /* ignore */ });
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
})(typeof window !== 'undefined' ? window : globalThis);
