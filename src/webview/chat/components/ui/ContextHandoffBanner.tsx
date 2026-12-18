import React from 'react';
import { TokenInfo } from '../../types';
import { useT } from '../../../common/i18n/react';

interface ContextHandoffBannerProps {
    tokenInfo: TokenInfo;
    onHandoff: () => void;
    onNewSession: () => void;
    onCompact: () => void;
    onDismiss: () => void;
}

function formatCompactTokens(tokens: number): string {
    if (tokens >= 1_000_000) {
        return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    }
    if (tokens >= 1_000) {
        return `${Math.round(tokens / 1_000)}K`;
    }
    return String(tokens);
}

/**
 * 上下文超过 50% 且本轮正常产出结论后，紧贴输入框上方展示的一次性建议条。
 * 提供「新建会话」「压缩会话」「交接会话」「关闭」操作，不遮挡对话正文。
 */
const ContextHandoffBanner: React.FC<ContextHandoffBannerProps> = ({
    tokenInfo,
    onHandoff,
    onNewSession,
    onCompact,
    onDismiss,
}) => {
    const t = useT();
    const percentage = tokenInfo.maxTokens > 0
        ? Math.min(Math.round((tokenInfo.useTokens / tokenInfo.maxTokens) * 100), 100)
        : 0;

    return (
        <div className="context-handoff-banner" role="status">
            <div className="context-handoff-header">
                <span className="context-handoff-icon" aria-hidden="true">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                    </svg>
                </span>
                <span className="context-handoff-text">
                    {t('chat.handoff.bannerText', {
                        percent: `${percentage}%`,
                        used: formatCompactTokens(tokenInfo.useTokens),
                        max: formatCompactTokens(tokenInfo.maxTokens),
                    })}
                </span>
                <button
                    type="button"
                    className="context-handoff-close"
                    title={t('common.close')}
                    aria-label={t('common.close')}
                    onClick={onDismiss}
                >
                    ×
                </button>
            </div>
            <div className="context-handoff-actions">
                <button
                    type="button"
                    className="context-handoff-btn secondary"
                    onClick={onNewSession}
                >
                    {t('chat.handoff.actionNewSession')}
                </button>
                <button
                    type="button"
                    className="context-handoff-btn secondary"
                    onClick={onCompact}
                >
                    {t('chat.handoff.actionCompact')}
                </button>
                <button
                    type="button"
                    className="context-handoff-btn primary"
                    onClick={onHandoff}
                >
                    {t('chat.handoff.actionHandoff')}
                </button>
            </div>
        </div>
    );
};

export default ContextHandoffBanner;
