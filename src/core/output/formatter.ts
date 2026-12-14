import { type WorkDriveItem } from '../../types/models.js';

export interface OutputOptions {
  json: boolean;
  color: boolean;
}

export function writeJson(value: unknown): void {
  process.stdout.write(`${safeJsonStringify(value)}\n`);
}

export function writeText(value: string): void {
  process.stdout.write(`${value}\n`);
}

export function writeError(value: string): void {
  process.stderr.write(`${value}\n`);
}

export function writeStatus(value: string): void {
  process.stderr.write(`${value}\n`);
}

export function renderItems(items: WorkDriveItem[], options: OutputOptions): void {
  if (options.json) {
    writeJson(items);
    return;
  }

  if (items.length === 0) {
    writeText('No items found.');
    return;
  }

  const color = createColorizer(options.color);
  const rows = items.map((item) => ({
    type: item.type === 'folder' ? color.blue('DIR') : color.green('FILE'),
    name: item.name,
    size: item.type === 'file' ? formatBytes(item.size ?? 0) : '-',
    modified: item.modifiedAt ?? '-',
    id: item.id
  }));

  const headers = ['TYPE', 'NAME', 'SIZE', 'MODIFIED', 'ID'] as const;
  const widths = {
    type: Math.max(...rows.map((row) => row.type.length), headers[0].length),
    name: Math.max(...rows.map((row) => row.name.length), headers[1].length),
    size: Math.max(...rows.map((row) => row.size.length), headers[2].length),
    modified: Math.max(...rows.map((row) => row.modified.length), headers[3].length),
    id: Math.max(...rows.map((row) => row.id.length), headers[4].length)
  };

  const headerLine = [
    headers[0].padEnd(widths.type),
    headers[1].padEnd(widths.name),
    headers[2].padEnd(widths.size),
    headers[3].padEnd(widths.modified),
    headers[4].padEnd(widths.id)
  ].join('  ');

  writeText(color.bold(headerLine));

  for (const row of rows) {
    writeText([
      row.type.padEnd(widths.type),
      row.name.padEnd(widths.name),
      row.size.padEnd(widths.size),
      row.modified.padEnd(widths.modified),
      row.id.padEnd(widths.id)
    ].join('  '));
  }
}

function createColorizer(enabled: boolean): {
  blue: (value: string) => string;
  green: (value: string) => string;
  bold: (value: string) => string;
} {
  const wrap = (open: string, close: string) => (value: string) => enabled ? `${open}${value}${close}` : value;
  return {
    blue: wrap('\u001B[34m', '\u001B[39m'),
    green: wrap('\u001B[32m', '\u001B[39m'),
    bold: wrap('\u001B[1m', '\u001B[22m')
  };
}

export function formatBytes(size: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let cursor = size;
  let unit = 0;

  while (cursor >= 1024 && unit < units.length - 1) {
    cursor /= 1024;
    unit += 1;
  }

  if (unit === 0) {
    return `${cursor} ${units[unit]}`;
  }

  return `${cursor.toFixed(1)} ${units[unit]}`;
}

export function safeJsonStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(
    value,
    (_key, currentValue) => {
      if (typeof currentValue === 'bigint') {
        return currentValue.toString();
      }

      if (currentValue instanceof Error) {
        return {
          name: currentValue.name,
          message: currentValue.message,
          stack: currentValue.stack
        };
      }

      if (currentValue && typeof currentValue === 'object') {
        if (seen.has(currentValue)) {
          return '[Circular]';
        }

        seen.add(currentValue);
      }

      return currentValue;
    },
    2
  );
}
