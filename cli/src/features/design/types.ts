export interface CliDesignSkillInfo {
  readonly folderName: string;
  readonly filePath: string;
  readonly name: string;
  readonly description: string;
}

export interface CliDesignSystemColor {
  readonly key: string;
  readonly value: string;
}

export interface CliDesignSystemInfo {
  readonly folderName: string;
  readonly filePath: string;
  readonly name: string;
  readonly description: string;
  readonly swatches: readonly CliDesignSystemColor[];
  readonly colors: readonly CliDesignSystemColor[];
}

export interface DesignManagementService {
  getDesignSkillsInfo(refresh?: boolean): Promise<readonly CliDesignSkillInfo[]>;
  getDesignSystemsInfo(
    refresh?: boolean,
  ): Promise<readonly CliDesignSystemInfo[]>;
}
