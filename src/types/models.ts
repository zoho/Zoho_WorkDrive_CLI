export type DataCenter = 'us' | 'eu' | 'in' | 'au' | 'jp' | 'ca' | 'sa';

export interface WorkDriveProfile {
  name: string;
  dc: DataCenter;
  scopes: string[];
  refreshTokenRef: string;
}

export interface WorkDriveConfig {
  defaultProfile?: string | undefined;
  profiles: WorkDriveProfile[];
}

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  tokenType: string;
  scope?: string | undefined;
}

export interface RuntimeOptions {
  profile?: string | undefined;
  compact?: boolean | undefined;
  json?: boolean | undefined;
  raw?: boolean | undefined;
  verbose?: boolean | undefined;
  color?: boolean | undefined;
  dryRun?: boolean | undefined;
}

export interface WorkDriveItem {
  id: string;
  name: string;
  type: 'file' | 'folder';
  parentId?: string | undefined;
  size?: number | undefined;
  modifiedAt?: string | undefined;
  downloadUrl?: string | undefined;
}

export interface SearchResult {
  items: WorkDriveItem[];
  nextPageToken?: string | undefined;
}

export interface ShareLink {
  id: string;
  url: string;
  role?: string | undefined;
}

export interface SharingRecord {
  shareId: string;
  resourceId?: string | undefined;
  sharedType?: string | undefined;
  roleId?: number | undefined;
  shareTo?: string | undefined;
  emailId?: string | undefined;
  sharedStatus?: string | undefined;
  expirationDate?: string | undefined;
  permalink?: string | undefined;
  sharedBy?: string | undefined;
  sharedTime?: string | undefined;
}

export interface ZipDownloadRequest {
  progressId: string;
  raw: unknown;
}

export interface ZipDownloadProgress {
  progressId: string;
  ready: boolean;
  status?: string | undefined;
  percent?: number | undefined;
  downloadUrl?: string | undefined;
  fileName?: string | undefined;
  raw: unknown;
}
