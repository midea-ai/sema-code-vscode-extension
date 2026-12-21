import React from 'react';
import { VscodeApi } from '../../types';
import { ToolContent } from '../../types';
import { hasTextSelection } from '../../utils/selection';
import { FileTextIcon } from '../../components/ui/IconButton';
import ToolRowHeader from './ToolRowHeader';
import { useT } from '../../../common/i18n/react';
import { baseName, displayPath } from '../../utils/pathDisplay';

interface ReadBlockProps {
    content: ToolContent;
    vscode: VscodeApi;
}

const ReadBlock: React.FC<ReadBlockProps> = React.memo(({ content, vscode }) => {
    const t = useT();
    const title = content.title || '';

    const getFileInfo = () => {
        let extractedFileName = title;
        let startLine: number | null = null;
        let endLine: number | null = null;

        // 匹配 "文件路径:起始行-结束行" 格式（行号均为 1-based）
        const rangeMatch = title.match(/^(.+):(\d+)-(\d+)$/);
        if (rangeMatch) {
            extractedFileName = rangeMatch[1];
            startLine = parseInt(rangeMatch[2]);
            endLine = parseInt(rangeMatch[3]);
        } else {
            // 匹配 "文件路径:行号" 格式
            const lineMatch = title.match(/^(.+):(\d+)$/);
            if (lineMatch) {
                extractedFileName = lineMatch[1];
                startLine = parseInt(lineMatch[2]);
            }
        }

        return { fileName: extractedFileName, startLine, endLine };
    };

    const { fileName: finalFileName, startLine, endLine } = getFileInfo();

    if (!finalFileName) {
        return null;
    }

    const displayFileName = baseName(finalFileName);

    const handleOpenFile = () => {
        if (hasTextSelection()) {
            return;
        }
        if (finalFileName) {
            vscode.postMessage({
                type: 'openFile',
                filePath: finalFileName,
                line: startLine ?? 1,
                endLine: endLine ?? undefined
            });
        }
    };

    const getLineRange = () => {
        if (startLine !== null && endLine !== null) {
            return `:${startLine}-${endLine}`;
        } else if (startLine !== null) {
            return `:${startLine}`;
        }
        return '';
    };

    const lineRange = getLineRange();

    return (
        <div className="chat-block chat-block--borderless read-block">
            <ToolRowHeader
                icon={<FileTextIcon />}
                verb={t('tool.read')}
                target={`${displayFileName}${lineRange}`}
                targetTitle={displayPath(finalFileName) + lineRange}
                onTargetClick={handleOpenFile}
                onClick={handleOpenFile}
            />
        </div>
    );
});

ReadBlock.displayName = 'ReadBlock';

export default ReadBlock;