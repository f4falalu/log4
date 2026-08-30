import { test as setup } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { login } from './helpers/login';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const STORAGE_STATE = path.join(HERE, '.auth', 'admin.json');

const EMAIL = process.env.E2E_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;

setup('authenticate', async ({ page }) => {
  setup.skip(
    !EMAIL || !PASSWORD,
    'E2E_EMAIL / E2E_PASSWORD not set — authenticated specs will be skipped.',
  );

  await login(page, EMAIL!, PASSWORD!);

  fs.mkdirSync(path.dirname(STORAGE_STATE), { recursive: true });
  await page.context().storageState({ path: STORAGE_STATE });
});
