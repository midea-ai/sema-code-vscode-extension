import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Config, VscodeApi } from './types';
import ProviderLogo, { parseProviderKey, stripProviderSuffix } from '../common/ProviderLogo';
import IconSelect, { IconSelectOption } from './IconSelect';
import {
    ImageIcon,
    ImagePlusIcon,
    MessageCircleMoreIcon,
    MoreHorizontalIcon,
    PencilIcon,
    PlusIcon,
    SearchIcon,
    TrashIcon,
    ZapIcon,
} from './utils/svgIcons';
import { useRowDragOrder } from './utils/useRowDragOrder';
import { useT } from '../common/i18n/react';
import './style/models.css';

export type ModelListTab = 'chat' | 'image';
export type ModelRoleTarget = 'main' | 'quick' | 'image';

interface ModelManagementProps {
    config: Config | null;
    vscode: VscodeApi;
    activeTab: ModelListTab;
    onTabChange: (tab: ModelListTab) => void;
    onAddModel: (targetRole?: 'main' | 'quick') => void;
    onAddImageModel: (targetRole?: 'image') => void;
}

type OpenRowMenuState = {
    listKind: ModelListTab;
    fullName: string;
    rect: DOMRect;
    trigger: HTMLElement;
} | null;

/** 提取 "[provider]" 中的原始服务商名（保留大小写供 core 精确匹配） */
const extractRawProvider = (fullName: string): string => {
    const match = fullName.match(/\[([^\]]+)\]$/);
    return match ? match[1] : 'custom';
};

/** 卡片右上角装饰插画（主会话：黄色对话气泡 / 快速任务：紫色闪电 / 生图模型：青绿图片卡） */
const RoleCardArt: React.FC<{ role: ModelRoleTarget }> = ({ role }) => {
    const uid = useId().replace(/:/g, '');
    const gradId = `mm-role-grad-${uid}-${role}`;
    return (
        <div className="mm-art" aria-hidden="true">
            <svg viewBox="0 0 66 64" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" strokeLinecap="round" fill="none">
                <defs>
                    <linearGradient id={gradId} x1="0" x2="0.8" y1="0" y2="1">
                        <stop stopColor="currentColor" stopOpacity="0.88" />
                        <stop offset="1" stopColor="var(--mm-wash)" stopOpacity="0.34" />
                    </linearGradient>
                </defs>
                {role === 'main' && (
                    <g transform="translate(12 7) skewY(-9)">
                        <path d="M13 18h25a6 6 0 0 1 6 6v14a5 5 0 0 1-5 5h-2v7l-9-7H13a6 6 0 0 1-6-6V24a6 6 0 0 1 6-6Z" fill="currentColor" opacity="0.27" />
                        <path d="M4 9h25a6 6 0 0 1 6 6v14a6 6 0 0 1-6 6H14l-10 7v-7a6 6 0 0 1-6-6V15a6 6 0 0 1 6-6Z" fill={`url(#${gradId})`} />
                        <path d="M7 22h.1m9.2 0h.1m9.2 0h.1" stroke="var(--mm-art-accent)" strokeWidth="3.6" />
                    </g>
                )}
                {role === 'quick' && (
                    <>
                        <path d="M42 6 16 34q-2 2.5 1 3l14 1-5 20q0 2 2 .5l26-30q2-2-1-2l-15-1 6-19q0-2-2-.5Z" fill="currentColor" opacity="0.25" transform="translate(4 2)" />
                        <path d="M39 4 13 32q-2 2.5 1 3l14 1-5 20q0 2 2 .5l26-30q2-2-1-2l-15-1 6-19q0-2-2-.5Z" fill={`url(#${gradId})`} />
                        <path d="M14 35 29 36 24 55M39 6 15 32" stroke="var(--mm-art-accent)" opacity="0.85" />
                    </>
                )}
                {role === 'image' && (
                    <g transform="translate(8 12) skewY(-9)">
                        <rect x="11" y="12" width="40" height="34" rx="6" fill="currentColor" opacity="0.27" />
                        <rect x="4" y="5" width="40" height="34" rx="6" fill={`url(#${gradId})`} />
                        <circle cx="32.5" cy="15.5" r="3.1" fill="var(--mm-art-accent)" stroke="none" />
                        <path d="m5 32 10-11q2-2 4 0l9 10 5-5q2-2 4 0l6 7" stroke="var(--mm-art-accent)" strokeWidth="1.8" />
                        <path d="m5 32 10-11q2-2 4 0l9 10 5-5q2-2 4 0l6 7q-1 6-6 6H11q-6 0-6-7" fill="currentColor" stroke="none" opacity="0.3" />
                    </g>
                )}
            </svg>
        </div>
    );
};

const ModelManagement: React.FC<ModelManagementProps> = ({
    config,
    vscode,
    activeTab,
    onTabChange,
    onAddModel,
    onAddImageModel,
}) => {
    const t = useT();
    const canDrag = !(window as any).__SEMA_JB__;
    const [searchQuery, setSearchQuery] = useState('');
    const [openMenu, setOpenMenu] = useState<OpenRowMenuState>(null);
    const [menuPos, setMenuPos] = useState<{ left: number; top: number; width: number } | null>(null);
    const [localChatOrder, setLocalChatOrder] = useState<string[] | null>(null);
    const [localImageOrder, setLocalImageOrder] = useState<string[] | null>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    const chatModels = useMemo(() => config?.modelList ?? [], [config?.modelList]);
    const imageModels = useMemo(() => config?.imageModelList ?? [], [config?.imageModelList]);
    const hasChat = chatModels.length > 0;
    const hasImage = imageModels.length > 0;

    const mainModel = config?.taskConfig?.main || '';
    const quickModel = config?.taskConfig?.quick || '';
    const imageActive = config?.taskConfig?.image || '';

    // 生图模型被全部删除后自动退回对话模型列表
    const effectiveTab: ModelListTab = hasImage ? activeTab : 'chat';
    useEffect(() => {
        if (!hasImage && activeTab === 'image') {
            onTabChange('chat');
        }
    }, [hasImage, activeTab, onTabChange]);

    // 置顶模型（不可拖动）
    const pinnedChat = useMemo(() => {
        const names = [mainModel, quickModel];
        return names.filter((n, i): n is string => !!n && names.indexOf(n) === i && chatModels.includes(n));
    }, [mainModel, quickModel, chatModels]);

    const pinnedImage = useMemo(
        () => (imageActive && imageModels.includes(imageActive) ? [imageActive] : []),
        [imageActive, imageModels]
    );

    const orderedChat = useMemo(() => {
        const head = pinnedChat;
        const source = localChatOrder ?? chatModels;
        const tail = source.filter(n => chatModels.includes(n) && !head.includes(n));
        const added = chatModels.filter(n => !head.includes(n) && !tail.includes(n));
        return [...head, ...tail, ...added];
    }, [chatModels, pinnedChat, localChatOrder]);

    const orderedImage = useMemo(() => {
        const head = pinnedImage;
        const source = localImageOrder ?? imageModels;
        const tail = source.filter(n => imageModels.includes(n) && !head.includes(n));
        const added = imageModels.filter(n => !head.includes(n) && !tail.includes(n));
        return [...head, ...tail, ...added];
    }, [imageModels, pinnedImage, localImageOrder]);

    const currentOrdered = effectiveTab === 'image' ? orderedImage : orderedChat;
    const currentPinned = effectiveTab === 'image' ? pinnedImage : pinnedChat;

    const { tableRef, rowProps } = useRowDragOrder(currentOrdered, currentPinned, order => {
        if (effectiveTab === 'image') {
            setLocalImageOrder(order);
            vscode.postMessage({ command: 'saveModelOrder', order, kind: 'image' });
        } else {
            setLocalChatOrder(order);
            vscode.postMessage({ command: 'saveModelOrder', order });
        }
    });

    const showSearch = currentOrdered.length > 8;
    useEffect(() => {
        if (!showSearch && searchQuery) {
            setSearchQuery('');
        }
    }, [showSearch, searchQuery]);

    const keyword = showSearch ? searchQuery.trim().toLowerCase() : '';
    const filteredList = useMemo(() => {
        if (!keyword) return currentOrdered;
        return currentOrdered.filter(fullName => {
            const name = stripProviderSuffix(fullName).toLowerCase();
            const provider = extractRawProvider(fullName).toLowerCase();
            return name.includes(keyword) || provider.includes(keyword);
        });
    }, [currentOrdered, keyword]);

    // 顶部角色切换下拉选项：只显示图标和模型名，悬浮显示完整「模型名[服务商]」，超过 10 项自动开启检索
    const toSelectOption = (modelName: string): IconSelectOption => ({
        value: modelName,
        label: stripProviderSuffix(modelName),
        title: modelName,
        icon: <ProviderLogo provider={parseProviderKey(modelName)} className="icon-select-logo" />,
    });

    const chatSelectOptions = useMemo(
        () => orderedChat.map(toSelectOption),
        [orderedChat]
    );

    const imageSelectOptions = useMemo<IconSelectOption[]>(
        () => [{ value: '', label: t('config.task.imageOff') }, ...orderedImage.map(toSelectOption)],
        [orderedImage, t]
    );

    // 点击外部 / Escape / 外部滚动或窗口缩放时收起行操作菜单
    useEffect(() => {
        if (!openMenu) {
            setMenuPos(null);
            return;
        }
        const updatePosition = () => {
            const { rect } = openMenu;
            const width = 184;
            const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width));
            const menuHeight = menuRef.current?.offsetHeight || 160;
            let top = rect.bottom + 6;
            if (top + menuHeight > window.innerHeight - 12 && rect.top > menuHeight + 12) {
                top = rect.top - menuHeight - 6;
            }
            top = Math.max(12, Math.min(window.innerHeight - menuHeight - 12, top));
            setMenuPos({ left, top, width });
        };

        updatePosition();
        const raf = requestAnimationFrame(updatePosition);

        const onPointerDown = (e: MouseEvent) => {
            const target = e.target as Node;
            if (menuRef.current?.contains(target)) return;
            if (openMenu.trigger.contains(target)) return;
            setOpenMenu(null);
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpenMenu(null);
        };
        const onResize = () => setOpenMenu(null);
        const onScroll = (e: Event) => {
            if (menuRef.current?.contains(e.target as Node)) return;
            setOpenMenu(null);
        };

        document.addEventListener('mousedown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        window.addEventListener('resize', onResize);
        window.addEventListener('scroll', onScroll, true);
        return () => {
            cancelAnimationFrame(raf);
            document.removeEventListener('mousedown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('resize', onResize);
            window.removeEventListener('scroll', onScroll, true);
        };
    }, [openMenu]);

    const handleSwitchTab = (tab: ModelListTab) => {
        if (tab === effectiveTab) return;
        setSearchQuery('');
        setOpenMenu(null);
        onTabChange(tab);
    };

    const handleAssignChatRole = (role: 'main' | 'quick', fullName: string) => {
        setOpenMenu(null);
        const current = role === 'main' ? mainModel : quickModel;
        if (current === fullName) return;
        vscode.postMessage({
            command: 'confirmTaskConfig',
            data: {
                main: role === 'main' ? fullName : mainModel,
                quick: role === 'quick' ? fullName : quickModel,
            },
        });
    };

    const handleAssignImageModel = (fullName: string) => {
        setOpenMenu(null);
        if (imageActive === fullName) return;
        vscode.postMessage({ command: 'switchImageModel', modelName: fullName });
    };

    const handleEdit = (fullName: string, listKind: ModelListTab) => {
        setOpenMenu(null);
        const provider = extractRawProvider(fullName);
        const modelName = stripProviderSuffix(fullName);
        vscode.postMessage({
            command: listKind === 'image' ? 'getImageModelProfile' : 'getModelProfile',
            provider,
            modelName,
        });
    };

    const handleDelete = (fullName: string, listKind: ModelListTab) => {
        setOpenMenu(null);
        if (listKind === 'image') {
            vscode.postMessage({ command: 'deleteImageModel', modelName: fullName });
        } else {
            vscode.postMessage({
                command: 'deleteModel',
                provider: extractRawProvider(fullName),
                modelName: fullName,
            });
        }
    };

    const toggleRowMenu = (e: React.MouseEvent<HTMLButtonElement>, listKind: ModelListTab, fullName: string) => {
        const trigger = e.currentTarget;
        if (openMenu && openMenu.fullName === fullName && openMenu.listKind === listKind) {
            setOpenMenu(null);
            return;
        }
        setOpenMenu({ listKind, fullName, rect: trigger.getBoundingClientRect(), trigger });
    };

    const rolesClassName = [
        'mm-roles',
        hasChat && !hasImage ? 'mm-two' : '',
        !hasChat && hasImage ? 'mm-one' : '',
    ].filter(Boolean).join(' ');

    const isLoaded = config !== null;
    const showAnyModels = hasChat || hasImage;
    // 顶部主按钮跟随当前激活列表 Tab：生图模型列表下为「+ 添加生图模型」，否则「+ 添加模型」
    const isImageTab = effectiveTab === 'image';

    return (
        <div className="mm-root">
            {/* 页头 */}
            <header className="mm-top">
                <h1 className="page-title">{t('config.models.title')}</h1>
                {isLoaded && showAnyModels && (
                    <button
                        type="button"
                        className="mm-primary-btn"
                        onClick={() => (isImageTab ? onAddImageModel() : onAddModel())}
                    >
                        <PlusIcon size={15} />
                        {isImageTab ? t('config.models.addImageModel') : t('config.modelForm.addModel')}
                    </button>
                )}
            </header>

            {/* 顶部任务角色卡片（主会话 / 快速任务 / 生图模型） */}
            {showAnyModels && (
                <section className={rolesClassName} aria-label={t('config.task.title')}>
                    {hasChat && (
                        <>
                            <div className="mm-role mm-role-main">
                                <div className="mm-role-bg" aria-hidden="true">
                                    <RoleCardArt role="main" />
                                </div>
                                <h2 className="mm-role-title">{t('config.models.role.main')}</h2>
                                <p className="mm-role-desc">{t('config.models.role.mainDesc')}</p>
                                <div className="mm-role-select">
                                    <IconSelect
                                        id="mainModel"
                                        value={mainModel}
                                        onChange={(val) => handleAssignChatRole('main', val)}
                                        options={chatSelectOptions}
                                        disabled={chatModels.length === 0}
                                        placeholder={t('config.task.noModel')}
                                    />
                                </div>
                            </div>

                            <div className="mm-role mm-role-quick">
                                <div className="mm-role-bg" aria-hidden="true">
                                    <RoleCardArt role="quick" />
                                </div>
                                <h2 className="mm-role-title">{t('config.models.role.quick')}</h2>
                                <p className="mm-role-desc">{t('config.models.role.quickDesc')}</p>
                                <div className="mm-role-select">
                                    <IconSelect
                                        id="quickModel"
                                        value={quickModel}
                                        onChange={(val) => handleAssignChatRole('quick', val)}
                                        options={chatSelectOptions}
                                        disabled={chatModels.length === 0}
                                        placeholder={t('config.task.noModel')}
                                    />
                                </div>
                            </div>
                        </>
                    )}

                    {hasImage && (
                        <div className="mm-role mm-role-image">
                            <div className="mm-role-bg" aria-hidden="true">
                                <RoleCardArt role="image" />
                            </div>
                            <h2 className="mm-role-title">{t('config.models.role.image')}</h2>
                            <p className="mm-role-desc">
                                {imageActive ? t('config.models.role.imageDesc') : t('config.models.role.imageDisabledDesc')}
                            </p>
                            <div className="mm-role-select">
                                <IconSelect
                                    id="imageModel"
                                    value={imageActive}
                                    onChange={handleAssignImageModel}
                                    options={imageSelectOptions}
                                />
                            </div>
                        </div>
                    )}
                </section>
            )}

            {/* 未配置生图模型时，在两张卡片下方提供轻量的「添加生图模型（可选）」入口 */}
            {isLoaded && hasChat && !hasImage && (
                <div className="mm-optional">
                    <button
                        type="button"
                        className="mm-optional-btn"
                        onClick={() => onAddImageModel('image')}
                    >
                        <ImagePlusIcon size={16} />
                        <span>
                            {t('config.models.addImageModel')}
                            <small>{t('config.models.optionalSuffix')}</small>
                        </span>
                    </button>
                </div>
            )}

            {/* 列表工具栏：未配置生图模型时只展示标题，配置后显示「模型列表 / 生图模型」Tab */}
            {showAnyModels && (
                <div className="mm-tools">
                    {!hasImage ? (
                        <h2 className="mm-list-title">
                            {t('config.tab.modelList')}
                            <span>{chatModels.length}</span>
                        </h2>
                    ) : (
                        <div className="mm-tabs" role="tablist" aria-label={t('config.tab.modelList')}>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={effectiveTab === 'chat'}
                                className={`mm-tab ${effectiveTab === 'chat' ? 'is-active' : ''}`}
                                onClick={() => handleSwitchTab('chat')}
                            >
                                {t('config.tab.modelList')}
                                <span className="mm-tab-count">{chatModels.length}</span>
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={effectiveTab === 'image'}
                                className={`mm-tab ${effectiveTab === 'image' ? 'is-active' : ''}`}
                                onClick={() => handleSwitchTab('image')}
                            >
                                {t('config.models.tab.imageModels')}
                                <span className="mm-tab-count">{imageModels.length}</span>
                            </button>
                        </div>
                    )}

                    {showSearch && (
                        <label className="mm-search">
                            <SearchIcon size={15} />
                            <input
                                type="search"
                                value={searchQuery}
                                onChange={(e) => {
                                    setOpenMenu(null);
                                    setSearchQuery(e.target.value);
                                }}
                                placeholder={t('config.models.searchPlaceholder')}
                                aria-label={t('config.models.searchPlaceholder')}
                                autoComplete="off"
                            />
                        </label>
                    )}
                </div>
            )}

            {/* 模型表格 */}
            {isLoaded && (
                <div className="mm-grid" ref={tableRef} style={!showAnyModels ? { marginTop: 20 } : undefined}>
                    {showAnyModels && (
                        <div className="mm-row mm-head">
                            <span>{t('config.models.col.name')}</span>
                            <span>{t('config.modelList.provider')}</span>
                            <span>{t('config.modelList.actions')}</span>
                        </div>
                    )}

                    <div className="mm-list">
                        {filteredList.length === 0 ? (
                            <div className="mm-empty">
                                {keyword ? (
                                    <>
                                        <p>{t('config.models.noMatch')}</p>
                                        <button
                                            type="button"
                                            className="mm-secondary-btn"
                                            onClick={() => setSearchQuery('')}
                                        >
                                            {t('config.models.clearSearch')}
                                        </button>
                                    </>
                                ) : (
                                    <>
                                        <h3>{t('config.models.emptyTitle')}</h3>
                                        <p>{t('config.models.emptyDesc')}</p>
                                        <button
                                            type="button"
                                            className="mm-primary-btn"
                                            onClick={() => (isImageTab ? onAddImageModel() : onAddModel())}
                                        >
                                            <PlusIcon size={14} />
                                            {isImageTab ? t('config.models.addImageModel') : t('config.modelForm.addModel')}
                                        </button>
                                    </>
                                )}
                            </div>
                        ) : (
                            filteredList.map(fullName => {
                                const rawProvider = extractRawProvider(fullName);
                                const providerKey = parseProviderKey(fullName);
                                const displayName = stripProviderSuffix(fullName);
                                const dragBind = rowProps(fullName, canDrag && !keyword);
                                const isMain = effectiveTab === 'chat' && fullName === mainModel;
                                // 主会话优先级高于快速任务：同一模型同时作为两者时，列表只显示「主会话」标签
                                const isQuick = effectiveTab === 'chat' && !isMain && fullName === quickModel;
                                const isActiveImage = effectiveTab === 'image' && fullName === imageActive;
                                const isMenuOpen = !!openMenu && openMenu.fullName === fullName && openMenu.listKind === effectiveTab;

                                return (
                                    <div
                                        key={fullName}
                                        data-drag-name={dragBind['data-drag-name']}
                                        className={`mm-row ${dragBind.className}`.trim()}
                                        onMouseDown={dragBind.onMouseDown}
                                    >
                                        <div className="mm-name-cell">
                                            <ProviderLogo provider={providerKey} className="mm-row-logo" />
                                            <div className="mm-name-with-tags">
                                                <span className="mm-model-name" title={fullName}>{displayName}</span>
                                                {(isMain || isQuick || isActiveImage) && (
                                                    <span className="mm-tags">
                                                        {isMain && (
                                                            <span className="mm-tag mm-role-main">
                                                                <MessageCircleMoreIcon size={12} />
                                                                {t('config.models.role.main')}
                                                            </span>
                                                        )}
                                                        {isQuick && (
                                                            <span className="mm-tag mm-role-quick">
                                                                <ZapIcon size={12} />
                                                                {t('config.models.role.quick')}
                                                            </span>
                                                        )}
                                                        {isActiveImage && (
                                                            <span className="mm-tag mm-role-image">
                                                                <ImageIcon size={12} />
                                                                {t('config.models.role.image')}
                                                            </span>
                                                        )}
                                                    </span>
                                                )}
                                            </div>
                                        </div>

                                        <div className="mm-provider">{rawProvider}</div>

                                        <div className="mm-actions">
                                            <button
                                                type="button"
                                                className="mm-icon-btn"
                                                title={t('config.modelList.editTip')}
                                                aria-label={t('config.modelList.editTip')}
                                                onClick={() => handleEdit(fullName, effectiveTab)}
                                            >
                                                <PencilIcon size={15} />
                                            </button>
                                            <button
                                                type="button"
                                                className="mm-icon-btn"
                                                title={t('config.models.moreActions')}
                                                aria-label={t('config.models.moreActions')}
                                                aria-expanded={isMenuOpen}
                                                onClick={(e) => toggleRowMenu(e, effectiveTab, fullName)}
                                            >
                                                <MoreHorizontalIcon size={17} />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            )}

            {/* 悬浮下拉菜单（行更多操作） */}
            {openMenu && menuPos && (
                <div
                    ref={menuRef}
                    className="mm-menu"
                    style={{ left: menuPos.left, top: menuPos.top, width: menuPos.width }}
                >
                    {openMenu.listKind === 'chat' && (
                        <>
                            {openMenu.fullName !== mainModel && (
                                <button
                                    type="button"
                                    className="mm-menu-item"
                                    onClick={() => handleAssignChatRole('main', openMenu.fullName)}
                                >
                                    <MessageCircleMoreIcon size={15} />
                                    <span>{t('config.models.setMain')}</span>
                                </button>
                            )}
                            {openMenu.fullName !== quickModel && (
                                <button
                                    type="button"
                                    className="mm-menu-item"
                                    onClick={() => handleAssignChatRole('quick', openMenu.fullName)}
                                >
                                    <ZapIcon size={15} />
                                    <span>{t('config.models.setQuick')}</span>
                                </button>
                            )}
                            {(openMenu.fullName !== mainModel || openMenu.fullName !== quickModel) && (
                                <hr className="mm-menu-divider" />
                            )}
                            <button
                                type="button"
                                className="mm-menu-item is-danger"
                                onClick={() => handleDelete(openMenu.fullName, 'chat')}
                            >
                                <TrashIcon size={15} />
                                <span>{t('config.models.deleteModel')}</span>
                            </button>
                        </>
                    )}

                    {openMenu.listKind === 'image' && (
                        <>
                            {openMenu.fullName !== imageActive && (
                                <>
                                    <button
                                        type="button"
                                        className="mm-menu-item"
                                        onClick={() => handleAssignImageModel(openMenu.fullName)}
                                    >
                                        <ImageIcon size={15} />
                                        <span>{t('config.models.setImage')}</span>
                                    </button>
                                    <hr className="mm-menu-divider" />
                                </>
                            )}
                            <button
                                type="button"
                                className="mm-menu-item is-danger"
                                onClick={() => handleDelete(openMenu.fullName, 'image')}
                            >
                                <TrashIcon size={15} />
                                <span>{t('config.models.deleteModel')}</span>
                            </button>
                        </>
                    )}
                </div>
            )}
        </div>
    );
};

export default ModelManagement;
