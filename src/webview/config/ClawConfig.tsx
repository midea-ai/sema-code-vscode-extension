import React, { useEffect, useRef, useState } from 'react';
import { VscodeApi } from './types';
import { useT, I18nKey } from '../common/i18n/react';
import {
    CheckCircleIcon,
    CheckIcon,
    ChevronUpIcon,
    ClockIcon,
    FeishuLogoIcon,
    InfoCircleIcon,
    MessageCircleMoreIcon,
    MoreHorizontalIcon,
    PaperclipIcon,
    RefreshIcon,
    ScanQrIcon,
    WarningCircleIcon,
    WeChatLogoIcon,
} from './utils/svgIcons';
import IconSelect, { IconSelectOption } from './IconSelect';
import './style/section.css';
import './style/claw.css';

const DEFAULT_REPLY_STYLE = '- 简洁回答';
const REPLY_STYLE_MAX_LENGTH = 500;
const FEISHU_OPEN_PLATFORM_URL = 'https://open.feishu.cn/app';

interface ClawConfigProps {
    vscode: VscodeApi;
}

type ChannelId = 'wechat' | 'feishu';

interface IntegrationSource {
    id: ChannelId;
    nameKey: I18nKey;
    descKey: I18nKey;
    messagingKey: I18nKey;
    recommended?: boolean;
}

// 远程入口来源（文案为 key，渲染期经 t() 取值）。
const SOURCES: IntegrationSource[] = [
    {
        id: 'wechat',
        nameKey: 'config.claw.wechat.name',
        descKey: 'config.claw.wechat.desc',
        messagingKey: 'config.claw.wechatMessaging',
        recommended: true,
    },
    {
        id: 'feishu',
        nameKey: 'config.claw.feishu.name',
        descKey: 'config.claw.feishu.desc',
        messagingKey: 'config.claw.feishuMessaging',
    },
];

/**
 * Claw 远程入口配置页：扫码绑定（持久）+ 开启/关闭（运行时，不持久化）。
 * 所有重型逻辑都在扩展端按需懒载；这里只发消息、显示状态。
 */
const ClawConfig: React.FC<ClawConfigProps> = ({ vscode }) => {
    const t = useT();
    const [bound, setBound] = useState(false);
    const [enabled, setEnabled] = useState(false);
    const [occupancy, setOccupancy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [qrcode, setQrcode] = useState<string | null>(null);
    const [expired, setExpired] = useState(false);
    const [hint, setHint] = useState<string | null>(null);
    const [verifyNeeded, setVerifyNeeded] = useState(false);
    const [verifyCode, setVerifyCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [openSource, setOpenSource] = useState<ChannelId | null>(null);
    const [moreMenuOpen, setMoreMenuOpen] = useState(false);
    const [feishuModalOpen, setFeishuModalOpen] = useState(false);
    const [feishuAppId, setFeishuAppId] = useState('');
    const [feishuAppSecret, setFeishuAppSecret] = useState('');
    const [feishuSecretVisible, setFeishuSecretVisible] = useState(false);
    const [feishuError, setFeishuError] = useState<string | null>(null);
    // 当前绑定的平台（'wechat' | 'feishu' | null）：决定哪张卡可配置——单频道，二选一。
    const [platform, setPlatform] = useState<string | null>(null);
    const [fileTransferEnabled, setFileTransferEnabled] = useState(false);
    const [fileTransferBusy, setFileTransferBusy] = useState(false);
    // 空闲自动清空上下文时长（分钟，0 = 永不）；默认与后端一致为 120 分钟（2 小时）。
    const [autoClearIdleMinutes, setAutoClearIdleMinutes] = useState(120);
    // 远程回答风格提示（留空表示不额外约束）
    const [replyStyle, setReplyStyle] = useState(DEFAULT_REPLY_STYLE);
    const [savedReplyStyle, setSavedReplyStyle] = useState(DEFAULT_REPLY_STYLE);
    const [replyStyleSaving, setReplyStyleSaving] = useState(false);
    const [replyStyleSavedVisible, setReplyStyleSavedVisible] = useState(false);
    const [replyStyleSaveError, setReplyStyleSaveError] = useState<string | null>(null);
    const savedReplyStyleRef = useRef(DEFAULT_REPLY_STYLE);
    const savedToastTimerRef = useRef<number | null>(null);
    // 标记当前二维码是否已展示：用于区分首张二维码与后端自动刷新（不自动换图，转为「已过期」）
    const qrShownRef = useRef(false);
    const moreMenuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            const m = event.data;
            switch (m.command) {
                case 'clawStatus':
                    setBound(!!m.data.bound);
                    setEnabled(!!m.data.enabled);
                    setPlatform(m.data.platform ?? null);
                    setOccupancy(m.data.occupancy ? m.data.occupancy.projectPath : null);
                    setError(m.data.error ?? null);
                    if (typeof m.data.fileTransferEnabled === 'boolean') setFileTransferEnabled(m.data.fileTransferEnabled);
                    if (typeof m.data.autoClearIdleMinutes === 'number') setAutoClearIdleMinutes(m.data.autoClearIdleMinutes);
                    if (typeof m.data.replyStyle === 'string') {
                        const incoming = m.data.replyStyle;
                        const prevSaved = savedReplyStyleRef.current;
                        savedReplyStyleRef.current = incoming;
                        setSavedReplyStyle(incoming);
                        // 仅在输入框未处于未保存编辑状态，或刚保存完同步新值时覆盖输入内容
                        setReplyStyle((cur) => (cur === prevSaved || cur === incoming ? incoming : cur));
                    }
                    if (!m.data.bound) setMoreMenuOpen(false);
                    setBusy(false);
                    setFileTransferBusy(false);
                    break;
                case 'clawQrCode':
                    // 首张二维码：展示；之后后端推来的刷新二维码：不自动替换，标记过期等用户手动刷新。
                    if (qrShownRef.current) {
                        setExpired(true);
                    } else {
                        qrShownRef.current = true;
                        setQrcode(m.data.qrcodeDataUrl ?? null);
                        setExpired(false);
                        setHint(null);
                    }
                    setVerifyNeeded(false);
                    setBusy(false);
                    break;
                case 'clawVerifyCodeNeeded':
                    setVerifyNeeded(true);
                    break;
                case 'clawBindResult':
                    setBusy(false);
                    setVerifyNeeded(false);
                    if (m.data.connected) {
                        qrShownRef.current = false;
                        setQrcode(null);
                        setExpired(false);
                        setHint(null);
                        setOpenSource(null);
                        setFeishuModalOpen(false);
                        setFeishuSecretVisible(false);
                        setFeishuError(null);
                    } else {
                        setHint(m.data.message || t('config.claw.bindIncomplete'));       // 微信扫码区提示
                        setFeishuError(m.data.message || t('config.claw.connectFailed'));   // 飞书模态区提示
                    }
                    break;
                case 'clawReplyStyleSaveResult':
                    setReplyStyleSaving(false);
                    if (m.data?.ok) {
                        const saved = typeof m.data.value === 'string' ? m.data.value : savedReplyStyleRef.current;
                        savedReplyStyleRef.current = saved;
                        setSavedReplyStyle(saved);
                        setReplyStyle(saved);
                        setReplyStyleSaveError(null);
                        setReplyStyleSavedVisible(true);
                        if (savedToastTimerRef.current !== null) {
                            window.clearTimeout(savedToastTimerRef.current);
                        }
                        savedToastTimerRef.current = window.setTimeout(() => {
                            setReplyStyleSavedVisible(false);
                            savedToastTimerRef.current = null;
                        }, 2000);
                    } else {
                        setReplyStyleSavedVisible(false);
                        const err = typeof m.data?.error === 'string' ? m.data.error.trim() : '';
                        setReplyStyleSaveError(
                            err ? t('config.claw.saveFailedDetail', { error: err }) : t('config.claw.saveFailed'),
                        );
                    }
                    break;
            }
        };
        window.addEventListener('message', onMessage);
        vscode.postMessage({ command: 'clawLoadStatus' });
        return () => {
            window.removeEventListener('message', onMessage);
            if (savedToastTimerRef.current !== null) {
                window.clearTimeout(savedToastTimerRef.current);
                savedToastTimerRef.current = null;
            }
        };
    }, []);

    // 点击外部或按 Escape 关闭右上角「…」菜单
    useEffect(() => {
        if (!moreMenuOpen) return;
        const onMouseDown = (e: MouseEvent) => {
            if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
                setMoreMenuOpen(false);
            }
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setMoreMenuOpen(false);
        };
        document.addEventListener('mousedown', onMouseDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onMouseDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [moreMenuOpen]);

    // 按 Escape 关闭连接飞书弹窗
    useEffect(() => {
        if (!feishuModalOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !busy) {
                setFeishuModalOpen(false);
                setFeishuSecretVisible(false);
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [feishuModalOpen, busy]);

    const startBind = () => {
        qrShownRef.current = false;
        setBusy(true);
        setError(null);
        setQrcode(null);
        setExpired(false);
        setVerifyNeeded(false);
        setHint(t('config.claw.generatingQr'));
        vscode.postMessage({ command: 'clawStartBind' });
    };

    const submitVerifyCode = () => {
        if (!verifyCode.trim()) return;
        vscode.postMessage({ command: 'clawSubmitVerifyCode', code: verifyCode.trim() });
        setVerifyNeeded(false);
        setVerifyCode('');
        setHint(t('config.claw.verifying'));
    };

    const unbind = () => {
        setMoreMenuOpen(false);
        vscode.postMessage({ command: 'clawUnbind' });
        qrShownRef.current = false;
        setQrcode(null);
        setExpired(false);
        setHint(null);
        setOpenSource(null);
    };

    const toggleEnable = () => {
        if (busy) return;
        setBusy(true);
        setError(null);
        setOccupancy(null);
        vscode.postMessage({ command: enabled ? 'clawDisable' : 'clawEnable' });
    };

    const toggleFileTransferEnabled = (checked: boolean) => {
        if (!enabled || fileTransferBusy) return;
        setFileTransferEnabled(checked);
        setFileTransferBusy(true);
        vscode.postMessage({ command: 'clawSaveFileTransferEnabled', value: checked });
    };

    const changeAutoClearIdleMinutes = (raw: string) => {
        const minutes = Number(raw);
        if (!Number.isFinite(minutes) || minutes < 0) return;
        setAutoClearIdleMinutes(minutes);
        vscode.postMessage({ command: 'clawSaveAutoClearIdleMinutes', value: minutes });
    };

    const hasUnsavedReplyStyle = replyStyle !== savedReplyStyle;

    const handleReplyStyleChange = (value: string) => {
        setReplyStyle(value);
        if (replyStyleSavedVisible) {
            setReplyStyleSavedVisible(false);
            if (savedToastTimerRef.current !== null) {
                window.clearTimeout(savedToastTimerRef.current);
                savedToastTimerRef.current = null;
            }
        }
    };

    const saveReplyStyle = () => {
        if (!hasUnsavedReplyStyle || replyStyleSaving) return;
        const next = replyStyle.slice(0, REPLY_STYLE_MAX_LENGTH);
        setReplyStyle(next);
        setReplyStyleSaving(true);
        setReplyStyleSaveError(null);
        setReplyStyleSavedVisible(false);
        vscode.postMessage({ command: 'clawSaveReplyStyle', value: next });
    };

    const cancelReplyStyle = () => {
        setReplyStyle(savedReplyStyle);
        setReplyStyleSaveError(null);
        setReplyStyleSavedVisible(false);
    };

    const autoClearOptions: IconSelectOption[] = [
        { value: '0', label: t('config.claw.autoClearIdle.never') },
        { value: '30', label: t('config.claw.autoClearIdle.30m') },
        { value: '60', label: t('config.claw.autoClearIdle.1h') },
        { value: '120', label: t('config.claw.autoClearIdle.2h') },
        { value: '240', label: t('config.claw.autoClearIdle.4h') },
        { value: '480', label: t('config.claw.autoClearIdle.8h') },
        { value: '1440', label: t('config.claw.autoClearIdle.24h') },
    ];

    const autoClearDesc = autoClearIdleMinutes === 0
        ? t('config.claw.autoClearIdleDescNever')
        : t('config.claw.autoClearIdleDescWithTime');

    const closeFeishuModal = () => {
        if (busy) return;
        setFeishuModalOpen(false);
        setFeishuSecretVisible(false);
    };

    const openFeishuCredentialsGuide = () => {
        vscode.postMessage({ command: 'openExternal', url: FEISHU_OPEN_PLATFORM_URL });
    };

    const connectFeishu = () => {
        if (busy) return;
        if (!feishuAppId.trim() || !feishuAppSecret.trim()) {
            setFeishuError(t('config.claw.feishuCredsRequired'));
            return;
        }
        setBusy(true);
        setFeishuError(null);
        vscode.postMessage({ command: 'clawBindFeishu', appId: feishuAppId.trim(), appSecret: feishuAppSecret.trim() });
    };

    const handleUnboundAction = (id: ChannelId) => {
        // 单频道：已绑定其它平台时禁止配置，必须先解绑。
        if (bound && platform && platform !== id) return;

        if (id === 'feishu') {
            setFeishuError(null);
            setFeishuSecretVisible(false);
            setFeishuModalOpen(true);
            return;
        }
        setOpenSource('wechat');
        startBind();
    };

    const renderBrandIcon = (id: ChannelId) => (
        <div className={`claw-brand-icon ${id}`}>
            {id === 'wechat' ? <WeChatLogoIcon size={24} /> : <FeishuLogoIcon size={24} />}
        </div>
    );

    const renderFeishuModal = () => (
        <div className="section-modal-overlay" onClick={closeFeishuModal}>
            <div className="section-modal claw-feishu-modal" onClick={(e) => e.stopPropagation()}>
                <div className="claw-feishu-modal-head">
                    <h3 className="claw-feishu-modal-title">{t('config.claw.connectFeishu')}</h3>
                    <button
                        type="button"
                        className="claw-feishu-help-link"
                        onClick={openFeishuCredentialsGuide}
                    >
                        {t('config.claw.feishuGetCreds')}
                    </button>
                </div>
                <p className="claw-feishu-modal-desc">
                    {t('config.claw.feishuModalDesc')}
                </p>
                <div className="claw-feishu-form">
                    <div className="claw-feishu-field">
                        <label htmlFor="feishu-app-id">{t('config.claw.feishuAppId')}</label>
                        <input
                            id="feishu-app-id"
                            type="text"
                            value={feishuAppId}
                            onChange={(e) => setFeishuAppId(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') connectFeishu(); }}
                            placeholder={t('config.claw.feishuAppIdPlaceholder')}
                        />
                    </div>
                    <div className="claw-feishu-field">
                        <label htmlFor="feishu-app-secret">{t('config.claw.feishuAppSecret')}</label>
                        <div className="input-group">
                            <input
                                id="feishu-app-secret"
                                type={feishuSecretVisible ? 'text' : 'password'}
                                value={feishuAppSecret}
                                onChange={(e) => setFeishuAppSecret(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') connectFeishu(); }}
                                placeholder={t('config.claw.feishuAppSecretPlaceholder')}
                            />
                            <span
                                className={`input-icon ${feishuSecretVisible ? 'hide-password' : 'show-password'}`}
                                onClick={() => setFeishuSecretVisible((v) => !v)}
                                title={feishuSecretVisible ? t('config.claw.feishuHideSecret') : t('config.claw.feishuShowSecret')}
                                aria-label={feishuSecretVisible ? t('config.claw.feishuHideSecret') : t('config.claw.feishuShowSecret')}
                            />
                        </div>
                    </div>
                </div>
                {feishuError && (
                    <div className="claw-alert-danger" style={{ marginTop: 14 }}>{feishuError}</div>
                )}
                <div className="claw-feishu-modal-footer">
                    <button type="button" className="claw-btn-secondary" onClick={closeFeishuModal} disabled={busy}>
                        {t('common.cancel')}
                    </button>
                    <button type="button" className="claw-btn-primary" onClick={connectFeishu} disabled={busy}>
                        {busy ? t('config.claw.connecting') : t('config.claw.connectFeishu')}
                    </button>
                </div>
            </div>
        </div>
    );

    // 扫码中面板（仅微信未绑定展开时展示）
    const renderQrBody = () => {
        const statusText = expired
            ? t('config.claw.qrExpired')
            : (hint || t('config.claw.waitingScan'));

        return (
            <>
                <div className="claw-card-divider" />
                <div className="claw-qr-body">
                    <div className="claw-qr-box">
                        {qrcode ? (
                            <>
                                <img
                                    src={qrcode}
                                    alt={t('config.claw.qrAlt')}
                                    className={`claw-qr-img${expired ? ' is-expired' : ''}`}
                                />
                                {expired && (
                                    <div className="claw-qr-expired-mask">
                                        <span>{t('config.claw.qrExpired')}</span>
                                        <button
                                            type="button"
                                            className="claw-qr-mask-btn"
                                            onClick={startBind}
                                            disabled={busy}
                                        >
                                            <RefreshIcon size={13} />
                                            <span>{t('common.refresh')}</span>
                                        </button>
                                    </div>
                                )}
                            </>
                        ) : expired ? (
                            <div className="claw-qr-placeholder">
                                <span>{t('config.claw.qrExpired')}</span>
                                <button
                                    type="button"
                                    className="claw-qr-mask-btn"
                                    onClick={startBind}
                                    disabled={busy}
                                >
                                    <RefreshIcon size={13} />
                                    <span>{t('common.refresh')}</span>
                                </button>
                            </div>
                        ) : (
                            <div className="claw-qr-placeholder">
                                <span className="claw-qr-spinner" />
                                <span>{hint || t('config.claw.generatingQr')}</span>
                            </div>
                        )}
                    </div>

                    <div className="claw-qr-guide">
                        <h3 className="claw-qr-guide-title">{t('config.claw.qrTitle')}</h3>
                        <ol className="claw-qr-steps">
                            <li className="claw-qr-step">
                                <span className="claw-qr-step-num">1</span>
                                <span>{t('config.claw.qrStep1')}</span>
                            </li>
                            <li className="claw-qr-step">
                                <span className="claw-qr-step-num">2</span>
                                <span>{t('config.claw.qrStep2')}</span>
                            </li>
                            <li className="claw-qr-step">
                                <span className="claw-qr-step-num">3</span>
                                <span>{t('config.claw.qrStep3')}</span>
                            </li>
                        </ol>

                        <div className="claw-qr-footer">
                            <span className={`claw-qr-status${expired ? ' is-warning' : ''}`}>
                                {statusText}
                            </span>
                            <button
                                type="button"
                                className="claw-qr-refresh-btn"
                                onClick={startBind}
                                disabled={busy}
                            >
                                <span className={busy ? 'claw-spin' : undefined} style={{ display: 'inline-flex' }}>
                                    <RefreshIcon size={14} />
                                </span>
                                <span>{t('common.refresh')}</span>
                            </button>
                        </div>

                        {verifyNeeded && (
                            <div className="claw-verify-row">
                                <input
                                    type="text"
                                    value={verifyCode}
                                    onChange={(e) => setVerifyCode(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') submitVerifyCode();
                                    }}
                                    placeholder={t('config.claw.verifyCodePlaceholder')}
                                />
                                <button
                                    type="button"
                                    className="claw-btn-primary claw-btn-sm"
                                    onClick={submitVerifyCode}
                                >
                                    {t('common.submit')}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </>
        );
    };

    // 已绑定卡片内容：待开启 / 运行中
    const renderBoundCard = (src: IntegrationSource) => {
        const fileTransferDisabled = !enabled || fileTransferBusy;

        return (
            <div className="claw-card" key={src.id}>
                <div className="claw-card-header is-compact">
                    {renderBrandIcon(src.id)}
                    <div className="claw-card-title-row">
                        <span className="claw-card-name">{t(src.nameKey)}</span>
                        <span className="claw-badge claw-badge-success">
                            <CheckIcon size={12} />
                            <span>{t('config.claw.bound')}</span>
                        </span>
                    </div>
                    <div className="claw-card-actions">
                        <div className="claw-more-wrapper" ref={moreMenuRef}>
                            <button
                                type="button"
                                className="claw-icon-btn"
                                onClick={() => setMoreMenuOpen((v) => !v)}
                                aria-label={t('config.claw.moreActions')}
                                aria-expanded={moreMenuOpen}
                            >
                                <MoreHorizontalIcon size={18} />
                            </button>
                            {moreMenuOpen && (
                                <div className="claw-more-menu" role="menu">
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="claw-more-item danger"
                                        onClick={unbind}
                                        disabled={enabled || busy}
                                        title={enabled ? t('config.claw.unbindDisabledTip') : undefined}
                                    >
                                        {t('config.claw.unbind')}
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                <div className="claw-card-divider" />

                <div className="claw-feature-list">
                    <label
                        className="claw-feature-row"
                        title={enabled ? t('config.claw.runningExclusive') : t('config.claw.ready')}
                    >
                        <span className="claw-feature-left">
                            <span className="claw-feature-icon">
                                <MessageCircleMoreIcon size={18} />
                            </span>
                            <span className="claw-feature-label">{t(src.messagingKey)}</span>
                        </span>
                        <span className="claw-feature-right">
                            <span className={`claw-status-indicator ${enabled ? 'is-running' : 'is-idle'}`}>
                                <span className="claw-status-dot" />
                                <span>{enabled ? t('config.claw.running') : t('config.claw.pendingEnable')}</span>
                            </span>
                            <span className={`claw-switch${busy ? ' is-busy' : ''}`}>
                                <input
                                    type="checkbox"
                                    checked={enabled}
                                    disabled={busy}
                                    onChange={toggleEnable}
                                />
                                <span className="claw-switch-track" />
                            </span>
                        </span>
                    </label>

                    <label
                        className={`claw-feature-row${!enabled ? ' is-disabled' : ''}`}
                        title={enabled ? t('config.claw.fileTransferEnabledTip') : t('config.claw.fileTransferNeedMessagingTip')}
                    >
                        <span className="claw-feature-left">
                            <span className="claw-feature-icon">
                                <PaperclipIcon size={17} />
                            </span>
                            <span className="claw-feature-label">{t('config.claw.fileTransferEnabled')}</span>
                        </span>
                        <span className="claw-feature-right">
                            <span className={`claw-switch${fileTransferBusy ? ' is-busy' : ''}`}>
                                <input
                                    type="checkbox"
                                    checked={enabled && fileTransferEnabled}
                                    disabled={fileTransferDisabled}
                                    onChange={(e) => toggleFileTransferEnabled(e.target.checked)}
                                />
                                <span className="claw-switch-track" />
                            </span>
                        </span>
                    </label>
                </div>

                {(occupancy || error) && (
                    <div className="claw-inline-alerts">
                        {occupancy && (
                            <div className="claw-alert-danger">
                                {t('config.claw.occupied', { path: occupancy })}
                            </div>
                        )}
                        {error && (
                            <div className="claw-alert-danger">{error}</div>
                        )}
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className="page-stack claw-config">
            <div className="claw-page-head">
                <div className="claw-page-title-row">
                    <h2 className="page-title">{t('config.claw.title')}</h2>
                    <span className="claw-beta-badge">{t('config.claw.beta')}</span>
                </div>
                <span className="claw-head-info" title={t('config.claw.titleTip')}>
                    <InfoCircleIcon size={17} />
                </span>
            </div>

            <div className="claw-channel-list">
                {SOURCES.map((src) => {
                    const isActive = platform === src.id && bound;
                    const isScanning = src.id === 'wechat' && !isActive && openSource === 'wechat';
                    const lockedByOther = bound && platform !== null && platform !== src.id;

                    // 状态 3 & 4：待开启 / 运行中
                    if (isActive) {
                        return renderBoundCard(src);
                    }

                    // 状态 2：扫码中（微信）
                    if (isScanning) {
                        return (
                            <div className="claw-card" key={src.id}>
                                <div className="claw-card-header is-compact">
                                    {renderBrandIcon(src.id)}
                                    <div className="claw-card-title-row">
                                        <span className="claw-card-name">{t(src.nameKey)}</span>
                                    </div>
                                    <div className="claw-card-actions">
                                        <button
                                            type="button"
                                            className="claw-icon-btn"
                                            onClick={() => setOpenSource(null)}
                                            aria-label={t('common.collapse')}
                                            title={t('common.collapse')}
                                        >
                                            <ChevronUpIcon size={17} />
                                        </button>
                                    </div>
                                </div>
                                {renderQrBody()}
                            </div>
                        );
                    }

                    // 状态 1：未绑定
                    return (
                        <div className={`claw-card${lockedByOther ? ' is-locked' : ''}`} key={src.id}>
                            <div className="claw-card-header">
                                {renderBrandIcon(src.id)}
                                <div className="claw-card-info">
                                    <div className="claw-card-title-row">
                                        <span className="claw-card-name">{t(src.nameKey)}</span>
                                        {src.recommended && (
                                            <span className="claw-badge claw-badge-success">
                                                {t('config.claw.recommended')}
                                            </span>
                                        )}
                                    </div>
                                    <div className="claw-card-desc">{t(src.descKey)}</div>
                                </div>
                                <div className="claw-card-actions">
                                    {src.id === 'wechat' ? (
                                        <button
                                            type="button"
                                            className="claw-btn-primary"
                                            onClick={() => handleUnboundAction(src.id)}
                                            disabled={lockedByOther}
                                            title={lockedByOther ? t('config.claw.lockedByOther') : undefined}
                                        >
                                            <ScanQrIcon size={15} />
                                            <span>{t('config.claw.scanBind')}</span>
                                        </button>
                                    ) : (
                                        <button
                                            type="button"
                                            className="claw-btn-secondary"
                                            onClick={() => handleUnboundAction(src.id)}
                                            disabled={lockedByOther}
                                            title={lockedByOther ? t('config.claw.lockedByOther') : undefined}
                                        >
                                            <span>{t('config.claw.configureApp')}</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>

            {feishuModalOpen && renderFeishuModal()}

            <div className="claw-general-section">
                <h3 className="claw-section-title">{t('config.claw.displayTitle')}</h3>
                <div className="claw-card">
                    <div className="claw-setting-card">
                        <span className="claw-setting-icon">
                            <ClockIcon size={18} />
                        </span>
                        <span className="claw-setting-text">
                            <span className="claw-setting-title">{t('config.claw.autoClearIdle')}</span>
                            <span className="claw-setting-desc">{autoClearDesc}</span>
                        </span>
                        <div className="claw-idle-select">
                            <IconSelect
                                value={String(autoClearIdleMinutes)}
                                options={autoClearOptions}
                                onChange={changeAutoClearIdleMinutes}
                            />
                        </div>
                    </div>

                    <div className="claw-card-divider" />

                    <div className="claw-style-block">
                        <div className="claw-style-header">
                            <label htmlFor="claw-reply-style" className="claw-setting-title">
                                {t('config.claw.replyStyle')}
                            </label>
                        </div>
                        <div className="claw-style-editor">
                            <div className="claw-style-input-wrap">
                                <textarea
                                    id="claw-reply-style"
                                    className="claw-style-textarea"
                                    rows={3}
                                    maxLength={REPLY_STYLE_MAX_LENGTH}
                                    value={replyStyle}
                                    onChange={(e) => handleReplyStyleChange(e.target.value)}
                                    placeholder={t('config.claw.replyStylePlaceholder')}
                                />
                                <span className={`claw-style-counter${replyStyle.length > 450 ? ' is-warn' : ''}`}>
                                    {replyStyle.length} / {REPLY_STYLE_MAX_LENGTH}
                                </span>
                            </div>
                            <div className="claw-style-footer">
                                <div className="claw-save-feedback">
                                    {replyStyleSaveError ? (
                                        <span className="claw-save-status is-error">
                                            <span className="claw-save-status-icon">
                                                <WarningCircleIcon size={15} />
                                            </span>
                                            <span>{replyStyleSaveError}</span>
                                        </span>
                                    ) : replyStyleSavedVisible ? (
                                        <span className="claw-save-status is-success">
                                            <span className="claw-save-status-icon">
                                                <CheckCircleIcon size={15} />
                                            </span>
                                            <span>{t('config.claw.saved')}</span>
                                        </span>
                                    ) : null}
                                </div>
                                <div className="claw-style-actions">
                                    {hasUnsavedReplyStyle && (
                                        <button
                                            type="button"
                                            className="claw-cancel-btn"
                                            onClick={cancelReplyStyle}
                                            disabled={replyStyleSaving}
                                        >
                                            {t('common.cancel')}
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="claw-save-btn"
                                        onClick={saveReplyStyle}
                                        disabled={!hasUnsavedReplyStyle || replyStyleSaving}
                                    >
                                        {t('config.claw.saveChanges')}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default ClawConfig;
