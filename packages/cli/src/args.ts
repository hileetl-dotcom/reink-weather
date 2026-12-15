export type FlagValue = string | boolean;

export interface ParsedCliArgs {
  positionals: string[];
  flags: Record<string, FlagValue>;
}

const SHORT_FLAG_ALIASES: Record<string, string> = {
  h: 'help',
  v: 'version',
  p: 'port',
};

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags: Record<string, FlagValue> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const val = token.slice(eqIdx + 1);
        if (key) {
          flags[key] = val;
        }
      } else {
        const key = token.slice(2);
        if (!key) continue;
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }

    if (token.startsWith('-') && token.length === 2) {
      const shortKey = token.slice(1);
      const mapped = SHORT_FLAG_ALIASES[shortKey];
      if (mapped) {
        if (mapped === 'port') {
          const next = argv[i + 1];
          if (next !== undefined && !next.startsWith('-')) {
            flags[mapped] = next;
            i += 1;
          } else {
            flags[mapped] = true;
          }
        } else {
          flags[mapped] = true;
        }
        continue;
      }
    }

    positionals.push(token);
  }

  return { positionals, flags };
}

export function getStringFlag(flags: Record<string, FlagValue>, key: string): string | undefined {
  const raw = flags[key];
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function getBooleanFlag(flags: Record<string, FlagValue>, key: string): boolean {
  const raw = flags[key];
  if (raw === true) return true;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }
  return false;
}

export function getNumberFlag(flags: Record<string, FlagValue>, key: string): number | undefined {
  const raw = flags[key];
  if (raw === undefined || raw === false) {
    return undefined;
  }
  if (raw === true) {
    throw new Error(`參數 --${key} 需要提供數值`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`參數 --${key} 必須為數字，收到：${raw}`);
  }
  return n;
}
