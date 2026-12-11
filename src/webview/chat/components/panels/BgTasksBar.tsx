import React, { useEffect, useState } from 'react';
import { BgTaskItem, BgTaskType } from '../../types';
import { useT } from '../../../common/i18n/react';

interface BgTasksBarProps {
    tasks: BgTaskItem[];
    /** 点击主行打开后台任务管理页；单任务传 taskId 直达详情，多任务不传展示列表 */
    onOpen: (taskId?: string) => void;
    onStop: (taskId: string) => void;
    onStopAll: () => void;
}

const ICON_PROPS = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
};

const TerminalIcon: React.FC<{ size?: number }> = ({ size = 12 }) => (
    <svg {...ICON_PROPS} width={size} height={size}>
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
    </svg>
);

const BotIcon: React.FC<{ size?: number }> = ({ size = 12 }) => (
    <svg {...ICON_PROPS} width={size} height={size}>
        <path d="M12 8V4H8" />
        <rect width="16" height="12" x="4" y="8" rx="2" />
        <path d="M2 14h2" />
        <path d="M20 14h2" />
        <path d="M15 13v2" />
        <path d="M9 13v2" />
    </svg>
);

const PlugIcon: React.FC<{ size?: number }> = ({ size = 12 }) => (
    <svg {...ICON_PROPS} width={size} height={size}>
        <path d="M12 22v-5" />
        <path d="M9 8V2" />
        <path d="M15 8V2" />
        <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
    </svg>
);

const StopSquareIcon: React.FC = () => (
    <svg width={10} height={10} viewBox="0 0 24 24" fill="currentColor">
        <rect x="4" y="4" width="16" height="16" rx="2" />
    </svg>
);

function TaskTypeIcon({ type, size = 12 }: { type: BgTaskType; size?: number }) {
    if (type === 'SubAgent') return <BotIcon size={size} />;
    if (type === 'MCPTool') return <PlugIcon size={size} />;
    return <TerminalIcon size={size} />;
}

function formatElapsed(startTime: number, now: number): string {
    const sec = Math.max(0, Math.floor((now - startTime) / 1000));
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m < 60) return s > 0 ? `${m}m ${s}s` : `${m}m`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
}

function taskTitle(task: BgTaskItem): string {
    const oneLine = (task.command || task.taskId).replace(/\s+/g, ' ').trim();
    if (task.type === 'SubAgent' && task.agentType) return `${task.agentType} · ${oneLine}`;
    return oneLine;
}

function summaryBreakdown(tasks: BgTaskItem[]): string {
    let shell = 0, agent = 0, mcp = 0;
    for (const item of tasks) {
        if (item.type === 'SubAgent') agent++;
        else if (item.type === 'MCPTool') mcp++;
        else shell++;
    }
    const parts: string[] = [];
    if (shell) parts.push(`${shell} Shell`);
    if (agent) parts.push(`${agent} Agent`);
    if (mcp) parts.push(`${mcp} MCP`);
    return parts.join(' · ');
}

/**
 * 后台任务状态条：挂在输入框上方的面板栏（与长期目标条同层同构），只在存在运行中后台任务时显示。
 * - 单任务：单行直显「后台任务 + 类型图标 + 标题 + 耗时」，点击打开后台任务管理页直达该任务，右侧提供停止按钮
 * - 多任务：汇总数量与分类（Shell / Agent / MCP），点击打开后台任务管理页，右侧提供全部停止按钮
 */
const BgTasksBar: React.FC<BgTasksBarProps> = ({ tasks, onOpen, onStop, onStopAll }) => {
    const t = useT();
    const [now, setNow] = useState(() => Date.now());
    const [stoppingIds, setStoppingIds] = useState<Set<string>>(() => new Set());
    const [stoppingAll, setStoppingAll] = useState(false);

    const single = tasks.length === 1 ? tasks[0] : null;

    useEffect(() => {
        if (!single) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [single?.taskId]);

    useEffect(() => {
        const activeIds = new Set(tasks.map(item => item.taskId));
        setStoppingIds(prev => {
            if (prev.size === 0) return prev;
            const next = new Set<string>();
            for (const id of prev) {
                if (activeIds.has(id)) next.add(id);
            }
            return next.size === prev.size ? prev : next;
        });
        if (tasks.length <= 1) setStoppingAll(false);
    }, [tasks]);

    const handleStopOne = (taskId: string) => {
        if (stoppingIds.has(taskId)) return;
        setStoppingIds(prev => new Set(prev).add(taskId));
        onStop(taskId);
    };

    const handleStopAll = () => {
        if (stoppingAll) return;
        setStoppingAll(true);
        onStopAll();
    };

    return (
        <div className="bg-tasks-bar">
            <button
                type="button"
                className="bg-tasks-bar-main"
                title={t('bgTasks.openManager')}
                onClick={() => onOpen(single ? single.taskId : undefined)}
            >
                <span className="tool-row-spinner bg-tasks-bar-spinner" />
                {single ? (
                    <>
                        <span className="bg-tasks-bar-label">{t('bgTasks.singleLabel')}</span>
                        <span className="bg-tasks-bar-type-icon"><TaskTypeIcon type={single.type} size={12} /></span>
                        <span className="bg-tasks-bar-title">{taskTitle(single)}</span>
                        <span className="bg-tasks-bar-elapsed">{formatElapsed(single.startTime, now)}</span>
                    </>
                ) : (
                    <>
                        <span className="bg-tasks-bar-label">{t('bgTasks.runningCount', { n: tasks.length })}</span>
                        <span className="bg-tasks-bar-title">{summaryBreakdown(tasks)}</span>
                    </>
                )}
            </button>
            {single ? (
                <button
                    type="button"
                    className="bg-tasks-bar-stop-btn"
                    title={t('bgTasks.stop')}
                    disabled={stoppingIds.has(single.taskId)}
                    onClick={() => handleStopOne(single.taskId)}
                >
                    <StopSquareIcon />
                </button>
            ) : (
                <button
                    type="button"
                    className="bg-tasks-bar-stop-all"
                    disabled={stoppingAll}
                    onClick={handleStopAll}
                >
                    {t('bgTasks.stopAll')}
                </button>
            )}
        </div>
    );
};

export default BgTasksBar;
