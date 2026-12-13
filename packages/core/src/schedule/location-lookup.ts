import {
  TAIWAN_LOCATIONS,
  normalizeTaiwanCountyName,
  type LocationRef,
  type ScheduleEvent,
} from '@weather/shared';

const ROAD_SUFFIX_RE = /^(?:[路街段巷弄]|大道)/;

/**
 * 建立去重後的地點查詢目錄：
 * - 先加入自訂 locations（預設為台灣 22 縣市 + 368 鄉鎮市區），再補入額外地點（如 defaultLocation）。
 * - 同 id 以先出現者為準。
 */
export function buildLocationCatalog(
  locations: readonly LocationRef[] = TAIWAN_LOCATIONS,
  extraLocations: readonly LocationRef[] = [],
): LocationRef[] {
  const seen = new Set<string>();
  const catalog: LocationRef[] = [];

  for (const location of [...locations, ...extraLocations]) {
    if (seen.has(location.id)) {
      continue;
    }
    seen.add(location.id);
    catalog.push(location);
  }

  return catalog;
}

function stripCountySuffix(normalizedCounty: string): string {
  if (
    normalizedCounty.length > 2 &&
    (normalizedCounty.endsWith('市') || normalizedCounty.endsWith('縣'))
  ) {
    return normalizedCounty.slice(0, -1);
  }
  return normalizedCounty;
}

function stripTownshipSuffix(normalizedTownship: string): string {
  if (
    normalizedTownship.length >= 3 &&
    (normalizedTownship.endsWith('區') ||
      normalizedTownship.endsWith('鄉') ||
      normalizedTownship.endsWith('鎮') ||
      normalizedTownship.endsWith('市'))
  ) {
    return normalizedTownship.slice(0, -1);
  }
  return normalizedTownship;
}

function hasNonRoadMatch(text: string, token: string): boolean {
  let fromIndex = 0;
  while (fromIndex < text.length) {
    const idx = text.indexOf(token, fromIndex);
    if (idx === -1) {
      return false;
    }
    const after = text.slice(idx + token.length);
    if (!ROAD_SUFFIX_RE.test(after)) {
      return true;
    }
    fromIndex = idx + 1;
  }
  return false;
}

/**
 * 從自由文字（如 Google Calendar 地點欄「台北市大安區信義路」、「板橋高鐵站」、「高雄左營高鐵站」、「台中高鐵站」）
 * 解析出對應的標準 LocationRef，自動處理「台 → 臺」標準化。
 *
 * 比對優先順序：
 * 1. 完全符合 id、標準化完整 name、或（限縣市層級）標準化 county
 * 2. 文字包含完整鄉鎮 name（如「臺北市大安區」），或包含「縣市（含無歧義簡稱）＋該縣市內鄉鎮（含無路名歧義簡稱）」（如「台北信義威秀」、「高雄左營」）
 * 3. 文字包含全台無歧義之完整鄉鎮市區名（如「板橋區」；重複名如「大安區」、「東區」須帶縣市才比對）
 * 4. 文字包含全台無歧義之鄉鎮簡稱（長度 >= 2、排除與縣市同名及路名後綴如「信義路」，如「板橋高鐵站」→ 新北市板橋區）
 * 5. 文字包含完整縣市名稱（限縣市層級，如「臺北市市政府」→ 臺北市）
 * 6. 無歧義縣市簡稱比對（如「臺中」→ 臺中市；「新竹」／「嘉義」因市縣同名具歧義，須明確標示市或縣）
 */
export function resolveLocationFromText(
  rawText: string,
  catalog: readonly LocationRef[] = TAIWAN_LOCATIONS,
): LocationRef | undefined {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  const normalized = normalizeTaiwanCountyName(trimmed);
  const compact = normalized.replaceAll(/\s+/g, '');

  const countyEntries: LocationRef[] = [];
  const townshipEntries: LocationRef[] = [];

  for (const location of catalog) {
    if (location.township && location.township.trim().length > 0) {
      townshipEntries.push(location);
    } else {
      countyEntries.push(location);
    }
  }

  // 1. Exact match by id, normalized name, or county-level normalized county
  for (const location of catalog) {
    const normName = normalizeTaiwanCountyName(location.name).replaceAll(/\s+/g, '');
    if (location.id === trimmed || normName === compact) {
      return location;
    }
    if (!location.township && normalizeTaiwanCountyName(location.county) === compact) {
      return location;
    }
  }

  // 2a. Longest substring match of full township name (e.g. "臺北市大安區", "新北市板橋區")
  const fullTownshipNameCandidates = townshipEntries
    .map((location) => ({
      token: normalizeTaiwanCountyName(location.name).replaceAll(/\s+/g, ''),
      location,
    }))
    .filter((entry) => entry.token.length > 0)
    .sort((a, b) => b.token.length - a.token.length);

  for (const candidate of fullTownshipNameCandidates) {
    if (compact.includes(candidate.token)) {
      return candidate.location;
    }
  }

  // Prepare county stem uniqueness table for both Tier 2b and Tier 6
  const countyNamesSet = new Set<string>();
  const countyStemCounts = new Map<string, number>();
  const countyStemToCounty = new Map<string, string>();
  const countyStemToEntry = new Map<string, LocationRef>();

  for (const location of catalog) {
    const normCounty = normalizeTaiwanCountyName(location.county);
    if (!countyNamesSet.has(normCounty)) {
      countyNamesSet.add(normCounty);
      const stem = stripCountySuffix(normCounty);
      if (stem.length >= 2 && stem !== normCounty) {
        countyStemCounts.set(stem, (countyStemCounts.get(stem) ?? 0) + 1);
        countyStemToCounty.set(stem, normCounty);
      }
    }
    if (!location.township) {
      const normCounty = normalizeTaiwanCountyName(location.county);
      const stem = stripCountySuffix(normCounty);
      if (stem.length >= 2 && stem !== normCounty) {
        countyStemToEntry.set(stem, location);
      }
    }
  }

  // Detect explicitly mentioned county (full name or unambiguous stem)
  let mentionedCounty: string | undefined;
  const sortedCountyNames = Array.from(countyNamesSet).sort((a, b) => b.length - a.length);
  for (const countyName of sortedCountyNames) {
    if (compact.includes(countyName)) {
      mentionedCounty = countyName;
      break;
    }
  }
  if (!mentionedCounty) {
    const uniqueCountyStems = Array.from(countyStemCounts.entries())
      .filter(([, count]) => count === 1)
      .map(([stem]) => stem)
      .sort((a, b) => b.length - a.length);
    for (const stem of uniqueCountyStems) {
      if (compact.includes(stem)) {
        mentionedCounty = countyStemToCounty.get(stem);
        break;
      }
    }
  }

  // 2b. County context + township inside that county (full township name first, then safe stem)
  if (mentionedCounty && townshipEntries.length > 0) {
    const countyStem = stripCountySuffix(mentionedCounty);
    const inCounty = townshipEntries.filter(
      (location) => normalizeTaiwanCountyName(location.county) === mentionedCounty,
    );

    const fullInCounty = inCounty
      .map((location) => ({
        token: normalizeTaiwanCountyName(location.township!),
        location,
      }))
      .sort((a, b) => b.token.length - a.token.length);

    for (const candidate of fullInCounty) {
      if (compact.includes(candidate.token)) {
        return candidate.location;
      }
    }

    const stemInCounty = inCounty
      .map((location) => {
        const normTownship = normalizeTaiwanCountyName(location.township!);
        const stem = stripTownshipSuffix(normTownship);
        return { stem, normTownship, location };
      })
      .filter(
        (entry) =>
          entry.stem.length >= 2 &&
          entry.stem !== entry.normTownship &&
          entry.stem !== countyStem,
      )
      .sort((a, b) => b.stem.length - a.stem.length);

    for (const candidate of stemInCounty) {
      if (hasNonRoadMatch(compact, candidate.stem)) {
        return candidate.location;
      }
    }
  }

  // 3. Unambiguous standalone full township name (e.g. "板橋區", "左營區")
  if (townshipEntries.length > 0) {
    const fullTownshipCounts = new Map<string, number>();
    const fullTownshipList: Array<{ token: string; location: LocationRef }> = [];

    for (const location of townshipEntries) {
      const token = normalizeTaiwanCountyName(location.township!);
      fullTownshipCounts.set(token, (fullTownshipCounts.get(token) ?? 0) + 1);
      fullTownshipList.push({ token, location });
    }

    const uniqueFullTownships = fullTownshipList
      .filter((entry) => fullTownshipCounts.get(entry.token) === 1)
      .sort((a, b) => b.token.length - a.token.length);

    for (const candidate of uniqueFullTownships) {
      if (compact.includes(candidate.token)) {
        return candidate.location;
      }
    }

    // 4. Unambiguous standalone township stem (len >= 2, no county collision, no road suffix)
    const blockedCountyTokens = new Set<string>([
      ...countyNamesSet,
      ...countyStemCounts.keys(),
    ]);
    const townshipStemCounts = new Map<string, number>();
    const townshipStemList: Array<{ stem: string; location: LocationRef }> = [];

    for (const location of townshipEntries) {
      const normTownship = normalizeTaiwanCountyName(location.township!);
      const stem = stripTownshipSuffix(normTownship);
      if (stem.length >= 2 && stem !== normTownship && !blockedCountyTokens.has(stem)) {
        townshipStemCounts.set(stem, (townshipStemCounts.get(stem) ?? 0) + 1);
        townshipStemList.push({ stem, location });
      }
    }

    const uniqueTownshipStems = townshipStemList
      .filter((entry) => townshipStemCounts.get(entry.stem) === 1)
      .sort((a, b) => b.stem.length - a.stem.length);

    for (const candidate of uniqueTownshipStems) {
      if (hasNonRoadMatch(compact, candidate.stem)) {
        return candidate.location;
      }
    }
  }

  // 5. Longest substring match of full county name (county-level entries only)
  const countyFullCandidates: Array<{ token: string; location: LocationRef }> = [];
  for (const location of countyEntries) {
    const normName = normalizeTaiwanCountyName(location.name).replaceAll(/\s+/g, '');
    const normCounty = normalizeTaiwanCountyName(location.county);
    if (normName.length > 0) {
      countyFullCandidates.push({ token: normName, location });
    }
    if (normCounty.length > 0 && normCounty !== normName) {
      countyFullCandidates.push({ token: normCounty, location });
    }
  }
  countyFullCandidates.sort((a, b) => b.token.length - a.token.length);

  for (const candidate of countyFullCandidates) {
    if (compact.includes(candidate.token)) {
      return candidate.location;
    }
  }

  // 6. Unambiguous county stem match (e.g. "臺北" -> 臺北市, excluding ambiguous "新竹" / "嘉義")
  const uniqueCountyStemEntries = Array.from(countyStemCounts.entries())
    .filter(([stem, count]) => count === 1 && countyStemToEntry.has(stem))
    .map(([stem]) => ({ stem, location: countyStemToEntry.get(stem)! }))
    .sort((a, b) => b.stem.length - a.stem.length);

  for (const entry of uniqueCountyStemEntries) {
    if (compact.includes(entry.stem)) {
      return entry.location;
    }
  }

  return undefined;
}

/**
 * 解析單筆行程的對應地點：
 * 1. 優先以 locationId 精準查找
 * 2. 若 locationId 未設定或查無此 ID，回退嘗試解析 rawLocationText
 */
export function resolveEventLocation(
  event: Pick<ScheduleEvent, 'locationId' | 'rawLocationText'>,
  catalog: readonly LocationRef[] = TAIWAN_LOCATIONS,
): LocationRef | undefined {
  if (event.locationId) {
    const trimmedId = event.locationId.trim();
    if (trimmedId.length > 0) {
      const matchedById = catalog.find((location) => location.id === trimmedId);
      if (matchedById) {
        return matchedById;
      }
    }
  }

  if (event.rawLocationText) {
    return resolveLocationFromText(event.rawLocationText, catalog);
  }

  return undefined;
}
