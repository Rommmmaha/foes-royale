// Shared helpers for the Playwright browser E2E scripts.
// Run against a local `bun run dev` (http://127.0.0.1:8787) or any deployed BASE URL.

import { chromium, type Browser } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BASE = (process.env.BASE ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
/** Where screenshots are written (defaults to <tmpdir>/foes-royale-e2e). */
export const SHOTS_DIR = process.env.E2E_SHOTS ?? path.join(os.tmpdir(), 'foes-royale-e2e');

/**
 * Launch headless Chromium. Set CHROME_PATH to use a specific browser binary; otherwise
 * Playwright's own installed Chromium is used (`bunx playwright-core install chromium`).
 */
export async function launchBrowser(): Promise<Browser> {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  return chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
  });
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
