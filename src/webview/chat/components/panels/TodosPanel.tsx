import React, { useState, useEffect, useRef } from 'react';
import { ToggleIcon, CheckIcon } from '../ui/IconButton';
import { getTodoStatusIcon } from '../../utils/symbols';

interface TodoItem {
    id: string;
    title: string;
    status: 'pending' | 'in_progress' | 'completed';
    progressText: string;
}

interface TodosPanelProps {
    todos: TodoItem[];
    onScrollToBottom?: () => void;
    /** 输入框上方其他状态条（目标 / 后台任务 / 交接提醒）的数量：数量增加（有新条出现）时自动收起面板 */
    statusBarCount?: number;
}

const TodosPanel: React.FC<TodosPanelProps> = ({ todos, onScrollToBottom, statusBarCount = 0 }) => {
    const [isExpanded, setIsExpanded] = useState(false);
    const prevStatusBarCountRef = useRef(statusBarCount);

    // 新的状态条出现时，若面板处于展开状态就收起，等同用户手动点一下折叠；不阻止之后手动展开
    useEffect(() => {
        if (statusBarCount > prevStatusBarCountRef.current) {
            setIsExpanded(false);
        }
        prevStatusBarCountRef.current = statusBarCount;
    }, [statusBarCount]);

    useEffect(() => {
        if (isExpanded && onScrollToBottom) {
            const timer = setTimeout(onScrollToBottom, 50);
            return () => clearTimeout(timer);
        }
    }, [todos.length]);
    
    if (todos.length === 0) {
        return null;
    }
    
    const handleToggle = () => {
        setIsExpanded(!isExpanded);
    };
    
    const completedCount = todos.filter(t => t.status === 'completed').length;
    const totalCount = todos.length;
    
    return (
        <div className="todos-panel">
            <div className="todos-panel-header" onClick={handleToggle}>
                <ToggleIcon isExpanded={isExpanded} />
                <span className="todos-panel-title">Todos {completedCount}/{totalCount}</span>
            </div>
            {isExpanded && (
                <div className="todos-panel-content">
                    {todos.map((todo, index) => {
                        // 正在进行的项目显示 progressText，其他状态显示 title
                        const displayText = todo.status === 'in_progress' && todo.progressText
                            ? todo.progressText
                            : todo.title;

                        // 根据状态设置不同的图标和样式
                        const statusIcon = getTodoStatusIcon(todo.status);
                        let statusClass = 'pending';

                        if (todo.status === 'completed') {
                            statusClass = 'completed';
                        } else if (todo.status === 'in_progress') {
                            statusClass = 'in-progress';
                        }

                        return (
                            <div key={todo.id} className={`todo-panel-item ${statusClass}`}>
                                <span className={`todo-panel-circle ${statusClass}`}>
                                    {todo.status === 'completed' ? <CheckIcon /> : statusIcon}
                                </span>
                                <span className="todo-panel-text">{displayText}</span>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default TodosPanel;

