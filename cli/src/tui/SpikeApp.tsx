import React from 'react';
import { Box, Static, Text } from 'ink';
import { STATUS_ICONS } from '../render/icons.js';
import { createThemePalette, resolveColor } from '../render/theme.js';

export interface SpikeSummary {
  readonly pkgName: string;
  readonly pkgVersion: string;
  readonly semaCoreExported: boolean;
  readonly semaSessionExported: boolean;
  readonly defaultPermissionLevel: string;
  readonly sampleTools: readonly string[];
}

export const SpikeApp: React.FC<{ readonly summary: SpikeSummary }> = ({ summary }) => {
  const theme = createThemePalette('default');
  const staticItems = [
    { id: 'runtime', text: `Node ${process.versions.node} (ESM)` },
    {
      id: 'core',
      text: `sema-core CJS interop OK (SemaCore=${summary.semaCoreExported}, SemaSession=${summary.semaSessionExported})`,
    },
    {
      id: 'tools',
      text: `sema-core/types OK (defaultPermission=${summary.defaultPermissionLevel}, tools=${summary.sampleTools.join(', ')})`,
    },
  ];

  return (
    <Box flexDirection="column">
      <Static items={staticItems}>
        {(item) => (
          <Box key={item.id}>
            <Text color={resolveColor(theme, 'success')}>{STATUS_ICONS.success} </Text>
            <Text>{item.text}</Text>
          </Box>
        )}
      </Static>
      <Box marginTop={1}>
        <Text color={resolveColor(theme, 'accent')} bold>
          {`${summary.pkgName} v${summary.pkgVersion} — Ink 5 + React 18 + sema-core Spike OK`}
        </Text>
      </Box>
    </Box>
  );
};
