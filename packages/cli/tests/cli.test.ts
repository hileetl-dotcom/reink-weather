import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getBooleanFlag,
  getNumberFlag,
  getStringFlag,
  parseCliArgs,
} from '../src/args.js';
import { runCli } from '../src/cli.js';
import {
  applyFallbackFontEnv,
  readPackageVersion,
  resolveBundledAssets,
  resolveCliDatabasePath,
  resolveCliEnvFiles,
  resolveCliRuntimePaths,
  resolvePackageRoot,
  resolveUserDataDir,
} from '../src/paths.js';

describe('CLI argument parsing', () => {
  it('parses subcommands, long flags, equals flags, short aliases, and boolean flags', () => {
    const parsed = parseCliArgs([
      'standalone',
      'deploy',
      '--driver',
      'kindle',
      '--host=kindle-usb',
      '--no-autostart',
      '-p',
      '4000',
      '-h',
    ]);

    expect(parsed.positionals).toEqual(['standalone', 'deploy']);
    expect(getStringFlag(parsed.flags, 'driver')).toBe('kindle');
    expect(getStringFlag(parsed.flags, 'host')).toBe('kindle-usb');
    expect(getBooleanFlag(parsed.flags, 'no-autostart')).toBe(true);
    expect(getNumberFlag(parsed.flags, 'port')).toBe(4000);
    expect(getBooleanFlag(parsed.flags, 'help')).toBe(true);
  });

  it('throws on invalid numeric flag values', () => {
    const parsed = parseCliArgs(['start', '--port', 'abc']);
    expect(() => getNumberFlag(parsed.flags, 'port')).toThrow(/必須為數字/);
  });

  it('treats tokens after -- as positionals', () => {
    const parsed = parseCliArgs(['standalone', '--', '--not-a-flag']);
    expect(parsed.positionals).toEqual(['standalone', '--not-a-flag']);
    expect(parsed.flags).toEqual({});
  });
});

describe('CLI runtime path & asset resolution', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves persistent user dataDir and SQLite path with expected precedence', () => {
    const homeDir = '/Users/example';
    const cwd = '/tmp/work';

    expect(resolveUserDataDir({ homeDir, cwd, env: {} })).toBe(join(homeDir, '.reink-weather'));
    expect(resolveUserDataDir({ homeDir, cwd, env: { REINK_DATA_DIR: '~/custom-reink' } })).toBe(
      resolve(homeDir, 'custom-reink'),
    );
    expect(
      resolveUserDataDir({
        homeDir,
        cwd,
        env: { REINK_DATA_DIR: '~/env-dir' },
        explicitDataDir: './local-data',
      }),
    ).toBe(resolve(cwd, './local-data'));

    const dataDir = join(homeDir, '.reink-weather');
    expect(resolveCliDatabasePath({ dataDir, cwd, env: {} })).toBe(join(dataDir, 'weather.sqlite'));
    expect(resolveCliDatabasePath({ dataDir, cwd, env: { DATABASE_PATH: ':memory:' } })).toBe(
      ':memory:',
    );
    expect(
      resolveCliDatabasePath({
        dataDir,
        cwd,
        env: { DATABASE_PATH: '/var/db.sqlite' },
        explicitDbPath: './override.sqlite',
      }),
    ).toBe(resolve(cwd, './override.sqlite'));
  });

  it('deduplicates envFiles in priority order', () => {
    const files = resolveCliEnvFiles({
      explicitEnvFile: './custom.env',
      dataDir: '/tmp/work',
      cwd: '/tmp/work',
    });
    expect(files).toEqual([resolve('/tmp/work', 'custom.env'), resolve('/tmp/work', '.env')]);
  });

  it('prefers bundled assets inside packageRoot when present', () => {
    const fakePkg = mkdtempSync(join(tmpdir(), 'reink-cli-pkg-'));
    tempDirs.push(fakePkg);

    mkdirSync(join(fakePkg, 'assets', 'web'), { recursive: true });
    writeFileSync(join(fakePkg, 'assets', 'web', 'index.html'), '<html></html>');
    mkdirSync(join(fakePkg, 'assets', 'standalone', 'fonts'), { recursive: true });
    writeFileSync(
      join(fakePkg, 'assets', 'standalone', 'fonts', 'NotoSansCJKtc-Subset-Medium.otf'),
      'font',
    );
    mkdirSync(join(fakePkg, 'assets', 'standalone', 'udev'), { recursive: true });
    writeFileSync(join(fakePkg, 'assets', 'standalone', 'reink-standalone'), 'elf');

    const assets = resolveBundledAssets(fakePkg, {});
    expect(assets.webDistDir).toBe(join(fakePkg, 'assets', 'web'));
    expect(assets.standaloneAssets.binaryPath).toBe(
      join(fakePkg, 'assets', 'standalone', 'reink-standalone'),
    );
    expect(assets.standaloneAssets.fontsDir).toBe(join(fakePkg, 'assets', 'standalone', 'fonts'));
    expect(assets.standaloneAssets.udevDir).toBe(join(fakePkg, 'assets', 'standalone', 'udev'));
    expect(assets.bundledFontFiles).toEqual([
      join(fakePkg, 'assets', 'standalone', 'fonts', 'NotoSansCJKtc-Subset-Medium.otf'),
    ]);

    const runtime = resolveCliRuntimePaths({
      packageRoot: fakePkg,
      homeDir: fakePkg,
      cwd: fakePkg,
      env: {},
    });
    expect(runtime.databasePath).toBe(join(fakePkg, '.reink-weather', 'weather.sqlite'));
  });

  it('sets REINK_FALLBACK_FONT_FILES without clobbering user override', () => {
    const env: Record<string, string | undefined> = {};
    applyFallbackFontEnv(['/a/m.otf', '/a/b.otf'], env);
    expect(env.REINK_FALLBACK_FONT_FILES).toBe('/a/m.otf,/a/b.otf');

    applyFallbackFontEnv(['/other/m.otf'], env);
    expect(env.REINK_FALLBACK_FONT_FILES).toBe('/a/m.otf,/a/b.otf');
  });
});

describe('CLI dispatcher', () => {
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('prints version for --version and usage for help commands', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const expectedVersion = readPackageVersion();

    await runCli(['--version']);
    expect(logSpy).toHaveBeenCalledWith(expectedVersion);

    logSpy.mockClear();
    await runCli(['--help']);
    expect(logSpy.mock.calls[0]?.[0]).toContain('npx reink-weather');

    logSpy.mockClear();
    await runCli(['standalone', '--help']);
    expect(logSpy.mock.calls[0]?.[0]).toContain('reink-weather standalone');

    logSpy.mockClear();
    await runCli(['kindle', '--help']);
    expect(logSpy.mock.calls[0]?.[0]).toContain('reink-weather kindle');
  });

  it('sets exitCode=1 on unknown top-level command', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await runCli(['no-such-cmd']);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('未知指令'));
    expect(process.exitCode).toBe(1);
  });
});

describe('Bundled CLI executable smoke test', () => {
  const packageRoot = resolvePackageRoot();
  const binPath = join(packageRoot, 'bin', 'reink-weather.js');
  const distPath = join(packageRoot, 'dist', 'cli.js');
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!existsSync(distPath))('runs --version, --help, and boots bundled server with persistent SQLite', async () => {
    const verRes = spawnSync(process.execPath, [binPath, '--version'], { encoding: 'utf8' });
    expect(verRes.status).toBe(0);
    expect(verRes.stdout.trim()).toBe(readPackageVersion(packageRoot));

    const helpRes = spawnSync(process.execPath, [binPath, 'standalone', '--help'], {
      encoding: 'utf8',
    });
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('reink-weather standalone');

    const dataDir = mkdtempSync(join(tmpdir(), 'reink-cli-run-'));
    tempDirs.push(dataDir);

    const child = spawn(
      process.execPath,
      [binPath, 'start', '--host', '127.0.0.1', '--port', '0', '--data-dir', dataDir],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, CWA_API_KEY: '' },
      },
    );

    try {
      const bootOutput = await new Promise<string>((resolveBoot, rejectBoot) => {
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
          rejectBoot(new Error(`Server did not start in time. stdout=${stdout} stderr=${stderr}`));
        }, 10_000);

        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8');
          if (stdout.includes('Standalone ARMv7 執行檔：')) {
            clearTimeout(timer);
            resolveBoot(stdout);
          }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        child.on('exit', (code) => {
          clearTimeout(timer);
          rejectBoot(new Error(`Server exited early (${code}). stdout=${stdout} stderr=${stderr}`));
        });
      });

      expect(bootOutput).toMatch(/listening on http:\/\/localhost:\d+/);
      expect(bootOutput).toContain('web: enabled (');
      expect(bootOutput).toContain(join(dataDir, 'weather.sqlite'));
      expect(existsSync(join(dataDir, 'weather.sqlite'))).toBe(true);
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((resolveExit) => {
        child.once('exit', () => resolveExit());
        setTimeout(() => {
          child.kill('SIGKILL');
          resolveExit();
        }, 3_000);
      });
    }
  });
});
