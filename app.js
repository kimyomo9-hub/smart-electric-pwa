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
    if (!el) return;
    el.textContent = text;
    el.className = 'status-box' + (tone ? ' ' + tone : '');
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
      };
      acts.append(btn);
      row.append(info, acts);
      list.append(row);
    });
  }

  function countFilled(fk) {
    const r = getRec(fk);
    const names = FORMS[fk].slice(1);
    const filled = names.filter(n => String(r.values[n] || '').trim() !== '').length;
    return { filled, total: names.length };
  }

  function updateOverallBadge() {
    let doneForms = 0;
    for (let fk = 0; fk < FORM_COUNT; fk++) {
      const { filled } = countFilled(fk);
      if (filled > 0) doneForms++;
    }
    const badge = $('overall-badge');
    if (badge) badge.textContent = `작성 서식 ${doneForms} / ${FORM_COUNT}`;
  }

  function saveCurrentForm(silent) {
    const s = $('site').value.trim();
    const d = $('date').value;
    if (!s || !d) {
      if (!silent) setStatus('먼저 사업장명과 점검일을 입력하세요.', 'warn');
      return false;
    }
    const fk = formKey(idx);
    const sk = recStorageKey(fk);
    try {
      localStorage.setItem(sk, JSON.stringify(getRec(fk)));
      saveIndexEntry(s, d);
      renderSavedList();
      updateOverallBadge();
      if (!silent) setStatus(`[${FORMS[idx][0]}] 저장했습니다.`, 'ok');
      return true;
    } catch (e) {
      if (!silent) setStatus('저장 공간이 부족합니다. 사진 수를 줄이거나 JSON으로 내보내세요.', 'warn');
      return false;
    }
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
  function flashFields(fieldNames, cls) {
    const klass = cls || 'just-filled';
    fieldNames.forEach(name => {
      const item = Array.from(document.querySelectorAll('#fields .field-item')).find(el => el.dataset.field === name);
      if (!item) return;
      item.classList.remove('just-filled', 'just-undone');
      // reflow로 애니메이션 재시작
      void item.offsetWidth;
      item.classList.add(klass);
      const key = item.dataset.index + ':' + klass;
      const oldTimer = fieldFlashTimers.get(key);
      if (oldTimer) clearTimeout(oldTimer);
      const timer = setTimeout(() => {
        item.classList.remove(klass);
        fieldFlashTimers.delete(key);
      }, 2000);
      fieldFlashTimers.set(key, timer);
    });
  }

  function showUndoBanner(labelText, changedFields) {
    const banner = $('undo-banner');
    const textEl = $('undo-text');
    if (!banner || !textEl) return;
    textEl.textContent = labelText;
    banner.hidden = false;
    banner.dataset.fields = JSON.stringify(changedFields || []);
    clearTimeout(undoBannerTimer);
    // 20초 뒤 배너만 숨김(되돌리기 스택은 유지, 음성 "되돌리기"로 가능)
    undoBannerTimer = setTimeout(() => { hideUndoBanner(); }, 20000);
  }

  function hideUndoBanner() {
    const banner = $('undo-banner');
    if (banner) banner.hidden = true;
    clearTimeout(undoBannerTimer);
  }

  function undoLast() {
    const snap = undoStack.pop();
    if (!snap) {
      setStatus('되돌릴 입력이 없습니다.', 'warn');
      return '되돌릴 입력이 없습니다.';
    }
    idx = snap.idx;
    const rec = getRec(snap.fk);
    rec.values = Object.assign({}, snap.values);
    rec.note = snap.note;
    rec.review = snap.review;
    if (Array.isArray(rec.photos) && rec.photos.length > snap.photosLen) {
      rec.photos = rec.photos.slice(0, snap.photosLen);
    }
    saveCurrentForm(true);
    render();
    flashFields(snap.changedFields, 'just-undone');
    hideUndoBanner();
    const msg = `되돌렸습니다: ${snap.changedFields.map(baseFieldName).join(', ')}`;
    setStatus(msg, 'ok');
    return msg;
  }

  // ---------------------------------------------------------------------------
  // 다중 항목 즉시 적용 (confirm 없음)
  // ---------------------------------------------------------------------------
  function applyUpdates(updates, opts) {
    const options = opts || {};
    const fk = formKey(idx);
    const rec = getRec(fk);
    const validFields = new Set(FORMS[idx].slice(1));
    const prev = {
      idx,
      fk,
      values: Object.assign({}, rec.values),
      review: rec.review,
      note: rec.note || '',
      photosLen: (rec.photos || []).length,
      changedFields: []
    };
    const applied = [];
    for (const u of updates) {
      if (!u || !validFields.has(u.field)) continue;
      const val = String(u.value === null || u.value === undefined ? '' : u.value).trim();
      if (!val) continue;
      rec.values[u.field] = val;
      rec.review = '미검토';
      prev.changedFields.push(u.field);
      applied.push({ field: u.field, value: val, prev: prev.values[u.field] || '' });
    }
    if (!applied.length) return [];

    undoStack.push(prev);
    if (undoStack.length > 10) undoStack.shift();

    const saved = saveCurrentForm(true);
    render();
    flashFields(prev.changedFields);
    const shortLine = applied.map(a => `${baseFieldName(a.field)} ${a.value}`).join(' · ');
    const fullLine = applied.map(a => `${a.field} = ${a.value}`).join(' · ');
    showUndoBanner(`${options.label || '입력'} · ${shortLine}`, prev.changedFields);
    let msg = `${options.label || '입력'}: ${fullLine}`;
    if (!saved) msg += ' (사업장명을 입력하면 기기에 자동 저장됩니다)';
    setStatus(msg, 'ok');
    return applied;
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
        if (source === 'voice') {
          setStatus('“스캔” 명령을 들었습니다 — 화면의 📷 현장 스캔 버튼을 눌러 카메라를 열어 주세요.', 'warn');
          return '';
        }
        setStatus('카메라를 여는 중… 촬영하면 사진 첨부 후 OCR을 시도합니다.');
        if ($('camera-input')) $('camera-input').click();
        return '';
      }
      case 'gallery': {
        if (source === 'voice') {
          setStatus('화면의 🖼 앨범에서 선택 버튼을 눌러 사진을 골라 주세요.', 'warn');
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
    const out = { applied: [], commands: [], summaryText: '' };
    if (!text) return out;

    const parsed = parseCommands(text);
    out.commands = parsed.commands;
    for (const cmd of parsed.commands) executeCommand(cmd, source);

    const remainder = parsed.remainder;
    if (remainder) {
      const formFields = FORMS[idx].slice(1);
      const rec = getRec(formKey(idx));
      const updates = parseFieldValues(remainder, formFields, {
        values: rec.values,
        activeField
      });
      if (updates.length) {
        const label = source === 'voice' ? '음성 입력' : '문장 입력';
        const applied = applyUpdates(updates, { label, source });
        out.applied = applied;
        out.summaryText = applied.map(a => `${baseFieldName(a.field)} ${a.value}`).join(' · ');
      } else if (!parsed.commands.length) {
        setStatus(`"${remainder}"에서 항목을 찾지 못했습니다. 예: "절연저항 120 접지저항 5.2 누설전류 0.4"`, 'warn');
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
        if ($('spoken')) $('spoken').focus();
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
      const dataUrl = await compressImage(file, 900, 0.72);
      showOcrPreview(dataUrl);
      showOcrRaw('');
      const rec = getRec(formKey(idx));
      rec.photos = rec.photos || [];
      rec.photos.push(dataUrl);
      saveCurrentForm(true);
      render();
      if (IS_STATIC_HOST) {
        setStatus('사진을 900px 이하로 압축해 현재 서식에 첨부했습니다. 웹 앱 모드에서는 사진 첨부까지 지원합니다.');
        setOcrStatus('사진을 현재 서식에 첨부했습니다 — 웹 앱 모드에서는 서버 OCR 없이 사진 첨부 + 데모 OCR을 지원합니다.', 'ok');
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
    const fields = FORMS[idx].slice(1);
    const rec = getRec(formKey(idx));
    const rawText = data && typeof data.raw_text === 'string' ? data.raw_text : '';
    showOcrRaw(rawText);

    const updates = [];
    const seen = new Set();
    const valuesObj = data && data.values && typeof data.values === 'object' ? data.values : {};
    for (const field of fields) {
      if (Object.prototype.hasOwnProperty.call(valuesObj, field)) {
        const v = valuesObj[field];
        if (v === null || v === undefined) continue;
        let s = String(v).trim();
        if (!s) continue;
        // 서버가 단위를 붙여 보내도 숫자 항목은 숫자만 남김 (예: "120 MΩ" → "120")
        const type = fieldType(field);
        if (type === 'number' || type === 'ratio') {
          const normalized = type === 'ratio' ? extractRatioValue(s) : extractNumberValue(s);
          if (normalized !== null && normalized !== undefined && String(normalized).trim() !== '') {
            s = String(normalized).trim();
          }
        }
        updates.push({ field, value: s, source: 'vision' });
        seen.add(field);
      }
    }

    // 서버가 매핑을 비워 보냈거나 일부만 보냈을 때: raw_text를 로컬 파서로 보완
    if (rawText) {
      const mergedValues = Object.assign({}, rec.values);
      updates.forEach(u => { mergedValues[u.field] = u.value; });
      const localUpdates = parseFieldValues(rawText, fields, { values: mergedValues });
      for (const u of localUpdates) {
        if (!seen.has(u.field)) {
          updates.push(u);
          seen.add(u.field);
        }
      }
    }

    if (!updates.length) {
      const msg = rawText
        ? '사진에서 서식 항목을 찾지 못했습니다. 직접 입력하거나 다시 촬영해 주세요.'
        : '사진에서 수치를 읽지 못했습니다. 직접 입력하거나 다시 촬영해 주세요.';
      setOcrStatus(msg, 'warn');
      setStatus('OCR 결과에서 입력할 항목을 찾지 못했습니다.', 'warn');
      return false;
    }

    const applied = applyUpdates(updates, { label: tag === '데모 OCR' ? '데모 OCR' : 'OCR 스캔', source: 'ocr' });
    if (!applied.length) {
      setOcrStatus('OCR 결과가 현재 서식 항목과 맞지 않습니다.', 'warn');
      return false;
    }
    setOcrStatus(`${tag} 성공 — ${applied.length}개 항목 자동 입력: ${applied.map(a => `${baseFieldName(a.field)} ${a.value}`).join(', ')}`, 'ok');
    return true;
  }

  function runDemoOcr() {
    const demoText = buildDemoOcrText(idx);
    setOcrStatus('데모 OCR 실행 — 샘플 텍스트를 현재 서식 항목에 자동 매핑합니다.');
    showOcrPreview('');
    showOcrRaw(demoText);
    const fields = FORMS[idx].slice(1);
    const updates = parseFieldValues(demoText, fields, { values: {} });
    if (!updates.length) {
      setOcrStatus('데모 매핑에 실패했습니다.', 'warn');
      return;
    }
    const values = {};
    updates.forEach(u => { values[u.field] = u.value; });
    applyOcrResult({ ok: true, raw_text: demoText, values }, '데모 OCR');
  }

  async function checkOcrServer() {
    const badge = $('ocr-server-badge');
    if (!badge) return;
    if (IS_STATIC_HOST) {
      badge.textContent = '웹 앱 모드 · 서버 OCR 없음';
      badge.className = 'pill local';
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
    $('btn-summary-all').onclick = showSummaryAll;
    $('btn-print-one').onclick = () => {
      document.body.classList.remove('printing-all');
      window.print();
    };
    $('btn-print-all').onclick = () => {
      buildPrintAll();
      document.body.classList.add('printing-all');
      window.print();
      setTimeout(() => document.body.classList.remove('printing-all'), 600);
    };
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

    // 서버 OCR 상태 점검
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
