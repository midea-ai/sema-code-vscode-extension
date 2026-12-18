import React, { useState, useEffect, useCallback, useRef } from 'react';
import { VscodeApi } from './types';
import IconSelect from './IconSelect';
import {
    AudioLinesIcon,
    BrainIcon,
    CatIcon,
    CheckCircleIcon,
    CheckIcon,
    ChevronDownIcon,
    ChromeLogoIcon,
    GlobeIcon,
    KeyboardIcon,
    LanguagesIcon,
    LayersIcon,
    SearchIcon,
    ShieldCheckIcon,
    WarningCircleIcon,
} from './utils/svgIcons';
import { defaultConfig, DEFAULT_CUSTOM_RULES, isBuiltinCustomRules } from './default/defaultConfig';
import { useT, setLang, getLang, normalizeLang, I18nKey, LANGS, LANGUAGES } from '../common/i18n/react';
import './style/system.css';

interface SystemConfigProps {
    vscode: VscodeApi;
}

// 使用与 defaultConfig 相同的接口结构
interface SystemConfigData {
    lang?: string;
    stream?: boolean;
    thinking?: boolean;
    showThinkingText?: boolean;
    skipFileEditPermission?: boolean;
    skipShellExecPermission?: boolean;
    skipSkillPermission?: boolean;
    skipMCPToolPermission?: boolean;
    skipFetchUrlPermission?: boolean;
    skipExternalFileReadPermission?: boolean;
    fetchUrlBrowserUserAgent?: boolean;
    systemPrompt?: string;
    customRules?: string;
    disableBackgroundTasks?: boolean;
    enableToolSearch?: boolean;
    enableInputPrediction?: boolean;
    enablePet?: boolean;
    enableBrowserControl?: boolean;
    defaultPermissionLevel?: string;
}

type SkipPermissionKey =
    | 'skipExternalFileReadPermission'
    | 'skipFileEditPermission'
    | 'skipShellExecPermission'
    | 'skipSkillPermission'
    | 'skipMCPToolPermission'
    | 'skipFetchUrlPermission';

/** Chrome 扩展商店页（Sema Browser Control） */
const CHROME_EXTENSION_STORE_URL = 'https://chromewebstore.google.com/detail/pjofgjgagohldpbcnkgnfjeehealejie';

/** 可选的默认权限档位（与输入框权限菜单一致），descKey 为说明文案 key，渲染期取值 */
const PERMISSION_LEVEL_OPTIONS: Array<{ value: string; descKey: I18nKey }> = [
    { value: 'Ask', descKey: 'config.system.perm.ask' },
    { value: 'AutoEdit', descKey: 'config.system.perm.autoEdit' },
    { value: 'AutoRun', descKey: 'config.system.perm.autoRun' },
    { value: 'Bypass', descKey: 'config.system.perm.bypass' }
];

/** 展开「详细配置」后展示的跳过权限检查操作列表 */
const SKIP_PERMISSION_ITEMS: Array<{ key: SkipPermissionKey; labelKey: I18nKey }> = [
    { key: 'skipExternalFileReadPermission', labelKey: 'config.system.skipRead' },
    { key: 'skipFileEditPermission', labelKey: 'config.system.skipEdit' },
    { key: 'skipShellExecPermission', labelKey: 'config.system.skipShell' },
    { key: 'skipSkillPermission', labelKey: 'config.system.skipSkill' },
    { key: 'skipMCPToolPermission', labelKey: 'config.system.skipMcp' },
    { key: 'skipFetchUrlPermission', labelKey: 'config.system.skipFetch' },
];

const ToggleSwitch: React.FC<{
    checked: boolean;
    disabled?: boolean;
    busy?: boolean;
    ariaLabel: string;
    onChange: (checked: boolean) => void;
}> = ({ checked, disabled, busy, ariaLabel, onChange }) => (
    <label className={`sys-switch${disabled ? ' is-disabled' : ''}${busy ? ' is-busy' : ''}`}>
        <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            aria-label={ariaLabel}
            onChange={(e) => onChange(e.target.checked)}
        />
        <span className="sys-switch-track" />
    </label>
);

const SystemConfig: React.FC<SystemConfigProps> = ({ vscode }) => {
    // JB 插件不支持桌宠，隐藏「桌面宠物」开关（VSCode 下 __SEMA_JB__ 为 undefined，行为不变）。
    // 必须在组件内读取：模块顶层求值早于 jb-index 设置该标记，会恒为 false。
    const IS_JB = !!(window as any).__SEMA_JB__;
    const t = useT();
    // 初始值按当前语言取默认，避免英文用户在配置加载完成前闪一帧「- 中文回答」
    const [config, setConfig] = useState<SystemConfigData>(() => ({ ...defaultConfig, lang: getLang(), customRules: DEFAULT_CUSTOM_RULES[getLang()] }));
    const [savedConfig, setSavedConfig] = useState<SystemConfigData>(() => ({ ...defaultConfig, lang: getLang(), customRules: DEFAULT_CUSTOM_RULES[getLang()] }));
    const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
    const [platform, setPlatform] = useState<string>('');
    const petSupported = platform === 'darwin' || platform === 'win32' || platform === 'linux';
    const thinkingEnabled = config.thinking || false;
    const showThinkingText = config.showThinkingText ?? true;
    // 浏览器控制：linux 实验性；执行中禁用开关等宿主回结果
    const [browserControlBusy, setBrowserControlBusy] = useState<false | 'enabling' | 'disabling'>(false);
    // 权限设置的「跳过权限检查」列表默认收起，点「详细配置」才展开（仅界面状态，不落盘）
    const [permDetailsOpen, setPermDetailsOpen] = useState(false);

    // 提示词保存反馈状态
    const [promptSaving, setPromptSaving] = useState(false);
    const [promptSavedVisible, setPromptSavedVisible] = useState(false);
    const [promptSaveError, setPromptSaveError] = useState<string | null>(null);
    const pendingPromptKeysRef = useRef<Set<string>>(new Set());
    const promptSavedTimerRef = useRef<number | null>(null);
    const messageTimerRef = useRef<number | null>(null);

    const systemPromptCount = (config.systemPrompt || '').length;
    const customRulesCount = (config.customRules || '').length;
    const hasUnsavedPromptChanges =
        config.systemPrompt !== savedConfig.systemPrompt ||
        config.customRules !== savedConfig.customRules;

    const showBannerMessage = useCallback((text: string, type: 'success' | 'error') => {
        if (messageTimerRef.current !== null) {
            window.clearTimeout(messageTimerRef.current);
        }
        setMessage({ text, type });
        messageTimerRef.current = window.setTimeout(() => {
            setMessage(null);
            messageTimerRef.current = null;
        }, 3000);
    }, []);

    const showPromptSavedFeedback = useCallback(() => {
        if (promptSavedTimerRef.current !== null) {
            window.clearTimeout(promptSavedTimerRef.current);
        }
        setPromptSavedVisible(true);
        promptSavedTimerRef.current = window.setTimeout(() => {
            setPromptSavedVisible(false);
            promptSavedTimerRef.current = null;
        }, 2500);
    }, []);

    // 卸载时清理定时器
    useEffect(() => {
        return () => {
            if (promptSavedTimerRef.current !== null) window.clearTimeout(promptSavedTimerRef.current);
            if (messageTimerRef.current !== null) window.clearTimeout(messageTimerRef.current);
        };
    }, []);

    // 组件挂载时加载配置（只执行一次）
    useEffect(() => {
        vscode.postMessage({ command: 'loadSystemConfig' });
    }, [vscode]);

    // 消息处理器
    useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            const msg = event.data;

            switch (msg.command) {
                case 'langUpdate':
                    // 聊天页切换语言：宿主已落盘 lang，且当规则仍为内置默认值时一并落盘了目标语言默认规则（随消息带来）。
                    // 页面同步 lang；customRules 仅在当前值仍是内置默认值时替换，用户正在编辑的自定义规则不动。
                    if (typeof msg.lang === 'string') {
                        const lang = normalizeLang(msg.lang);
                        const rules = typeof msg.customRules === 'string' ? msg.customRules : undefined;
                        setLang(lang);
                        setConfig(prev => ({
                            ...prev,
                            lang,
                            ...(rules !== undefined && isBuiltinCustomRules(prev.customRules) ? { customRules: rules } : {})
                        }));
                        setSavedConfig(prev => ({
                            ...prev,
                            lang,
                            ...(rules !== undefined ? { customRules: rules } : {})
                        }));
                    }
                    break;
                case 'loadSystemConfigResult':
                    if (msg.success && msg.data) {
                        setConfig(msg.data);
                        setSavedConfig(msg.data);
                        if (msg.data.lang) setLang(msg.data.lang);
                    }
                    if (typeof msg.platform === 'string') {
                        setPlatform(msg.platform);
                    }
                    break;
                case 'saveSystemConfigByKeyResult': {
                    const isPromptKey = pendingPromptKeysRef.current.has(msg.key);
                    if (msg.success) {
                        setSavedConfig(prev => ({ ...prev, [msg.key]: msg.value }));
                        if (isPromptKey) {
                            pendingPromptKeysRef.current.delete(msg.key);
                            if (pendingPromptKeysRef.current.size === 0) {
                                setPromptSaving(false);
                                setPromptSaveError(null);
                                showPromptSavedFeedback();
                            }
                        }
                    } else if (isPromptKey) {
                        pendingPromptKeysRef.current.delete(msg.key);
                        if (pendingPromptKeysRef.current.size === 0) {
                            setPromptSaving(false);
                        }
                        setPromptSavedVisible(false);
                        setPromptSaveError(msg.message || t('config.system.saveFailed'));
                    } else {
                        // 兜底：若失败回包未带 key 但正处于提示词保存态，避免按钮永久卡在保存中
                        if (!msg.key && pendingPromptKeysRef.current.size > 0) {
                            pendingPromptKeysRef.current.clear();
                            setPromptSaving(false);
                            setPromptSavedVisible(false);
                            setPromptSaveError(msg.message || t('config.system.saveFailed'));
                        } else {
                            showBannerMessage(`✗ ${msg.message || t('config.system.saveFailed')}`, 'error');
                        }
                    }
                    break;
                }
                case 'setBrowserControlResult':
                    // 成功 enabled 为目标值，失败为原值：统一按 enabled 回填即可实现回弹
                    setBrowserControlBusy(false);
                    setConfig(prev => ({ ...prev, enableBrowserControl: !!msg.enabled }));
                    setSavedConfig(prev => ({ ...prev, enableBrowserControl: !!msg.enabled }));
                    if (!msg.success) {
                        showBannerMessage(`✗ ${msg.message || t('config.system.saveFailed')}`, 'error');
                    }
                    break;
                case 'saveSystemConfigResult':
                    showBannerMessage(
                        msg.success ? t('config.system.saved') : `✗ ${msg.message || t('config.system.saveFailed')}`,
                        msg.success ? 'success' : 'error'
                    );
                    break;
                case 'resetSystemConfigResult':
                    if (msg.success) {
                        // 重置不改界面语言：优先使用宿主实际写入的配置回填；
                        // 兜底按同样规则本地构造（保留当前 lang / enablePet / enableBrowserControl，customRules 取当前语言默认值）
                        if (msg.data) {
                            setConfig(msg.data);
                            setSavedConfig(msg.data);
                        } else {
                            const lang = normalizeLang(getLang());
                            const buildFallback = (prev: SystemConfigData): SystemConfigData => ({
                                ...defaultConfig,
                                lang,
                                customRules: DEFAULT_CUSTOM_RULES[lang],
                                enablePet: !!prev.enablePet,
                                enableBrowserControl: !!prev.enableBrowserControl,
                            });
                            setConfig(buildFallback);
                            setSavedConfig(buildFallback);
                        }
                        pendingPromptKeysRef.current.clear();
                        setPromptSaving(false);
                        setPromptSavedVisible(false);
                        setPromptSaveError(null);
                    }
                    showBannerMessage(
                        msg.success ? t('config.system.resetDone') : `✗ ${msg.message || t('config.system.resetFailed')}`,
                        msg.success ? 'success' : 'error'
                    );
                    break;
            }
        };

        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, [vscode, t, showBannerMessage, showPromptSavedFeedback]);

    // 保存单个配置项
    const saveConfigByKey = useCallback((key: keyof SystemConfigData, value: any) => {
        vscode.postMessage({
            command: 'saveSystemConfigByKey',
            key,
            value
        });
    }, [vscode]);

    const handleChange = (field: keyof SystemConfigData, value: any) => {
        // 字符限制检查
        if (field === 'systemPrompt' && typeof value === 'string' && value.length > 500) {
            return;
        }
        if (field === 'customRules' && typeof value === 'string' && value.length > 1000) {
            return;
        }

        setConfig(prev => ({ ...prev, [field]: value }));

        if (field === 'systemPrompt' || field === 'customRules') {
            setPromptSavedVisible(false);
            setPromptSaveError(null);
        } else {
            // 非文本字段立即保存
            saveConfigByKey(field, value);
        }
    };

    // 保存提示词变更（仅提交有修改的字段）
    const handleSavePrompts = () => {
        const dirtyKeys: Array<'systemPrompt' | 'customRules'> = [];
        if (config.systemPrompt !== savedConfig.systemPrompt) dirtyKeys.push('systemPrompt');
        if (config.customRules !== savedConfig.customRules) dirtyKeys.push('customRules');
        if (dirtyKeys.length === 0 || promptSaving) return;

        pendingPromptKeysRef.current = new Set(dirtyKeys);
        setPromptSaving(true);
        setPromptSavedVisible(false);
        setPromptSaveError(null);
        dirtyKeys.forEach(key => saveConfigByKey(key, config[key]));
    };

    // 取消提示词未保存修改
    const handleCancelPrompts = () => {
        setConfig(prev => ({
            ...prev,
            systemPrompt: savedConfig.systemPrompt,
            customRules: savedConfig.customRules,
        }));
        setPromptSaveError(null);
        setPromptSavedVisible(false);
    };

    /**
     * 切换界面语言：页面立即切换并落盘 lang。
     * customRules 仅当当前值仍是某个语言的默认值（整体比较，忽略首尾空白）时才替换为目标语言默认值；
     * 用户改过的规则一律不动。
     */
    const handleLangChange = (value: string) => {
        const lang = normalizeLang(value);
        const isDefaultRules = isBuiltinCustomRules(config.customRules);
        setConfig(prev => ({
            ...prev,
            lang,
            ...(isDefaultRules ? { customRules: DEFAULT_CUSTOM_RULES[lang] } : {})
        }));
        setLang(lang);
        saveConfigByKey('lang', lang);
        if (isDefaultRules) {
            saveConfigByKey('customRules', DEFAULT_CUSTOM_RULES[lang]);
        }
    };

    /** 浏览器控制开关：不走 saveSystemConfigByKey，发「执行动作」消息，配置键由宿主在动作成功后写入 */
    const handleBrowserControlChange = (enabled: boolean) => {
        if (browserControlBusy) return;
        setBrowserControlBusy(enabled ? 'enabling' : 'disabling');
        vscode.postMessage({ command: 'setBrowserControl', enabled });
    };

    const handleReset = () => {
        // 发送重置请求到后端，由后端显示确认对话框
        vscode.postMessage({
            command: 'resetSystemConfig'
        });
    };

    const openChromeExtensionStore = (e: React.MouseEvent<HTMLAnchorElement>) => {
        e.preventDefault();
        vscode.postMessage({ command: 'openExternal', url: CHROME_EXTENSION_STORE_URL });
    };

    return (
        <div className="page-stack system-config">
            {/* 页头：系统设置 + 右上角语言选择 */}
            <div className="sys-page-head">
                <h2 className="page-title">{t('config.system.title')}</h2>
                <div className="sys-lang-select">
                    <IconSelect
                        id="uiLang"
                        prefixIcon={<LanguagesIcon size={15} />}
                        value={normalizeLang(config.lang)}
                        onChange={handleLangChange}
                        options={LANGUAGES.map(code => ({ value: code, label: LANGS[code].label }))}
                    />
                </div>
            </div>

            {/* 对话体验 */}
            <section className="sys-section">
                <h3 className="sys-section-title">{t('config.system.chatExperience')}</h3>
                <div className="sys-card">
                    {/* 流式输出 */}
                    <div className="sys-row">
                        <div className="sys-row-left">
                            <span className="sys-row-icon" aria-hidden="true">
                                <AudioLinesIcon size={18} />
                            </span>
                            <div className="sys-row-text">
                                <span className="sys-row-title">{t('config.system.stream')}</span>
                                <span className="sys-row-desc">{t('config.system.streamDesc')}</span>
                            </div>
                        </div>
                        <div className="sys-row-controls">
                            <ToggleSwitch
                                checked={config.stream || false}
                                ariaLabel={t('config.system.stream')}
                                onChange={(checked) => handleChange('stream', checked)}
                            />
                        </div>
                    </div>

                    <div className="sys-card-divider" />

                    {/* 思考模式 */}
                    <div className="sys-row">
                        <div className="sys-row-left">
                            <span className="sys-row-icon" aria-hidden="true">
                                <BrainIcon size={18} strokeWidth={1.7} />
                            </span>
                            <div className="sys-row-text">
                                <span className="sys-row-title">{t('config.system.thinking')}</span>
                                <span className="sys-row-desc">{t('config.system.thinkingDesc')}</span>
                            </div>
                        </div>
                        <div className="sys-row-controls">
                            {thinkingEnabled && (
                                <div className="sys-thinking-select">
                                    <IconSelect
                                        id="showThinkingText"
                                        value={showThinkingText ? 'show' : 'hide'}
                                        onChange={(val) => handleChange('showThinkingText', val === 'show')}
                                        options={[
                                            { value: 'hide', label: t('config.system.thinkingCollapse') },
                                            { value: 'show', label: t('config.system.thinkingExpand') },
                                        ]}
                                    />
                                </div>
                            )}
                            <ToggleSwitch
                                checked={thinkingEnabled}
                                ariaLabel={t('config.system.thinking')}
                                onChange={(checked) => handleChange('thinking', checked)}
                            />
                        </div>
                    </div>

                    <div className="sys-card-divider" />

                    {/* 输入预测 */}
                    <div className="sys-row">
                        <div className="sys-row-left">
                            <span className="sys-row-icon" aria-hidden="true">
                                <KeyboardIcon size={18} />
                            </span>
                            <div className="sys-row-text">
                                <span className="sys-row-title">{t('config.system.inputPrediction')}</span>
                                <span className="sys-row-desc">{t('config.system.inputPredictionDesc')}</span>
                            </div>
                        </div>
                        <div className="sys-row-controls">
                            <ToggleSwitch
                                checked={config.enableInputPrediction || false}
                                ariaLabel={t('config.system.inputPrediction')}
                                onChange={(checked) => handleChange('enableInputPrediction', checked)}
                            />
                        </div>
                    </div>

                    {/* 桌面宠物（JB 不支持桌宠，仅隐藏该项） */}
                    {!IS_JB && (
                        <>
                            <div className="sys-card-divider" />
                            <div className={`sys-row${petSupported ? '' : ' is-disabled'}`}>
                                <div className="sys-row-left">
                                    <span className="sys-row-icon" aria-hidden="true">
                                        <CatIcon size={18} />
                                    </span>
                                    <div className="sys-row-text">
                                        <span className="sys-row-title">{t('config.system.pet')}</span>
                                        {!petSupported && (
                                            <span className="sys-row-desc">{t('config.system.petUnsupportedTip')}</span>
                                        )}
                                    </div>
                                </div>
                                <div className="sys-row-controls">
                                    <ToggleSwitch
                                        checked={petSupported && (config.enablePet || false)}
                                        disabled={!petSupported}
                                        ariaLabel={t('config.system.pet')}
                                        onChange={(checked) => handleChange('enablePet', checked)}
                                    />
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </section>

            {/* 工具与集成 */}
            <section className="sys-section">
                <h3 className="sys-section-title">{t('config.system.toolsAndIntegrations')}</h3>
                <div className="sys-card">
                    {/* 工具搜索 */}
                    <div className="sys-row">
                        <div className="sys-row-left">
                            <span className="sys-row-icon" aria-hidden="true">
                                <SearchIcon size={18} />
                            </span>
                            <div className="sys-row-text">
                                <span className="sys-row-title">{t('config.system.toolSearch')}</span>
                                <span className="sys-row-desc">{t('config.system.toolSearchDesc')}</span>
                            </div>
                        </div>
                        <div className="sys-row-controls">
                            <ToggleSwitch
                                checked={config.enableToolSearch || false}
                                ariaLabel={t('config.system.toolSearch')}
                                onChange={(checked) => handleChange('enableToolSearch', checked)}
                            />
                        </div>
                    </div>

                    <div className="sys-card-divider" />

                    {/* 允许后台任务（配置键为 disableBackgroundTasks，界面为正向开关，落盘取反） */}
                    <div className="sys-row">
                        <div className="sys-row-left">
                            <span className="sys-row-icon" aria-hidden="true">
                                <LayersIcon size={18} />
                            </span>
                            <div className="sys-row-text">
                                <span className="sys-row-title">{t('config.system.allowBackground')}</span>
                                <span className="sys-row-desc">{t('config.system.allowBackgroundDesc')}</span>
                            </div>
                        </div>
                        <div className="sys-row-controls">
                            <ToggleSwitch
                                checked={!config.disableBackgroundTasks}
                                ariaLabel={t('config.system.allowBackground')}
                                onChange={(checked) => handleChange('disableBackgroundTasks', !checked)}
                            />
                        </div>
                    </div>

                    <div className="sys-card-divider" />

                    {/* FetchUrl 使用浏览器标识 */}
                    <div className="sys-row">
                        <div className="sys-row-left">
                            <span className="sys-row-icon" aria-hidden="true">
                                <GlobeIcon size={18} />
                            </span>
                            <div className="sys-row-text">
                                <span className="sys-row-title">{t('config.system.fetchUrlUA')}</span>
                                <span className="sys-row-desc">{t('config.system.fetchUrlUADesc')}</span>
                            </div>
                        </div>
                        <div className="sys-row-controls">
                            <ToggleSwitch
                                checked={config.fetchUrlBrowserUserAgent || false}
                                ariaLabel={t('config.system.fetchUrlUA')}
                                onChange={(checked) => handleChange('fetchUrlBrowserUserAgent', checked)}
                            />
                        </div>
                    </div>

                    <div className="sys-card-divider" />

                    {/* 浏览器控制：VSCode 与 JB 同样渲染，JB 侧由 config-controller 的 setBrowserControl 承接 */}
                    <div className="sys-row">
                        <div className="sys-row-left">
                            <span className="sys-row-icon" aria-hidden="true">
                                <ChromeLogoIcon size={22} />
                            </span>
                            <div className="sys-row-text">
                                <span className="sys-row-title">
                                    {t('config.system.browserControl')}
                                    {platform === 'linux' && t('config.system.browserControlExperimentalSuffix')}
                                </span>
                                {browserControlBusy ? (
                                    <span className="sys-row-desc">
                                        {browserControlBusy === 'enabling'
                                            ? t('config.system.browserControlEnabling')
                                            : t('config.system.browserControlDisabling')}
                                    </span>
                                ) : (
                                    <a
                                        href="#"
                                        className="sys-row-link"
                                        onClick={openChromeExtensionStore}
                                    >
                                        {t('config.system.browserControlInstall')}
                                    </a>
                                )}
                            </div>
                        </div>
                        <div className="sys-row-controls">
                            <ToggleSwitch
                                checked={config.enableBrowserControl || false}
                                disabled={!!browserControlBusy}
                                busy={!!browserControlBusy}
                                ariaLabel={t('config.system.browserControl')}
                                onChange={handleBrowserControlChange}
                            />
                        </div>
                    </div>
                </div>
            </section>

            {/* 权限设置 */}
            <section className="sys-section">
                <h3 className="sys-section-title">{t('config.system.permissions')}</h3>
                <div className="sys-card">
                    <div className="sys-perm-header">
                        <div className="sys-perm-level">
                            <label htmlFor="defaultPermissionLevel" className="sys-perm-label">
                                <span className="sys-row-icon" aria-hidden="true">
                                    <ShieldCheckIcon size={18} />
                                </span>
                                <span>{t('config.system.defaultPerm')}</span>
                            </label>
                            {/* 展开的下拉列表显示「档位 + 说明」（值正文色、说明次级色），收起后框内只显示档位短名 */}
                            <div className="sys-perm-select">
                                <IconSelect
                                    id="defaultPermissionLevel"
                                    value={config.defaultPermissionLevel || defaultConfig.defaultPermissionLevel}
                                    onChange={(value) => handleChange('defaultPermissionLevel', value)}
                                    options={PERMISSION_LEVEL_OPTIONS.map(opt => ({
                                        value: opt.value,
                                        label: `${opt.value} ${t(opt.descKey)}`,
                                        labelNode: (
                                            <>
                                                <span className="sys-perm-option-value">{opt.value}</span>
                                                <span className="sys-perm-option-desc">{t(opt.descKey)}</span>
                                            </>
                                        ),
                                        selectedLabel: opt.value
                                    }))}
                                />
                            </div>
                        </div>

                        <button
                            type="button"
                            className={`sys-perm-toggle${permDetailsOpen ? ' expanded' : ''}`}
                            aria-expanded={permDetailsOpen}
                            onClick={() => setPermDetailsOpen(!permDetailsOpen)}
                        >
                            <span>{t('config.system.permDetails')}</span>
                            <span className="sys-perm-chevron" aria-hidden="true">
                                <ChevronDownIcon size={14} />
                            </span>
                        </button>
                    </div>

                    {permDetailsOpen && (
                        <div className="sys-perm-details">
                            <p className="sys-perm-subtitle">
                                {t('config.system.permSkipSubtitle')}
                            </p>
                            <div className="sys-perm-grid">
                                {SKIP_PERMISSION_ITEMS.map(item => {
                                    const checked = !!config[item.key];
                                    return (
                                        <label
                                            key={item.key}
                                            className="sys-checkbox"
                                        >
                                            <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={(e) => handleChange(item.key, e.target.checked)}
                                            />
                                            <span className="sys-checkbox-box" aria-hidden="true">
                                                {checked && <CheckIcon size={10} strokeWidth={2.8} />}
                                            </span>
                                            <span className="sys-checkbox-label">{t(item.labelKey)}</span>
                                        </label>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </section>

            {/* 提示词设置 */}
            <section className="sys-section">
                <h3 className="sys-section-title">{t('config.system.prompts')}</h3>
                <div className="sys-card sys-prompt-card">
                    <div className="sys-prompt-field">
                        <label
                            htmlFor="systemPrompt"
                            className="sys-prompt-label"
                            title={t('config.system.systemPromptDesc')}
                        >
                            {t('config.system.systemPrompt')}
                        </label>
                        <div className="sys-textarea-wrap">
                            <textarea
                                id="systemPrompt"
                                className="sys-textarea"
                                rows={3}
                                value={config.systemPrompt || ''}
                                onChange={(e) => handleChange('systemPrompt', e.target.value)}
                                placeholder={defaultConfig.systemPrompt}
                                maxLength={500}
                            />
                            <span className={`sys-textarea-counter${systemPromptCount > 450 ? ' is-warn' : ''}`}>
                                {systemPromptCount} / 500
                            </span>
                        </div>
                    </div>

                    <div className="sys-prompt-field">
                        <label
                            htmlFor="customRules"
                            className="sys-prompt-label"
                            title={t('config.system.customRulesDesc')}
                        >
                            {t('config.system.customRules')}
                        </label>
                        <div className="sys-textarea-wrap">
                            <textarea
                                id="customRules"
                                className="sys-textarea"
                                rows={5}
                                value={config.customRules || ''}
                                onChange={(e) => handleChange('customRules', e.target.value)}
                                placeholder={DEFAULT_CUSTOM_RULES[normalizeLang(config.lang)]}
                                maxLength={1000}
                            />
                            <span className={`sys-textarea-counter${customRulesCount > 900 ? ' is-warn' : ''}`}>
                                {customRulesCount} / 1000
                            </span>
                        </div>
                    </div>

                    <div className="sys-prompt-footer">
                        <div className="sys-save-feedback">
                            {promptSaveError ? (
                                <span className="sys-save-status is-error">
                                    <span className="sys-save-status-icon">
                                        <WarningCircleIcon size={15} />
                                    </span>
                                    <span>{promptSaveError}</span>
                                </span>
                            ) : promptSavedVisible ? (
                                <span className="sys-save-status is-success">
                                    <span className="sys-save-status-icon">
                                        <CheckCircleIcon size={15} />
                                    </span>
                                    <span>{t('config.system.saved')}</span>
                                </span>
                            ) : null}
                        </div>
                        <div className="sys-prompt-actions">
                            {hasUnsavedPromptChanges && (
                                <button
                                    type="button"
                                    className="sys-btn-cancel"
                                    onClick={handleCancelPrompts}
                                    disabled={promptSaving}
                                >
                                    {t('common.cancel')}
                                </button>
                            )}
                            <button
                                type="button"
                                className="sys-btn-save"
                                onClick={handleSavePrompts}
                                disabled={!hasUnsavedPromptChanges || promptSaving}
                            >
                                {t('config.system.saveChanges')}
                            </button>
                        </div>
                    </div>
                </div>
            </section>

            {/* 页底操作 */}
            <div className="sys-page-footer">
                <button type="button" className="sys-reset-btn" onClick={handleReset}>
                    {t('config.system.reset')}
                </button>
            </div>

            {message && (
                <div className={`message ${message.type}`} style={{ display: 'flex' }}>
                    {message.text}
                </div>
            )}
        </div>
    );
};

export default SystemConfig;
