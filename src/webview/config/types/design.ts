export interface DesignSkillInfo {
    folderName: string;
    filePath: string;
    name: string;
    description: string;
}

export interface DesignSystemColor {
    key: string;
    value: string;
}

export interface DesignSystemInfo {
    folderName: string;
    filePath?: string;
    name: string;
    description: string;
    swatches?: DesignSystemColor[];
    colors: DesignSystemColor[];
}

export type DesignResourceKind = 'system' | 'skill';

/** DesignHub 市场卡片（仓库包维度，对齐 DesignCatalogManager.CatalogDesignItem） */
export interface CatalogDesignItem {
    id: string;
    kind: DesignResourceKind;
    name: string;
    subtitle?: string;
    description: string;
    repo: string;
    subPath: string;
    repoUrl: string;
    installed: boolean;
    installedCount: number;
}
