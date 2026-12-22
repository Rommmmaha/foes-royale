// Playwright-core browser launcher with GPU attestation for the performance bench.
// Tries hardware ANGLE backends first (gl-egl, then Vulkan), verifies the renderer string via
// browser-level CDP SystemInfo.getInfo (or a WebGL probe fallback), and only then falls back to
// explicit SwiftShader software rendering. The returned backend label always says which path ran.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type LaunchOptions } from 'playwright-core';

export interface GpuRendererInfo {
  renderer: string;
  vendor: string;
  device: string;
  driver: string;
  source: 'cdp' | 'webgl' | 'none';
  featureStatus?: Record<string, string>;
}

export interface PerfBackendInfo {
  requested: 'hardware' | 'software';
  hardware: boolean;
  label: string;
  renderer: string;
  vendor: string;
  device: string;
  driver: string;
  source: GpuRendererInfo['source'];
  args: string[];
  browserVersion: string;
  fallbackFromHardware: boolean;
}

export interface PerfBrowser {
  browser: Browser;
  backend: PerfBackendInfo;
  close(): Promise<void>;
}

export interface LaunchPerfOptions {
  /** Force explicit SwiftShader software rendering (skip hardware attempts). */
  software?: boolean;
  headless?: boolean;
  executablePath?: string;
  extraArgs?: string[];
  timeoutMs?: number;
  /** Throw instead of falling back to SwiftShader when no hardware GPU verifies. */
  requireHardware?: boolean;
}

const BASE_ARGS = [
  '--no-sandbox',
  '--hide-scrollbars',
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio',
  '--disable-background-timer-throttling',
];

interface GpuAttempt {
  name: string;
  args: string[];
}

const HARDWARE_ATTEMPTS: readonly GpuAttempt[] = [
  { name: 'gl-egl', args: ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl-egl'] },
  { name: 'vulkan', args: ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan'] },
];

const SOFTWARE_ATTEMPT: GpuAttempt = {
  name: 'swiftshader',
  args: ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader'],
};

const SOFTWARE_RE = /swiftshader|swangle|llvmpipe|softpipe|software|swrast|basic render|mesa offscreen/i;

interface SystemInfoResult {
  gpu?: {
    devices?: Array<{
      vendorString?: string;
      deviceString?: string;
      driverVendor?: string;
      driverVersion?: string;
    }>;
    auxAttributes?: {
      glRenderer?: string;
      glVendor?: string;
      glVersion?: string;
      featureStatus?: Record<string, string>;
    };
  };
}

function resolveExecutable(explicit?: string): string | undefined {
  if (explicit) return explicit;
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  try {
    const fromPlaywright = chromium.executablePath();
    if (fromPlaywright && fs.existsSync(fromPlaywright)) return fromPlaywright;
  } catch { /* resolution failed; search below */ }
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    const entries = fs.readdirSync(cache)
      .filter((name) => name.startsWith('chromium-'))
      .toSorted()
      .reverse();
    for (const dir of entries) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const candidate = path.join(cache, dir, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch { /* no cache directory */ }
  return undefined;
}

/** Read the unmasked GPU renderer stack via browser-level CDP, falling back to WebGL. */
export async function detectGpuRenderer(browser: Browser): Promise<GpuRendererInfo> {
  try {
    const session = await browser.newBrowserCDPSession();
    try {
      const info = await session.send('SystemInfo.getInfo') as SystemInfoResult;
      const dev = info.gpu?.devices?.[0];
      const aux = info.gpu?.auxAttributes;
      const str = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
      const device = str(dev?.deviceString);
      const renderer = str(aux?.glRenderer) || device;
      const vendor = str(aux?.glVendor) || str(dev?.vendorString);
      const driver = [str(dev?.driverVendor), str(dev?.driverVersion)].filter(Boolean).join(' ');
      if (renderer || device || vendor) {
        const result: GpuRendererInfo = { renderer, vendor, device, driver, source: 'cdp' };
        if (aux?.featureStatus) result.featureStatus = aux.featureStatus;
        return result;
      }
    } finally {
      await session.detach().catch(() => {});
    }
  } catch { /* CDP SystemInfo unavailable; try WebGL below */ }

  let page: Awaited<ReturnType<Browser['newPage']>> | null = null;
  try {
    page = await browser.newPage();
    const gl = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!ctx) return null;
      const ext = ctx.getExtension('WEBGL_debug_renderer_info') as {
        UNMASKED_RENDERER_WEBGL: number;
        UNMASKED_VENDOR_WEBGL: number;
      } | null;
      const renderer = ext
        ? String(ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '')
        : String(ctx.getParameter(ctx.RENDERER) ?? '');
      const vendor = ext
        ? String(ctx.getParameter(ext.UNMASKED_VENDOR_WEBGL) ?? '')
        : String(ctx.getParameter(ctx.VENDOR) ?? '');
      return { renderer, vendor };
    });
    if (gl && (gl.renderer || gl.vendor)) {
      return { renderer: gl.renderer, vendor: gl.vendor, device: gl.renderer, driver: '', source: 'webgl' };
    }
  } catch { /* WebGL probe unavailable */ } finally {
    if (page) await page.close().catch(() => {});
  }
  return { renderer: '', vendor: '', device: '', driver: '', source: 'none' };
}

export function looksSoftwareRenderer(info: Pick<GpuRendererInfo, 'renderer' | 'vendor' | 'device' | 'driver'>): boolean {
  return SOFTWARE_RE.test(`${info.renderer} ${info.vendor} ${info.device} ${info.driver}`);
}

async function launchAttempt(
  attempt: GpuAttempt, options: LaunchPerfOptions, executablePath: string | undefined,
): Promise<{ browser: Browser; info: GpuRendererInfo }> {
  const args = [...BASE_ARGS, ...attempt.args, ...(options.extraArgs ?? [])];
  const launchOptions: LaunchOptions = {
    headless: options.headless ?? true,
    args,
    timeout: options.timeoutMs ?? 20_000,
  };
  if (executablePath) launchOptions.executablePath = executablePath;
  const browser = await chromium.launch(launchOptions);
  try {
    const info = await detectGpuRenderer(browser);
    return { browser, info };
  } catch (err) {
    await browser.close().catch(() => {});
    throw err;
  }
}

function makeBackend(
  requested: 'hardware' | 'software', attempt: GpuAttempt, info: GpuRendererInfo,
  browser: Browser, args: string[], fallback: boolean,
): PerfBackendInfo {
  const verified = info.source !== 'none';
  const software = looksSoftwareRenderer(info);
  let label: string;
  if (requested === 'hardware') label = `hardware:${attempt.name}`;
  else if (software) label = `software:${attempt.name}`;
  else if (verified) label = `software:${attempt.name} (detected:${info.renderer || 'unknown'})`;
  else label = `software:${attempt.name}:unverified`;
  return {
    requested,
    hardware: requested === 'hardware',
    label,
    renderer: info.renderer,
    vendor: info.vendor,
    device: info.device,
    driver: info.driver,
    source: info.source,
    args,
    browserVersion: browser.version(),
    fallbackFromHardware: fallback,
  };
}

/**
 * Launch Chromium for benchmarking. Hardware is requested and verified first; when it cannot
 * be verified the browser is relaunched with explicit SwiftShader and labelled accordingly.
 * Always call close() (or use the returned backend before closing).
 */
export async function launchPerfBrowser(options: LaunchPerfOptions = {}): Promise<PerfBrowser> {
  const executablePath = resolveExecutable(options.executablePath);
  const failures: string[] = [];

  if (options.software) {
    try {
      const { browser, info } = await launchAttempt(SOFTWARE_ATTEMPT, options, executablePath);
      const args = [...SOFTWARE_ATTEMPT.args];
      const backend = makeBackend('software', SOFTWARE_ATTEMPT, info, browser, args, false);
      return {
        browser,
        backend,
        close: async () => { await browser.close().catch(() => {}); },
      };
    } catch (err) {
      failures.push(`software:${SOFTWARE_ATTEMPT.name}: ${err instanceof Error ? err.message : String(err)}`);
      throw new Error(`perf browser launch failed: ${failures.join(' | ')}`);
    }
  }

  for (const attempt of HARDWARE_ATTEMPTS) {
    try {
      const { browser, info } = await launchAttempt(attempt, options, executablePath);
      const verifiedHardware = info.source !== 'none' && !looksSoftwareRenderer(info);
      if (verifiedHardware) {
        const args = [...attempt.args];
        // launchAttempt already spread extraArgs; report only the GPU-related args.
        const backend = makeBackend('hardware', attempt, info, browser, args, false);
        return {
          browser,
          backend,
          close: async () => { await browser.close().catch(() => {}); },
        };
      }
      failures.push(
        `hardware:${attempt.name}: ${info.source === 'none' ? 'renderer unverified' : `software renderer (${info.renderer || info.device || 'unknown'})`}`,
      );
      await browser.close().catch(() => {});
    } catch (err) {
      failures.push(`hardware:${attempt.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (options.requireHardware) {
    throw new Error(`no verified hardware GPU backend (${failures.join(' | ')})`);
  }
  // Force SwiftShader even if the hardware flags were ignored above.
  const forceSoftware = { ...options, software: true };
  try {
    const { browser, info } = await launchAttempt(SOFTWARE_ATTEMPT, forceSoftware, executablePath);
    const args = [...SOFTWARE_ATTEMPT.args];
    const backend = makeBackend('software', SOFTWARE_ATTEMPT, info, browser, args, true);
    return {
      browser,
      backend,
      close: async () => { await browser.close().catch(() => {}); },
    };
  } catch (err) {
    failures.push(`software:${SOFTWARE_ATTEMPT.name}: ${err instanceof Error ? err.message : String(err)}`);
    throw new Error(`perf browser launch failed: ${failures.join(' | ')}`);
  }
}
