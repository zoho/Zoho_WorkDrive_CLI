import { describe, expect, it } from 'vitest';
import {
  assertAllowedZohoUrl,
  DATA_CENTERS,
  DEFAULT_SCOPES,
  parseDataCenter,
  resolveEndpoints
} from '../../src/core/auth/datacenter.js';
import { ExitCode } from '../../src/core/errors.js';
import type { DataCenter } from '../../src/types/models.js';

describe('parseDataCenter', () => {
  it('normalizes supported data center codes', () => {
    expect(parseDataCenter('EU')).toBe('eu');
    expect(parseDataCenter(' jp ')).toBe('jp');
  });

  it('rejects unknown data center codes', () => {
    expect(() => parseDataCenter('uk')).toThrow("Invalid data center 'uk'");
  });
});

describe('resolveEndpoints', () => {
  it('maps each data center to the regional Zoho Accounts host', () => {
    expect(resolveEndpoints('eu').accountsBaseUrl).toBe('https://accounts.zoho.eu');
    expect(resolveEndpoints('jp').accountsBaseUrl).toBe('https://accounts.zoho.jp');
    expect(resolveEndpoints('ca').accountsBaseUrl).toBe('https://accounts.zohocloud.ca');
  });

  it('maps each data center to the regional Zoho API host', () => {
    expect(resolveEndpoints('us').apiBaseUrl).toBe('https://www.zohoapis.com/workdrive/api/v1');
    expect(resolveEndpoints('eu').apiBaseUrl).toBe('https://www.zohoapis.eu/workdrive/api/v1');
    expect(resolveEndpoints('jp').apiBaseUrl).toBe('https://www.zohoapis.jp/workdrive/api/v1');
  });
});

describe('datacenter edge cases', () => {
  it('parses and rejects', () => {
    expect(parseDataCenter(' EU ')).toBe('eu');
    expect(() => parseDataCenter('zz')).toThrow(/Invalid data center/);
  });

  it('resolves all and rejects unknown', () => {
    for (const dc of DATA_CENTERS) {
      expect(resolveEndpoints(dc).apiBaseUrl).toContain('workdrive');
    }
    expect(() => resolveEndpoints('zz' as DataCenter)).toThrow(/Unknown data center/);
  });
});

describe('DEFAULT_SCOPES', () => {
  it('uses the READ-only WorkDrive scope bundle for CLI login', () => {
    expect(DEFAULT_SCOPES).toContain('WorkDrive.team.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.team.admin.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.users.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.labels.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.datatemplates.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.groups.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.files.READ');
    expect(DEFAULT_SCOPES).toContain('ZohoFiles.files.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.files.sharing.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.collection.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.links.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.comments.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.workflows.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.workflowinstances.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.libraries.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.libraries.sharing.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.libraries.categories.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.teamfolders.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.teamfolders.admin.READ');
    expect(DEFAULT_SCOPES).toContain('WorkDrive.teamfolders.sharing.READ');
    expect(DEFAULT_SCOPES).toContain('ZohoSearch.securesearch.READ');

    const writeScopes = DEFAULT_SCOPES.filter((s) => /\.(CREATE|UPDATE|DELETE)$/.test(s));
    expect(writeScopes).toHaveLength(0);
  });
});

describe('assertAllowedZohoUrl', () => {
  it('allows the accounts and API host of every data center', () => {
    for (const dc of DATA_CENTERS) {
      const { accountsBaseUrl, apiBaseUrl } = resolveEndpoints(dc);
      expect(() => assertAllowedZohoUrl(accountsBaseUrl)).not.toThrow();
      expect(() => assertAllowedZohoUrl(apiBaseUrl)).not.toThrow();
    }
  });

  it.each([
    'download.zoho.com', 'download.zoho.eu', 'download.zoho.in', 'download.zoho.com.au',
    'download.zoho.jp', 'download.zohocloud.ca', 'download.zoho.sa', 'files.zoho.sa'
  ])('allows download host %s', (host) => {
    expect(() => assertAllowedZohoUrl(`https://${host}/x`)).not.toThrow();
  });

  it('allows the large-file upload host used by the stream/upload specs', () => {
    expect(() => assertAllowedZohoUrl('https://upload.zoho.com/workdrive-api/v1/stream/upload')).not.toThrow();
  });

  it.each([
    'http://www.zohoapis.com/x',
    'https://evil.com/x',
    'https://www.zohoapis.com.evil.com/x',
    'https://evilzohoapis.com/x',
    'https://zoho.com/x',
    'https://sub.accounts.zoho.com/x',
    'https://evil.zoho.com/x',
    'https://zoho.com.evil.com/x',
    'https://accounts.zoho.com.evil.com/x',
    'https://accounts.zoho.com.attacker.org/x',
    'https://upload.zoho.eu/x',
    'https://accounts.zoho.ca/x',
    'https://www.zohoapis.com@evil.com/x',
    'ftp://www.zohoapis.com/x',
    'not a url'
  ])('rejects %s', (url) => {
    expect(() => assertAllowedZohoUrl(url)).toThrowError(expect.objectContaining({ exitCode: ExitCode.UsageError }));
  });

  it('is case-insensitive on hostname', () => {
    expect(() => assertAllowedZohoUrl('https://WWW.ZohoAPIs.com/x')).not.toThrow();
  });
});
