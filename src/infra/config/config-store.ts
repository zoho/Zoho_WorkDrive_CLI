import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { type WorkDriveConfig, type WorkDriveProfile } from '../../types/models.js';
import { getConfigFilePath } from './paths.js';

const profileSchema = z.object({
  name: z.string().min(1),
  dc: z.enum(['us', 'eu', 'in', 'au', 'jp', 'ca', 'sa']),
  scopes: z.array(z.string().min(1)).default([]),
  refreshTokenRef: z.string().min(1)
});

const configSchema = z.object({
  defaultProfile: z.string().min(1).optional(),
  profiles: z.array(profileSchema).default([])
});

export class ConfigStore {
  constructor(private readonly configDir: string) {}

  public async load(): Promise<WorkDriveConfig> {
    const filePath = getConfigFilePath(this.configDir);

    if (!existsSync(filePath)) {
      return { profiles: [] };
    }

    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = configSchema.parse(JSON.parse(raw));
    return parsed;
  }

  public async save(config: WorkDriveConfig): Promise<void> {
    const filePath = getConfigFilePath(this.configDir);
    await fs.mkdir(this.configDir, { recursive: true });
    await fs.writeFile(filePath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  }

  public async getProfile(name?: string): Promise<WorkDriveProfile | undefined> {
    const config = await this.load();
    const profileName = name ?? config.defaultProfile ?? config.profiles.at(0)?.name;
    if (!profileName) {
      return undefined;
    }

    return config.profiles.find((profile) => profile.name === profileName);
  }

  public async upsertProfile(profile: WorkDriveProfile, setDefault = false): Promise<void> {
    const config = await this.load();
    const withoutCurrent = config.profiles.filter((candidate) => candidate.name !== profile.name);
    const updated: WorkDriveConfig = {
      ...config,
      profiles: [...withoutCurrent, profile]
    };

    if (setDefault || !updated.defaultProfile) {
      updated.defaultProfile = profile.name;
    }

    await this.save(updated);
  }

  public async removeProfile(name: string): Promise<void> {
    const config = await this.load();
    const profiles = config.profiles.filter((profile) => profile.name !== name);

    const updated: WorkDriveConfig = {
      defaultProfile: config.defaultProfile === name ? profiles.at(0)?.name : config.defaultProfile,
      profiles
    };

    await this.save(updated);
  }
}
