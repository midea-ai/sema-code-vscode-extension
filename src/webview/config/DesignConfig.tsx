import React, { useState, useEffect, useMemo, useRef } from 'react';
import { VscodeApi } from './types';
import { getColorByName } from './utils/iconUtils';
import { RefreshIcon, ExpandArrowIcon, OpenIcon, PlayIcon, TrashIcon, GitHubIcon, SparklesIcon, PaletteIcon } from './utils/svgIcons';
import { DesignSkillInfo, DesignSystemInfo, DesignSystemColor, CatalogDesignItem, DesignResourceKind } from './types/design';
import { useT } from '../common/i18n/react';
import ClampDescription from './ClampDescription';
import './style/section.css';

interface DesignConfigProps {
    vscode: VscodeApi;
}

type DesignTabType = 'skills' | 'systems' | 'hub';

const DesignConfig: React.FC<DesignConfigProps> = ({ vscode }) => {
    const t = useT();
    const [activeTab, setActiveTab] = useState<DesignTabType>('skills');

    const [skills, setSkills] = useState<DesignSkillInfo[]>([]);
    const [skillsLoading, setSkillsLoading] = useState(true);
    const [skillsRefreshing, setSkillsRefreshing] = useState(false);

    const [systems, setSystems] = useState<DesignSystemInfo[]>([]);
    const [systemsLoading, setSystemsLoading] = useState(true);
    const [systemsRefreshing, setSystemsRefreshing] = useState(false);

    const [expandedSkillDesc, setExpandedSkillDesc] = useState<Set<string>>(new Set());
    const [expandedSystemDesc, setExpandedSystemDesc] = useState<Set<string>>(new Set());
    const [expandedMarketDesc, setExpandedMarketDesc] = useState<Set<string>>(new Set());
    const [expandedSystem, setExpandedSystem] = useState<Set<string>>(new Set());
    const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
    const [systemsQuery, setSystemsQuery] = useState('');
    const [skillsQuery, setSkillsQuery] = useState('');

    // DesignHub 市场状态（仓库包维度）
    const [catalog, setCatalog] = useState<CatalogDesignItem[] | null>(null);
    const [catalogError, setCatalogError] = useState<string | null>(null);
    const [catalogLoading, setCatalogLoading] = useState(false);
    const [busyKeys, setBusyKeys] = useState<Set<string>>(new Set());
    const [demoBusyKeys, setDemoBusyKeys] = useState<Set<string>>(new Set());
    // 消息回调闭包捕获的是旧 catalog，用 ref 取最新依赖关系
    const catalogRef = useRef<CatalogDesignItem[]>([]);
    useEffect(() => {
        catalogRef.current = catalog || [];
    }, [catalog]);

    const loadCatalog = () => {
        setCatalogLoading(true);
        vscode.postMessage({ command: 'loadDesignCatalog' });
    };

    const SKILLS_SECTION_KEY = 'user-skills';
    const SYSTEMS_SECTION_KEY = 'user-systems';
    const SKILLS_SECTION_PATH = '~/.sema/designs/skills/';
    const SYSTEMS_SECTION_PATH = '~/.sema/designs/design-systems/';

    const toggleSectionCollapse = (key: string) => {
        setCollapsedSections(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
        });
    };

    useEffect(() => {
        const clearBusy = (id: string | undefined, op: 'install' | 'uninstall') => setBusyKeys(prev => {
            const next = new Set(prev);
            if (id) {
                next.delete(`${id}:${op}`);
                // 安装主包会连带安装依赖包，一并清除其安装中状态
                if (op === 'install') {
                    const item = catalogRef.current.find(x => x.id === id);
                    for (const depId of item?.requiresIds || []) next.delete(`${depId}:install`);
                }
            } else {
                // 兜底：回包未带 id 时清除该操作的全部加载态，避免卡片永久转圈
                const suffix = `:${op}`;
                for (const key of prev) {
                    if (key.endsWith(suffix)) next.delete(key);
                }
            }
            return next;
        });
        const applyCatalogResult = (message: any) => {
            if (!message.success || message.cancelled) return;
            if (Array.isArray(message.catalog)) setCatalog(message.catalog);
            if (Array.isArray(message.systems)) setSystems(message.systems);
            if (Array.isArray(message.skills)) setSkills(message.skills);
        };
        const handleMessage = (event: MessageEvent) => {
            const message = event.data;
            switch (message.command) {
                case 'loadDesignSkillsResult':
                    setSkillsLoading(false);
                    if (message.success) setSkills(message.data || []);
                    break;
                case 'refreshDesignSkillsResult':
                    setSkillsRefreshing(false);
                    if (message.success) setSkills(message.data || []);
                    break;
                case 'loadDesignSystemsResult':
                    setSystemsLoading(false);
                    if (message.success) setSystems(message.data || []);
                    break;
                case 'refreshDesignSystemsResult':
                    setSystemsRefreshing(false);
                    if (message.success) setSystems(message.data || []);
                    break;
                case 'loadDesignCatalogResult':
                    setCatalogLoading(false);
                    if (message.success) {
                        setCatalog(message.data || []);
                        setCatalogError(null);
                    } else {
                        setCatalogError(message.message || '');
                    }
                    break;
                case 'installDesignCatalogItemResult':
                    clearBusy(message.id, 'install');
                    applyCatalogResult(message);
                    break;
                case 'uninstallDesignCatalogItemResult':
                    clearBusy(message.id, 'uninstall');
                    applyCatalogResult(message);
                    break;
                case 'designDemoResult':
                    setDemoBusyKeys(prev => {
                        const next = new Set(prev);
                        next.delete(message.skillName);
                        return next;
                    });
                    break;
            }
        };

        window.addEventListener('message', handleMessage);
        vscode.postMessage({ command: 'loadDesignSkills' });
        vscode.postMessage({ command: 'loadDesignSystems' });
        loadCatalog();

        return () => {
            window.removeEventListener('message', handleMessage);
        };
    }, [vscode]);

    const handleRefresh = () => {
        if (activeTab === 'hub') {
            loadCatalog();
        } else if (activeTab === 'skills') {
            setSkillsRefreshing(true);
            vscode.postMessage({ command: 'refreshDesignSkills' });
        } else {
            setSystemsRefreshing(true);
            vscode.postMessage({ command: 'refreshDesignSystems' });
        }
    };

    const handleInstallCatalog = (item: CatalogDesignItem) => {
        setBusyKeys(prev => {
            const next = new Set(prev);
            next.add(`${item.id}:install`);
            // 安装主包会连带安装未装的依赖包，依赖卡片同步展示安装中，避免重复点击
            for (const depId of item.requiresIds || []) {
                const dep = catalogRef.current.find(x => x.id === depId);
                if (dep && !dep.installed) next.add(`${depId}:install`);
            }
            return next;
        });
        vscode.postMessage({ command: 'installDesignCatalogItem', id: item.id });
    };

    const handleUninstallCatalog = (item: CatalogDesignItem) => {
        setBusyKeys(prev => new Set(prev).add(`${item.id}:uninstall`));
        vscode.postMessage({ command: 'uninstallDesignCatalogItem', id: item.id });
    };

    const marketGroups = useMemo(() => {
        const list = catalog || [];
        const kinds: DesignResourceKind[] = ['system', 'skill'];
        return kinds
            .map(kind => ({ kind, items: list.filter(i => i.kind === kind) }))
            .filter(g => g.items.length > 0);
    }, [catalog]);

    const filteredSystems = useMemo(() => {
        const q = systemsQuery.trim().toLowerCase();
        if (!q) return systems;
        return systems.filter(s =>
            s.folderName.toLowerCase().includes(q)
            || (s.name || '').toLowerCase().includes(q)
            || (s.description || '').toLowerCase().includes(q),
        );
    }, [systems, systemsQuery]);

    const filteredSkills = useMemo(() => {
        const q = skillsQuery.trim().toLowerCase();
        if (!q) return skills;
        return skills.filter(s =>
            s.folderName.toLowerCase().includes(q)
            || (s.name || '').toLowerCase().includes(q)
            || (s.description || '').toLowerCase().includes(q),
        );
    }, [skills, skillsQuery]);

    const handleOpen = (filePath: string) => {
        if (!filePath) return;
        vscode.postMessage({ command: 'openFile', filePath });
    };

    const handleDemo = (skillName: string) => {
        if (!skillName || demoBusyKeys.has(skillName)) return;
        setDemoBusyKeys(prev => new Set(prev).add(skillName));
        vscode.postMessage({ command: 'designDemo', skillName });
    };

    const resolveSkillMdPath = (folderName: string): string => {
        if (!folderName) return '';
        const sep = folderName.includes('\\') && !folderName.includes('/') ? '\\' : '/';
        return folderName.endsWith(sep) ? `${folderName}SKILL.md` : `${folderName}${sep}SKILL.md`;
    };

    const getInitial = (name: string): string => name ? name.charAt(0).toUpperCase() : '?';

    const SWATCH_PRIORITY = ['accent', 'primary', 'brand', 'foreground', 'background', 'muted', 'surface'];
    const sortSwatches = (arr: DesignSystemColor[]): DesignSystemColor[] => {
        const score = (key: string) => {
            const i = SWATCH_PRIORITY.indexOf((key || '').toLowerCase());
            return i === -1 ? 999 : i;
        };
        return [...arr].sort((a, b) => score(a.key) - score(b.key));
    };

    const toggleDesc = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) => {
        setter(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
        });
    };

    const renderDescription = (
        description: string,
        isExpanded: boolean,
        onToggle: () => void,
    ) => {
        const text = description || t('common.noDescription');
        return (
            <ClampDescription
                className="section-card-desc"
                text={text}
                expanded={isExpanded}
                onToggle={onToggle}
                moreLabel={t('common.more')}
                collapseLabel={t('common.collapse')}
            />
        );
    };

    const renderHeader = (
        folderName: string,
        name: string,
        openPath: string,
    ) => (
        <div className="section-card-header">
            <div className="section-card-icon" style={{ backgroundColor: getColorByName(folderName) }}>
                {getInitial(folderName)}
            </div>
            <div className="section-card-name-group section-card-name-group-truncate">
                <span className="section-card-name section-card-name-truncate">{folderName}</span>
                {name && name !== folderName && (
                    <span className="section-card-name-sub">{name}</span>
                )}
            </div>
            <div className="section-card-actions">
                <button
                    className="section-icon-btn"
                    title={t('config.design.demo')}
                    disabled={demoBusyKeys.has(folderName)}
                    onClick={(e) => { e.stopPropagation(); handleDemo(folderName); }}
                >
                    {demoBusyKeys.has(folderName) ? <span className="spinner" /> : <PlayIcon />}
                </button>
                <button
                    className="section-icon-btn"
                    title={t('config.design.openSkillMd')}
                    onClick={(e) => { e.stopPropagation(); handleOpen(openPath); }}
                >
                    <OpenIcon />
                </button>
            </div>
        </div>
    );

    const renderSystemIcon = (swatches: DesignSystemColor[]) => {
        const cells: { key: string; value: string }[] = [];
        for (let i = 0; i < 4; i++) {
            const s = swatches[i];
            cells.push(s ? { key: s.key, value: s.value } : { key: '', value: 'var(--vscode-panel-border)' });
        }
        return (
            <div className="section-card-icon section-card-icon-grid">
                {cells.map((c, i) => (
                    <div
                        key={`${c.key}-${i}`}
                        title={c.key ? `${c.key}: ${c.value}` : undefined}
                        style={{ background: c.value }}
                    />
                ))}
            </div>
        );
    };

    const toggleSystemExpand = (key: string) => {
        setExpandedSystem(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
        });
    };

    const renderColorPalette = (colors: DesignSystemColor[]) => {
        if (!colors || colors.length === 0) return null;
        return (
            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(56px, 1fr))',
                    gap: '8px',
                    padding: '0 14px 14px 14px',
                }}
            >
                {colors.map((c, i) => (
                    <div
                        key={`${c.key}-${i}`}
                        title={`${c.key}: ${c.value}`}
                        style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', minWidth: 0 }}
                    >
                        <div
                            style={{
                                width: '100%',
                                aspectRatio: '1 / 1',
                                borderRadius: '6px',
                                background: c.value,
                                border: '1px solid var(--vscode-panel-border)',
                            }}
                        />
                        <span
                            style={{
                                fontSize: '11px',
                                color: 'var(--vscode-descriptionForeground)',
                                width: '100%',
                                textAlign: 'center',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {c.key}
                        </span>
                    </div>
                ))}
            </div>
        );
    };

    const renderSectionHeader = (title: string, path: string, count: number, sectionKey: string) => {
        const isCollapsed = collapsedSections.has(sectionKey);
        return (
            <div
                className="section-group-title section-group-title-collapsible"
                style={{ cursor: 'pointer', userSelect: 'none' }}
                onClick={() => toggleSectionCollapse(sectionKey)}
            >
                {title}
                <span className="section-group-count">({path})</span>
                <span className={`section-collapse-arrow ${isCollapsed ? 'collapsed' : ''}`} />
            </div>
        );
    };

    const renderEmptyGuide = (
        icon: React.ReactNode,
        title: string,
        hint: string,
        dirPath: string,
    ) => (
        <div className="section-empty-guide">
            <div className="section-empty-guide-icon">{icon}</div>
            <div className="section-empty-guide-title">{title}</div>
            <div className="section-empty-guide-hint">
                <div>{hint}</div>
                <div className="section-empty-guide-path">{dirPath}</div>
            </div>
            <button
                className="section-btn primary"
                onClick={() => setActiveTab('hub')}
            >
                {t('config.design.goHub')}
            </button>
        </div>
    );

    const renderSkillsList = () => {
        if (skillsLoading) return <div className="section-loading">{t('common.loading')}</div>;
        const isCollapsed = collapsedSections.has(SKILLS_SECTION_KEY);
        const hasQuery = !!skillsQuery.trim();
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {skills.length > 0 && (
                    <div className="section-search-box">
                        <input
                            type="text"
                            className="section-search-input"
                            placeholder={t('config.design.searchSkillsPlaceholder')}
                            value={skillsQuery}
                            onChange={(e) => setSkillsQuery(e.target.value)}
                        />
                    </div>
                )}
                {filteredSkills.length === 0 ? (
                    hasQuery ? (
                        <div className="section-empty">{t('config.design.noMatchSkills')}</div>
                    ) : (
                        renderEmptyGuide(
                            <SparklesIcon size={22} strokeWidth={1.6} />,
                            t('config.design.emptySkillsTitle'),
                            t('config.design.emptySkillsHint'),
                            SKILLS_SECTION_PATH,
                        )
                    )
                ) : (
                    <div className="section-groups">
                        <div className="section-group section-user">
                            {renderSectionHeader(t('common.userLevel'), SKILLS_SECTION_PATH, filteredSkills.length, SKILLS_SECTION_KEY)}
                            {!isCollapsed && (
                                <div className="section-list">
                                    {filteredSkills.map((skill, index) => {
                                        const itemKey = skill.folderName || String(index);
                                        return (
                                            <div key={itemKey} className="section-card">
                                                {renderHeader(skill.folderName, skill.name, skill.filePath)}
                                                {renderDescription(
                                                    skill.description,
                                                    expandedSkillDesc.has(itemKey),
                                                    () => toggleDesc(setExpandedSkillDesc, itemKey),
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>
        );
    };

    const renderSystemsList = () => {
        if (systemsLoading) return <div className="section-loading">{t('common.loading')}</div>;
        const isCollapsed = collapsedSections.has(SYSTEMS_SECTION_KEY);
        const hasQuery = !!systemsQuery.trim();
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {systems.length > 0 && (
                    <div className="section-search-box">
                        <input
                            type="text"
                            className="section-search-input"
                            placeholder={t('config.design.searchSystemsPlaceholder')}
                            value={systemsQuery}
                            onChange={(e) => setSystemsQuery(e.target.value)}
                        />
                    </div>
                )}
                {filteredSystems.length === 0 ? (
                    hasQuery ? (
                        <div className="section-empty">{t('config.design.noMatchSystems')}</div>
                    ) : (
                        renderEmptyGuide(
                            <PaletteIcon size={22} />,
                            t('config.design.emptySystemsTitle'),
                            t('config.design.emptySystemsHint'),
                            SYSTEMS_SECTION_PATH,
                        )
                    )
                ) : (
                    <div className="section-groups">
                        <div className="section-group section-user">
                            {renderSectionHeader(t('common.userLevel'), SYSTEMS_SECTION_PATH, filteredSystems.length, SYSTEMS_SECTION_KEY)}
                            {!isCollapsed && (
                                <div className="section-list" style={{ gridTemplateColumns: '1fr' }}>
                                    {renderSystemsItems()}
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>
        );
    };

    const renderSystemsItems = () => {
        return filteredSystems.map((system, index) => {
                    const itemKey = system.folderName || String(index);
                    const isExpanded = expandedSystem.has(itemKey);
                    const openPath = system.filePath || resolveSkillMdPath(system.folderName);
                    const rawSwatches = system.swatches && system.swatches.length > 0 ? system.swatches : system.colors;
                    const swatchSource = sortSwatches(rawSwatches || []);
                    return (
                        <div key={itemKey} className="section-card">
                            <div
                                className="section-card-header section-card-header-single"
                                onClick={() => toggleSystemExpand(itemKey)}
                                style={{ cursor: 'pointer' }}
                            >
                                <button
                                    className={`section-expand-btn ${isExpanded ? 'expanded' : ''}`}
                                    onClick={(e) => { e.stopPropagation(); toggleSystemExpand(itemKey); }}
                                >
                                    <ExpandArrowIcon />
                                </button>
                                {renderSystemIcon(swatchSource)}
                                <div className="section-card-name-group section-card-name-group-truncate">
                                    <span className="section-card-name section-card-name-truncate">{system.folderName}</span>
                                    {system.name && system.name !== system.folderName && (
                                        <span className="section-card-name-sub">{system.name}</span>
                                    )}
                                </div>
                                <div className="section-card-actions" onClick={(e) => e.stopPropagation()}>
                                    <button
                                        className="section-icon-btn"
                                        title={t('config.design.openSkillMd')}
                                        onClick={() => handleOpen(openPath)}
                                    >
                                        <OpenIcon />
                                    </button>
                                </div>
                            </div>
                            {isExpanded && (
                                <>
                                    {renderDescription(
                                        system.description,
                                        expandedSystemDesc.has(itemKey),
                                        () => toggleDesc(setExpandedSystemDesc, itemKey),
                                    )}
                                    {renderColorPalette(system.colors)}
                                </>
                            )}
                        </div>
                    );
                });
    };

    const renderMarketCard = (item: CatalogDesignItem) => {
        const installing = busyKeys.has(`${item.id}:install`);
        const uninstalling = busyKeys.has(`${item.id}:uninstall`);
        const description = item.description || t('common.noDescription');
        const isDescExpanded = expandedMarketDesc.has(item.id);
        const toggleMarketDesc = () => setExpandedMarketDesc(prev => {
            const next = new Set(prev);
            if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
            return next;
        });

        return (
            <div key={item.id} className="skill-market-card">
                <div className="skill-market-head">
                    <div className="section-card-icon" style={{ backgroundColor: getColorByName(item.name) }}>
                        {getInitial(item.name)}
                    </div>
                    <div className="skill-market-title">
                        <span className="skill-market-name" title={item.name}>{item.name}</span>
                        {(item.subtitle || item.subPath) && (
                            <span className="skill-market-sub" title={`${item.repo}/${item.subPath}`}>{item.subtitle || item.subPath}</span>
                        )}
                    </div>
                </div>
                <ClampDescription
                    className="skill-market-desc"
                    text={description}
                    expanded={isDescExpanded}
                    onToggle={toggleMarketDesc}
                    moreLabel={t('common.more')}
                    collapseLabel={t('common.collapse')}
                />
                {item.requires && item.requires.length > 0 && (
                    <div className="skill-market-requires">
                        {t('config.design.installWith', { names: item.requires.join(', ') })}
                    </div>
                )}
                <div className="skill-market-foot">
                    {item.repoUrl && (
                        <a
                            href="#"
                            className="skill-market-repo"
                            title={item.repoUrl}
                            onClick={(e) => { e.preventDefault(); vscode.postMessage({ command: 'openExternal', url: item.repoUrl }); }}
                        >
                            <GitHubIcon size={12} />
                            <span>{item.repo}</span>
                        </a>
                    )}
                    <span className="skill-market-spacer" />
                    {item.installed ? (
                        <div className="skill-market-installed">
                            <span className="section-installed-badge">{t('common.installed')}</span>
                            <button
                                className="section-icon-btn section-icon-btn-danger"
                                title={t('config.skill.uninstall')}
                                disabled={uninstalling}
                                onClick={() => handleUninstallCatalog(item)}
                            >
                                {uninstalling ? <span className="spinner" /> : <TrashIcon size={14} />}
                            </button>
                        </div>
                    ) : (
                        <button
                            className={`section-btn primary small ${installing ? 'btn-loading' : ''}`}
                            onClick={() => handleInstallCatalog(item)}
                            disabled={installing}
                        >
                            {installing && <span className="spinner" />}
                            {t('config.design.install')}
                        </button>
                    )}
                </div>
            </div>
        );
    };

    const renderMarket = () => {
        if (!catalog && catalogLoading) {
            return <div className="section-loading">{t('common.loading')}</div>;
        }
        if (!catalog && catalogError !== null) {
            return (
                <div className="skill-market-error">
                    <span>{t('config.design.loadFailed', { error: catalogError })}</span>
                    <button className="section-btn secondary small" onClick={loadCatalog}>{t('config.design.retry')}</button>
                </div>
            );
        }
        if (marketGroups.length === 0) {
            return <div className="section-empty">{t('config.design.marketEmpty')}</div>;
        }
        return (
            <div className="section-groups">
                {marketGroups.map(g => (
                    <div key={g.kind} className="section-group">
                        <div className="section-group-title">
                            {t(g.kind === 'system' ? 'config.design.tab.systems' : 'config.design.tab.skills')}
                            <span className="section-group-count">({g.items.length})</span>
                        </div>
                        <div className="skill-market-grid">
                            {g.items.map(renderMarketCard)}
                        </div>
                    </div>
                ))}
            </div>
        );
    };

    const isRefreshing = activeTab === 'hub' ? catalogLoading : activeTab === 'skills' ? skillsRefreshing : systemsRefreshing;

    return (
        <div className="agent-config plugin-config">
            <div className="tab-navigation">
                <div
                    className={`tab-item ${activeTab === 'skills' ? 'active' : ''}`}
                    onClick={() => setActiveTab('skills')}
                >
                    {t('config.design.tab.skills')}
                    {skills.length > 0 && (
                        <span className="section-tab-count">{skills.length}</span>
                    )}
                </div>
                <div
                    className={`tab-item ${activeTab === 'systems' ? 'active' : ''}`}
                    onClick={() => setActiveTab('systems')}
                >
                    {t('config.design.tab.systems')}
                    {systems.length > 0 && (
                        <span className="section-tab-count">{systems.length}</span>
                    )}
                </div>
                <div
                    className={`tab-item ${activeTab === 'hub' ? 'active' : ''}`}
                    onClick={() => setActiveTab('hub')}
                >
                    DesignHub
                </div>
                <div className="section-tab-actions">
                    <button
                        className={`section-icon-btn ${isRefreshing ? 'btn-loading' : ''}`}
                        onClick={handleRefresh}
                        title={t('common.refresh')}
                        disabled={isRefreshing}
                    >
                        {isRefreshing ? (
                            <span className="spinner" />
                        ) : (
                            <RefreshIcon size={14} />
                        )}
                    </button>
                </div>
            </div>

            <div className="tab-content">
                {activeTab === 'hub' ? renderMarket() : (
                    <>
                        <div style={{ display: activeTab === 'skills' ? 'block' : 'none' }}>
                            {renderSkillsList()}
                        </div>
                        <div style={{ display: activeTab === 'systems' ? 'block' : 'none' }}>
                            {renderSystemsList()}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
};

export default DesignConfig;
