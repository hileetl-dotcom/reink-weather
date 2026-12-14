import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isSafeKindleHostToken } from '../kindle-controller.js';

/**
 * 解析 OpenSSH config 檔案文字並擷取所有可用的靜態 `Host` 別名（不含萬用字元、排除條件與私鑰細節）。
 * 僅回傳通過 `isSafeKindleHostToken` 驗證的純 alias / IP（依出現順序去重）。
 */
export function parseSshConfigHosts(content: string): string[] {
  const hosts: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    // 僅匹配 Host 指令（排除 HostName / HostKey 等）
    const match = trimmed.match(/^Host(?:\s+|=)(.+)$/i);
    if (!match) {
      continue;
    }

    const rawValues = match[1]!.replace(/\s+#.*$/, '').trim();
    if (!rawValues) {
      continue;
    }

    const tokens = rawValues.split(/\s+/);
    for (const rawToken of tokens) {
      const token = rawToken.replace(/^["']|["']$/g, '').trim();
      if (!token || token.startsWith('!') || token.includes('*') || token.includes('?')) {
        continue;
      }
      if (!isSafeKindleHostToken(token)) {
        continue;
      }
      if (!seen.has(token)) {
        seen.add(token);
        hosts.push(token);
      }
    }
  }

  return hosts;
}

/**
 * 唯讀掃描本機 `~/.ssh/config`（macOS / Linux / Windows `%USERPROFILE%\.ssh\config` 共用 `homedir()`）
 * 以取得建議的 SSH 主機別名。若檔案不存在或無權限，靜默回傳空陣列。
 */
export function discoverSshConfigHosts(configPath?: string): string[] {
  const resolvedPath =
    configPath?.trim() ||
    process.env.EINK_SSH_CONFIG_PATH?.trim() ||
    join(homedir(), '.ssh', 'config');

  try {
    const content = readFileSync(resolvedPath, 'utf8');
    return parseSshConfigHosts(content);
  } catch {
    return [];
  }
}
