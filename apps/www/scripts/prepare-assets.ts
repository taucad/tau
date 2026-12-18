import { cp, mkdir } from 'node:fs/promises';

const output = new URL(
  process.argv.includes('--dev') ? '../../../out/www-public/_www/assets/' : '../build/client/_www/assets/',
  import.meta.url,
);
await mkdir(output, { recursive: true });
await cp(new URL('../public/', import.meta.url), output, { recursive: true });
