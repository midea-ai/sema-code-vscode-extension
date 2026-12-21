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
    /** 自动一并安装的依赖包名称（来自资源 JSON 的 requires） */
    requires?: string[];
    /** 自动一并安装的依赖包 id，供前端同步展示安装中状态 */
    requiresIds?: string[];
}
