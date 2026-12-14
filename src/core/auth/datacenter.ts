import { CliError, ExitCode } from '../errors.js';
import { type DataCenter } from '../../types/models.js';

export const DATA_CENTERS = ['us', 'eu', 'in', 'au', 'jp', 'ca', 'sa'] as const satisfies readonly DataCenter[];

export function parseDataCenter(value: string): DataCenter {
  const normalized = value.trim().toLowerCase();
  if ((DATA_CENTERS as readonly string[]).includes(normalized)) {
    return normalized as DataCenter;
  }

  throw new CliError(
    `Invalid data center '${value}'. Expected one of: ${DATA_CENTERS.join(', ')}.`,
    ExitCode.UsageError
  );
}

export interface DataCenterEndpoints {
  accountsBaseUrl: string;
  apiBaseUrl: string;
}

const MAP: Record<DataCenter, DataCenterEndpoints> = {
  us: {
    accountsBaseUrl: 'https://accounts.zoho.com',
    apiBaseUrl: 'https://www.zohoapis.com/workdrive/api/v1'
  },
  eu: {
    accountsBaseUrl: 'https://accounts.zoho.eu',
    apiBaseUrl: 'https://www.zohoapis.eu/workdrive/api/v1'
  },
  in: {
    accountsBaseUrl: 'https://accounts.zoho.in',
    apiBaseUrl: 'https://www.zohoapis.in/workdrive/api/v1'
  },
  au: {
    accountsBaseUrl: 'https://accounts.zoho.com.au',
    apiBaseUrl: 'https://www.zohoapis.com.au/workdrive/api/v1'
  },
  jp: {
    accountsBaseUrl: 'https://accounts.zoho.jp',
    apiBaseUrl: 'https://www.zohoapis.jp/workdrive/api/v1'
  },
  ca: {
    accountsBaseUrl: 'https://accounts.zohocloud.ca',
    apiBaseUrl: 'https://www.zohoapis.ca/workdrive/api/v1'
  },
  sa: {
    accountsBaseUrl: 'https://accounts.zoho.sa',
    apiBaseUrl: 'https://www.zohoapis.sa/workdrive/api/v1'
  }
};

export const DEFAULT_SCOPES = [
  'WorkDrive.team.READ',
  'WorkDrive.team.admin.READ',
  'WorkDrive.users.READ',
  'WorkDrive.labels.READ',
  'WorkDrive.datatemplates.READ',
  'WorkDrive.groups.READ',
  'WorkDrive.files.READ',
  'ZohoFiles.files.READ',
  'WorkDrive.files.sharing.READ',
  'WorkDrive.collection.READ',
  'WorkDrive.links.READ',
  'WorkDrive.comments.READ',
  'WorkDrive.workflows.READ',
  'WorkDrive.workflowinstances.READ',
  'WorkDrive.libraries.READ',
  'WorkDrive.libraries.sharing.READ',
  'WorkDrive.libraries.categories.READ',
  'WorkDrive.teamfolders.READ',
  'WorkDrive.teamfolders.admin.READ',
  'WorkDrive.teamfolders.sharing.READ',
  'ZohoSearch.securesearch.READ'
];

export function resolveEndpoints(dc: DataCenter): DataCenterEndpoints {
  const defaults = MAP[dc];
  if (!defaults) {
    throw new CliError(`Unknown data center '${dc}'.`, ExitCode.UsageError);
  }

  return defaults;
}

const ALLOWED_ZOHO_HOST =
  /^(?:(?:accounts|download)\.zoho\.(?:com|eu|in|com\.au|jp)|(?:accounts|download)\.zohocloud\.ca|(?:accounts|download|files)\.zoho\.sa|upload\.zoho\.com|www\.zohoapis\.(?:com|eu|in|com\.au|jp|ca|sa))$/;

export function assertAllowedZohoUrl(rawUrl: string): URL {
  const url = URL.canParse(rawUrl) ? new URL(rawUrl) : undefined;
  if (url?.protocol !== 'https:' || !ALLOWED_ZOHO_HOST.test(url.hostname)) {
    throw new CliError(`Refusing to send credentials to '${url?.host ?? rawUrl}': not an allowed HTTPS Zoho host.`, ExitCode.UsageError);
  }
  return url;
}
