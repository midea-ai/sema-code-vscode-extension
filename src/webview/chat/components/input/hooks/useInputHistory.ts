import { useState } from 'react';
import { InputHistoryItem } from '../../../types';

const MAX_HISTORY = 50;

export interface UseInputHistoryReturn {
    inputHistory: string[];
    historyIndex: number;
    addToHistory: (text: string) => string | null;
    navigateHistory: (direction: 'up' | 'down', currentInput: string) => string;
    resetNavigation: () => void;
    exitNavigation: () => void;
    initializeHistory: (items: InputHistoryItem[]) => void;
}

export const useInputHistory = (): UseInputHistoryReturn => {
    const [inputHistory, setInputHistory] = useState<string[]>([]);
    const [historyIndex, setHistoryIndex] = useState<number>(-1);
    const [tempInput, setTempInput] = useState<string>('');

    const addToHistory = (text: string): string | null => {
        if (!text) return null;
        const lastItem = inputHistory[inputHistory.length - 1];
        if (lastItem === text) return null;

        const newHistory = [...inputHistory, text];
        if (newHistory.length > MAX_HISTORY) newHistory.shift();
        setInputHistory(newHistory);
        return text;
    };

    const navigateHistory = (direction: 'up' | 'down', currentInput: string): string => {
        if (direction === 'up' && inputHistory.length > 0) {
            if (historyIndex === -1) {
                setTempInput(currentInput);
                setHistoryIndex(inputHistory.length - 1);
                return inputHistory[inputHistory.length - 1];
            } else if (historyIndex > 0) {
                const newIndex = historyIndex - 1;
                setHistoryIndex(newIndex);
                return inputHistory[newIndex];
            }
        } else if (direction === 'down' && historyIndex !== -1) {
            if (historyIndex < inputHistory.length - 1) {
                const newIndex = historyIndex + 1;
                setHistoryIndex(newIndex);
                return inputHistory[newIndex];
            } else {
                setHistoryIndex(-1);
                return tempInput;
            }
        }
        return currentInput;
    };

    const resetNavigation = () => {
        setHistoryIndex(-1);
        setTempInput('');
    };

    const exitNavigation = () => {
        setHistoryIndex(-1);
        setTempInput('');
    };

    const initializeHistory = (items: InputHistoryItem[]) => {
        const normalized = items
            .filter(it => it && typeof it.text === 'string')
            .map(it => it.text);
        setInputHistory(normalized.slice(-MAX_HISTORY));
        setHistoryIndex(-1);
        setTempInput('');
    };

    return {
        inputHistory,
        historyIndex,
        addToHistory,
        navigateHistory,
        resetNavigation,
        exitNavigation,
        initializeHistory
    };
};
