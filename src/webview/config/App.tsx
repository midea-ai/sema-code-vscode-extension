import React, { useState, useEffect, useRef } from 'react';
import { Config, ModelProfile, ImageModelProfile, VscodeApi } from './types';
import ModelManagement, { ModelListTab } from './ModelManagement';
import AddModelForm from './AddModelForm';
import AddImageModelForm from './AddImageModelForm';
import SystemConfig from './SystemConfig';
import MCPConfig from './MCPConfig';
import SkillConfig from './SkillConfig';
import AgentConfig from './AgentConfig';
import HooksConfig from './HooksConfig';
import PluginConfig from './PluginConfig';
import CommandConfig from './CommandConfig';
import RuleMemoryConfig from './RuleMemoryConfig';
import BackgroundTaskConfig from './BackgroundTaskConfig';
import CronTaskConfig from './CronTaskConfig';
import DesignConfig from './DesignConfig';
import ClawConfig from './ClawConfig';
import ImportConfig from './ImportConfig';
import UsageConfig from './UsageConfig';
import {
    RefreshIcon,
    LayersIcon,
    SettingsIcon,
    BrainIcon,
    ListChecksIcon,
    TrendingUpIcon,
    WrenchIcon,
    SparklesIcon,
    BotIcon,
    BoxIcon,
    SquareSlashIcon,
    WebhookIcon,
    PaletteIcon,
    MonitorIcon,
    DownloadIcon,
    PanelLeftIcon,
} from './utils/svgIcons';
import { setLang, useT } from '../common/i18n/react';

type PageType = 'models' | 'system' | 'memory' | 'mcp' | 'skill' | 'agent' | 'hooks' | 'command' | 'plugin' | 'task' | 'design' | 'import' | 'claw' | 'usage';
type ModelViewType = 'list' | 'add' | 'addImage';

/**
 * 扩展的几个子页 → 各自的拉取命令。新会话时 core 会重扫插件并级联刷新
 * skills/agents/commands/MCP/hooks，停在这些页上的列表已过期，重走一次各页原有的加载流程。
 */
const EXTENSION_PAGE_LOAD: Partial<Record<PageType, string>> = {
    mcp: 'loadMCPConfig',
    agent: 'loadAgentsInfo',
    command: 'loadCommandsInfo',
    skill: 'loadSkillsInfo',
    hooks: 'loadHooksInfo',
    plugin: 'loadPluginConfig',
};
type TaskTabType = 'background' | 'cron';

interface AppProps {
    vscode: VscodeApi;
}

const App: React.FC<AppProps> = ({ vscode }) => {
    // JB 插件不支持 Claw 远程，隐藏其入口（VSCode 下 __SEMA_JB__ 为 undefined，行为不变）。
    // 必须在组件内读取：模块顶层求值早于 jb-index 设置该标记，会恒为 false。
    const IS_JB = !!(window as any).__SEMA_JB__;
    const t = useT();
    const [currentPage, setCurrentPage] = useState<PageType>('models');
    /** 侧栏折叠：只留图标，不持久化，每次打开配置页默认展开 */
    const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
    const [modelView, setModelView] = useState<ModelViewType>('list');
    const [modelListTab, setModelListTab] = useState<ModelListTab>('chat');
    const [taskTab, setTaskTab] = useState<TaskTabType>('cron');
    const [taskRefreshTrigger, setTaskRefreshTrigger] = useState(0);
    const [backgroundTaskCount, setBackgroundTaskCount] = useState(0);
    const [cronTaskCount, setCronTaskCount] = useState(0);
    const [config, setConfig] = useState<Config | null>(null);
    const [initialTaskId, setInitialTaskId] = useState<string | undefined>(undefined);
    const [initialTaskNonce, setInitialTaskNonce] = useState(0);
    /**
     * 正在编辑的模型（唯一真源，表单不自己记编辑态）。非空时添加模型页锁住 provider/模型名并按其回填；
     * 进入新增、保存成功、返回/离开模型页都清空，保证回到添加页时是可编辑的空白表单。
     */
    const [editModel, setEditModel] = useState<ModelProfile | null>(null);
    const [editNonce, setEditNonce] = useState(0);
    /** 正在编辑的生图模型，规则同 editModel；两个表单各自独立 */
    const [editImageModel, setEditImageModel] = useState<ImageModelProfile | null>(null);
    const [editImageNonce, setEditImageNonce] = useState(0);
    const currentPageRef = useRef(currentPage);
    const taskTabRef = useRef(taskTab);
    const configRef = useRef(config);
    const editModelRef = useRef(editModel);
    const editImageModelRef = useRef(editImageModel);
    const pendingModelRoleRef = useRef<'main' | 'quick' | null>(null);
    const pendingImageRoleRef = useRef<'image' | null>(null);
    const hasHandledInitialLoadRef = useRef(false);
    currentPageRef.current = currentPage;
    taskTabRef.current = taskTab;
    configRef.current = config;
    editModelRef.current = editModel;
    editImageModelRef.current = editImageModel;

    useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            const message = event.data;

            switch (message.command) {
                case 'langUpdate':
                    if (typeof message.lang === 'string') setLang(message.lang);
                    break;
                case 'loadConfig':
                    // 直接设置 ModelUpdateData 格式的数据
                    setConfig(message.data);
                    // 首次加载若还没有任何对话模型，自动进入添加模型页；后续刷新不再强行跳转
                    if (!hasHandledInitialLoadRef.current) {
                        hasHandledInitialLoadRef.current = true;
                        if (message.showAddPage) {
                            setCurrentPage('models');
                            setModelView('add');
                        }
                    }
                    break;
                case 'navigateTo':
                    if (message.page) {
                        setCurrentPage(message.page as PageType);
                        // 从 chat 等入口跳来的「任务管理」必定是后台任务，强制重置二级 tab，
                        // 避免停留在「定时任务」上看不到刚刚点击的后台任务
                        if (message.page === 'task') {
                            setTaskTab('background');
                        }
                        // 从 chat 模型菜单 / 顶部配置按钮跳到模型页时，退出编辑态并重置子页：
                        // 有对话模型回模型管理默认页，无对话模型进添加模型页（与首次 loadConfig 一致）
                        if (message.page === 'models') {
                            pendingModelRoleRef.current = null;
                            pendingImageRoleRef.current = null;
                            setEditModel(null);
                            setEditImageModel(null);
                            const hasChatModels = !!configRef.current?.modelList?.length;
                            setModelView(hasChatModels ? 'list' : 'add');
                            if (!hasChatModels) {
                                setEditNonce(n => n + 1);
                            }
                        }
                    }
                    if (message.taskId) {
                        setInitialTaskId(message.taskId);
                        // 即使 taskId 与上次相同，也通过 nonce 触发详情面板重新打开
                        setInitialTaskNonce(n => n + 1);
                    }
                    break;
                case 'sessionCreated': {
                    const loadCommand = EXTENSION_PAGE_LOAD[currentPageRef.current];
                    if (loadCommand) vscode.postMessage({ command: loadCommand });
                    break;
                }
                case 'cronUpdate':
                    if (currentPageRef.current === 'task' && taskTabRef.current === 'cron') {
                        setTaskRefreshTrigger(n => n + 1);
                    }
                    break;
                case 'modelProfileResult':
                    // 列表点「编辑」：切到独立编辑模型页并回填；nonce 保证连续编辑同一模型也能重新回填
                    if (message.profile) {
                        pendingModelRoleRef.current = null;
                        setEditModel(message.profile);
                        setEditNonce(n => n + 1);
                        setCurrentPage('models');
                        setModelView('add');
                    }
                    break;
                case 'imageModelProfileResult':
                    if (message.profile) {
                        pendingImageRoleRef.current = null;
                        setEditImageModel(message.profile);
                        setEditImageNonce(n => n + 1);
                        setCurrentPage('models');
                        setModelView('addImage');
                    }
                    break;
            }
        };

        window.addEventListener('message', handleMessage);

        vscode.postMessage({ command: 'loadConfig' });

        return () => {
            window.removeEventListener('message', handleMessage);
        };
    }, []);

    // 离开模型页即退出编辑并回到默认的模型管理页
    useEffect(() => {
        if (currentPage !== 'models') {
            pendingModelRoleRef.current = null;
            pendingImageRoleRef.current = null;
            setEditModel(null);
            setEditImageModel(null);
            setModelView('list');
        }
    }, [currentPage]);

    const openAddModel = (targetRole?: 'main' | 'quick') => {
        pendingModelRoleRef.current = targetRole ?? null;
        setEditModel(null);
        setEditNonce(n => n + 1);
        setModelView('add');
    };

    const openAddImageModel = (targetRole?: 'image') => {
        pendingImageRoleRef.current = targetRole ?? null;
        setEditImageModel(null);
        setEditImageNonce(n => n + 1);
        setModelView('addImage');
    };

    const handleAddModelSuccess = (savedFullName?: string) => {
        const role = pendingModelRoleRef.current;
        pendingModelRoleRef.current = null;
        if (!editModelRef.current && savedFullName && role) {
            const currentTask = configRef.current?.taskConfig;
            vscode.postMessage({
                command: 'confirmTaskConfig',
                data: {
                    main: role === 'main' ? savedFullName : (currentTask?.main || savedFullName),
                    quick: role === 'quick' ? savedFullName : (currentTask?.quick || savedFullName),
                },
            });
        }
        setEditModel(null);
        setModelListTab('chat');
        setModelView('list');
    };

    const handleAddImageSuccess = (savedFullName?: string) => {
        const role = pendingImageRoleRef.current;
        pendingImageRoleRef.current = null;
        if (!editImageModelRef.current && savedFullName && role === 'image') {
            vscode.postMessage({ command: 'switchImageModel', modelName: savedFullName });
        }
        setEditImageModel(null);
        setModelListTab('image');
        setModelView('list');
    };

    const exitEditToList = () => {
        pendingModelRoleRef.current = null;
        setEditModel(null);
        setModelView('list');
    };

    const exitImageEditToList = () => {
        pendingImageRoleRef.current = null;
        setEditImageModel(null);
        setModelView('list');
    };

    // 侧栏三组导航：组名仅作标题，不可点击。Tools & MCP 等为产品术语，保持英文不走 i18n。
    // Claw 远程在 JB 下隐藏，但「更多」组名保留。
    const navGroups: { title: string; items: { page: PageType; label: string; icon: React.ReactNode }[] }[] = [
        {
            title: t('config.nav.group.basic'),
            items: [
                // 前三个导航图标图形较满，统一缩到 15px 与其余图标视觉齐平
                { page: 'models', label: t('config.nav.models'), icon: <LayersIcon size={15} /> },
                { page: 'system', label: t('config.nav.system'), icon: <SettingsIcon size={15} /> },
                { page: 'memory', label: t('config.nav.memory'), icon: <BrainIcon size={15} strokeWidth={1.6} /> },
                { page: 'task', label: t('config.nav.task'), icon: <ListChecksIcon /> },
                { page: 'usage', label: t('config.nav.usage'), icon: <TrendingUpIcon /> },
            ],
        },
        {
            title: t('config.nav.group.extension'),
            items: [
                // 与导入页共用图形，侧栏统一按细线 1.6 渲染
                { page: 'mcp', label: 'Tools & MCP', icon: <WrenchIcon strokeWidth={1.6} /> },
                { page: 'skill', label: 'Skills', icon: <SparklesIcon strokeWidth={1.6} /> },
                { page: 'agent', label: 'Agents', icon: <BotIcon strokeWidth={1.6} /> },
                { page: 'plugin', label: 'Plugins', icon: <BoxIcon /> },
                { page: 'command', label: 'Commands', icon: <SquareSlashIcon strokeWidth={1.6} /> },
                { page: 'hooks', label: 'Hooks', icon: <WebhookIcon strokeWidth={1.6} /> },
            ],
        },
        {
            title: t('config.nav.group.more'),
            items: [
                ...(IS_JB ? [] : [{ page: 'claw' as PageType, label: t('config.nav.claw'), icon: <MonitorIcon size={15} /> }]),
                { page: 'design', label: 'Design', icon: <PaletteIcon size={15} /> },
                { page: 'import', label: t('config.nav.import'), icon: <DownloadIcon size={15} /> },
            ],
        },
    ];

    return (
        <div className={`app-container ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
            {/* 左侧导航 */}
            <div className="sidebar">
                {navGroups.map(group => (
                    <div className="nav-group" key={group.title}>
                        <div className="nav-group-title">{group.title}</div>
                        {group.items.map(item => (
                            <div
                                key={item.page}
                                className={`nav-item nav-main ${currentPage === item.page ? 'active' : ''}`}
                                title={sidebarCollapsed ? item.label : undefined}
                                onClick={() => {
                                    if (item.page === 'models' && currentPage === 'models') {
                                        exitEditToList();
                                        exitImageEditToList();
                                    }
                                    setCurrentPage(item.page);
                                }}
                            >
                                <span className="nav-icon" aria-hidden="true">{item.icon}</span>
                                <span className="nav-label">{item.label}</span>
                            </div>
                        ))}
                    </div>
                ))}
                {/* 折叠按钮沉底，与导航项同一形态：展开时带文字，折叠后只剩图标 */}
                <div className="sidebar-footer">
                    <div
                        className="nav-item nav-toggle"
                        title={sidebarCollapsed ? t('config.nav.expand') : undefined}
                        onClick={() => setSidebarCollapsed(v => !v)}
                    >
                        <span className="nav-icon" aria-hidden="true"><PanelLeftIcon /></span>
                        <span className="nav-label">{t('config.nav.collapse')}</span>
                    </div>
                </div>
            </div>

            {/* 主内容区域 */}
            <div className="main-content">
                {/* 模型管理页面（默认页 / 独立添加模型页 / 独立添加生图模型页） */}
                {currentPage === 'models' && (
                    <div className="page active">
                        <div style={{ display: modelView === 'list' ? 'block' : 'none' }}>
                            <ModelManagement
                                config={config}
                                vscode={vscode}
                                activeTab={modelListTab}
                                onTabChange={setModelListTab}
                                onAddModel={openAddModel}
                                onAddImageModel={openAddImageModel}
                            />
                        </div>
                        <div style={{ display: modelView === 'add' ? 'block' : 'none' }}>
                            <AddModelForm
                                onSuccess={handleAddModelSuccess}
                                onCancelEdit={exitEditToList}
                                editModel={editModel}
                                editNonce={editNonce}
                                active={modelView === 'add'}
                                vscode={vscode}
                            />
                        </div>
                        <div style={{ display: modelView === 'addImage' ? 'block' : 'none' }}>
                            <AddImageModelForm
                                onSuccess={handleAddImageSuccess}
                                onCancelEdit={exitImageEditToList}
                                editModel={editImageModel}
                                editNonce={editImageNonce}
                                active={modelView === 'addImage'}
                                vscode={vscode}
                            />
                        </div>
                    </div>
                )}

                {/* 系统配置页面 */}
                {currentPage === 'system' && (
                    <div className="page active">
                        <SystemConfig vscode={vscode} />
                    </div>
                )}

                {/* Memory页面 */}
                {currentPage === 'memory' && (
                    <div className="page active">
                        <RuleMemoryConfig vscode={vscode} />
                    </div>
                )}

                {/* MCP页面 */}
                {currentPage === 'mcp' && (
                    <div className="page active extension-page">
                        <MCPConfig vscode={vscode} onOpenSystemConfig={() => setCurrentPage('system')} />
                    </div>
                )}

                {/* 子代理页面 */}
                {currentPage === 'agent' && (
                    <div className="page active extension-page">
                        <AgentConfig vscode={vscode} />
                    </div>
                )}

                {/* command页面 */}
                {currentPage === 'command' && (
                    <div className="page active extension-page">
                        <CommandConfig vscode={vscode} />
                    </div>
                )}

                {/* Skill页面 */}
                {currentPage === 'skill' && (
                    <div className="page active extension-page">
                        <SkillConfig vscode={vscode} />
                    </div>
                )}

                {/* Hooks页面 */}
                {currentPage === 'hooks' && (
                    <div className="page active extension-page">
                        <HooksConfig vscode={vscode} />
                    </div>
                )}

                {/* Plugin页面 */}
                {currentPage === 'plugin' && (
                    <div className="page active extension-page">
                        <PluginConfig vscode={vscode} />
                    </div>
                )}

                {/* Design页面 */}
                {currentPage === 'design' && (
                    <div className="page active more-page">
                        <DesignConfig vscode={vscode} />
                    </div>
                )}

                {/* 导入页面（从 Claude Code / Codex / Cursor 导入配置） */}
                {currentPage === 'import' && (
                    <div className="page active more-page">
                        <ImportConfig vscode={vscode} />
                    </div>
                )}

                {/* 使用情况页面 */}
                {currentPage === 'usage' && (
                    <div className="page active">
                        <UsageConfig vscode={vscode} />
                    </div>
                )}

                {/* Claw 远程页面 */}
                {!IS_JB && currentPage === 'claw' && (
                    <div className="page active more-page">
                        <ClawConfig vscode={vscode} />
                    </div>
                )}

                {/* 任务管理页面 */}
                {currentPage === 'task' && (
                    <div className="page active task-management">
                        <div className="tab-navigation">
                            <div
                                className={`tab-item ${taskTab === 'cron' ? 'active' : ''}`}
                                onClick={() => setTaskTab('cron')}
                            >
                                {t('config.tab.cronTasks')}
                                {cronTaskCount > 0 && (
                                    <span className="section-tab-count">{cronTaskCount}</span>
                                )}
                            </div>
                            <div
                                className={`tab-item ${taskTab === 'background' ? 'active' : ''}`}
                                onClick={() => setTaskTab('background')}
                            >
                                {t('config.tab.backgroundTasks')}
                                {backgroundTaskCount > 0 && (
                                    <span className="section-tab-count">{backgroundTaskCount}</span>
                                )}
                            </div>
                            <div style={{ marginLeft: 'auto' }}>
                                <button
                                    className="section-icon-btn"
                                    title={t('common.refresh')}
                                    onClick={() => setTaskRefreshTrigger(n => n + 1)}
                                >
                                    <RefreshIcon size={14} />
                                </button>
                            </div>
                        </div>
                        <div className="tab-content">
                            <div style={{ display: taskTab === 'cron' ? 'block' : 'none' }}>
                                <CronTaskConfig vscode={vscode} refreshTrigger={taskRefreshTrigger} onCountChange={setCronTaskCount} />
                            </div>
                            <div style={{ display: taskTab === 'background' ? 'block' : 'none' }}>
                                <BackgroundTaskConfig vscode={vscode} refreshTrigger={taskRefreshTrigger} onCountChange={setBackgroundTaskCount} initialTaskId={initialTaskId} initialTaskNonce={initialTaskNonce} />
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default App;
